// パッケージのインストール / アンインストールエンジン。
// 原則:
//  - 取得した Lua 等はファイルとして保存するだけで、決して自動実行しない。
//  - sha256 がマニフェストにあれば必ず検証し、不一致なら何も書かずに中断する。
//  - 既存ファイルと異なる内容で衝突する場合は、明示的な上書き承認がない限り中断する。
//  - 上書きするファイルは元のバイト列を記録にバックアップし、アンインストールで復元する。

import { z } from 'zod';
import {
  findFile,
  removeFile,
  sha256Hex,
  upsertFile,
  type SdInventory,
} from '../file-system/inventory';
import type { PackageManifest } from './manifest';
import { base64ToBytes, bytesToBase64, type KeyValueStore } from './storage';

export type FetchBytes = (url: string) => Promise<Uint8Array>;

/** ブラウザ / Node の fetch でバイト列を取得する既定実装。 */
export const browserFetchBytes: FetchBytes = async (url) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${url}`);
  return new Uint8Array(await res.arrayBuffer());
};

export interface InstallerDeps {
  fetchBytes: FetchBytes;
  store: KeyValueStore;
}

// ---------- エラー ----------

/** 既存ファイルとの衝突（未承認の上書き）がある場合に投げる。dests に衝突パスが入る。 */
export class ConflictError extends Error {
  readonly dests: string[];
  constructor(dests: string[]) {
    super(`既存ファイルと衝突しています: ${dests.join(', ')}`);
    this.name = 'ConflictError';
    this.dests = dests;
  }
}

export class Sha256MismatchError extends Error {
  readonly dest: string;
  readonly expected: string;
  readonly actual: string;
  constructor(dest: string, expected: string, actual: string) {
    super(`SHA-256 が一致しません: ${dest} (期待 ${expected}, 実際 ${actual})`);
    this.name = 'Sha256MismatchError';
    this.dest = dest;
    this.expected = expected;
    this.actual = actual;
  }
}

export class AlreadyInstalledError extends Error {
  constructor(name: string) {
    super(`既にインストール済みです: ${name}（更新する場合は先にアンインストールしてください）`);
    this.name = 'AlreadyInstalledError';
  }
}

export class NotInstalledError extends Error {
  constructor(name: string) {
    super(`インストール記録がありません: ${name}`);
    this.name = 'NotInstalledError';
  }
}

// ---------- インストール記録 ----------

export interface InstalledFileRecord {
  dest: string;
  /** インストールしたファイルの SHA-256 */
  sha256: string;
  /** 上書き前のファイルの SHA-256（新規追加なら null） */
  originalSha256: string | null;
  /** 上書き前のバイト列（base64、新規追加なら null）。アンインストール時に復元する。 */
  backupBase64: string | null;
}

export interface InstallRecord {
  name: string;
  version: string;
  type: PackageManifest['type'];
  author: string;
  license: string;
  source: string;
  /** ISO 8601 */
  installedAt: string;
  files: InstalledFileRecord[];
}

const installRecordSchema = z.object({
  name: z.string(),
  version: z.string(),
  type: z.enum(['lua', 'theme', 'sound', 'image', 'model', 'other']),
  author: z.string(),
  license: z.string(),
  source: z.string(),
  installedAt: z.string(),
  files: z.array(
    z.object({
      dest: z.string(),
      sha256: z.string(),
      originalSha256: z.string().nullable(),
      backupBase64: z.string().nullable(),
    }),
  ),
});

const RECORDS_KEY = 'edgetx-customizer.installed-packages.v1';

export function loadInstallRecords(store: KeyValueStore): InstallRecord[] {
  const raw = store.get(RECORDS_KEY);
  if (!raw) return [];
  try {
    const parsed = z.array(installRecordSchema).safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

function saveInstallRecords(store: KeyValueStore, records: InstallRecord[]): void {
  store.set(RECORDS_KEY, JSON.stringify(records));
}

export function findInstallRecord(store: KeyValueStore, name: string): InstallRecord | undefined {
  return loadInstallRecords(store).find((r) => r.name === name);
}

// ---------- インストール ----------

export interface InstallResult {
  inventory: SdInventory;
  record: InstallRecord;
}

/**
 * マニフェストに従ってファイルを全件取得・検証し、インベントリへ書き込む。
 * - sha256 不一致 / 未承認の衝突があれば例外を投げ、インベントリには一切書かない。
 * - options.approveOverwrite に含まれる dest のみ上書きを許可する。
 */
export async function installPackage(
  deps: InstallerDeps,
  manifest: PackageManifest,
  inventory: SdInventory,
  options?: { approveOverwrite?: string[] },
): Promise<InstallResult> {
  if (findInstallRecord(deps.store, manifest.name)) {
    throw new AlreadyInstalledError(manifest.name);
  }
  const approved = new Set(options?.approveOverwrite ?? []);

  // 1. 全ファイルを取得し、sha256 を検証する（1 件でも失敗したら何も書かない）。
  const fetched: { dest: string; bytes: Uint8Array; sha256: string }[] = [];
  for (const file of manifest.files) {
    const bytes = await deps.fetchBytes(file.url);
    const actual = await sha256Hex(bytes);
    if (file.sha256 && file.sha256 !== actual) {
      throw new Sha256MismatchError(file.dest, file.sha256, actual);
    }
    fetched.push({ dest: file.dest, bytes, sha256: actual });
  }

  // 2. 衝突検出: 既存ファイルがあり、内容（ハッシュ）が異なるものは衝突。
  const conflicts = fetched
    .filter((f) => {
      const existing = findFile(inventory, f.dest);
      return existing !== undefined && existing.sha256 !== f.sha256;
    })
    .map((f) => f.dest);
  const unapproved = conflicts.filter((d) => !approved.has(d));
  if (unapproved.length > 0) {
    throw new ConflictError(unapproved);
  }

  // 3. バックアップを取りながら書き込む。
  const fileRecords: InstalledFileRecord[] = [];
  let inv = inventory;
  for (const f of fetched) {
    const existing = findFile(inv, f.dest);
    fileRecords.push({
      dest: f.dest,
      sha256: f.sha256,
      originalSha256: existing ? existing.sha256 : null,
      backupBase64: existing ? bytesToBase64(existing.bytes) : null,
    });
    inv = await upsertFile(inv, f.dest, f.bytes);
  }

  const record: InstallRecord = {
    name: manifest.name,
    version: manifest.version,
    type: manifest.type,
    author: manifest.author,
    license: manifest.license,
    source: manifest.source,
    installedAt: new Date().toISOString(),
    files: fileRecords,
  };
  const records = loadInstallRecords(deps.store);
  records.push(record);
  saveInstallRecords(deps.store, records);
  return { inventory: inv, record };
}

// ---------- アンインストール ----------

export interface UninstallResult {
  inventory: SdInventory;
  record: InstallRecord;
}

/**
 * インストール記録に基づいてファイルを撤去する。
 * 上書きしていたファイルはバックアップから元のバイト列に復元し、
 * 復元後の内容がインストール前のハッシュと一致すれば「変更なし」に戻す。
 */
export async function uninstallPackage(
  deps: { store: KeyValueStore },
  name: string,
  inventory: SdInventory,
): Promise<UninstallResult> {
  const records = loadInstallRecords(deps.store);
  const record = records.find((r) => r.name === name);
  if (!record) throw new NotInstalledError(name);

  let inv = inventory;
  for (const file of record.files) {
    if (file.backupBase64 !== null) {
      const original = base64ToBytes(file.backupBase64);
      inv = await upsertFile(inv, file.dest, original);
      // 復元した内容がインストール前のハッシュと一致するなら未変更扱いに戻す。
      if (file.originalSha256 !== null) {
        inv = {
          ...inv,
          files: inv.files.map((f) =>
            f.path === file.dest && f.sha256 === file.originalSha256
              ? { ...f, modified: false }
              : f,
          ),
        };
        inv = { ...inv, changedCount: inv.files.filter((f) => f.modified).length };
      }
    } else {
      inv = removeFile(inv, file.dest);
    }
  }

  saveInstallRecords(
    deps.store,
    records.filter((r) => r.name !== name),
  );
  return { inventory: inv, record };
}
