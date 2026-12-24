// SD カード内容物のインベントリ管理。
// 原則（仕様 §4.3 / §13）:
//  - 取り込んだファイルは元のバイト列をそのまま保持する。
//  - 未知のファイルも含め、一切削除・変更しない（modified フラグで変更を追跡する）。
//  - 出力時は元の階層をそのまま維持し、余分な親フォルダを付けない。

import JSZip from 'jszip';

/** 取り込み直前の生ファイル。 */
export interface RawFile {
  /** SD ルートからの相対パス（'/' 区切り、先頭に '/' なし） */
  path: string;
  bytes: Uint8Array;
}

/** インベントリの 1 ファイル分。 */
export interface SdFileEntry {
  path: string;
  size: number;
  /** SHA-256（16 進小文字） */
  sha256: string;
  /** 現在のバイト列。未変更のものは取り込み時の元のバイト列そのもの。 */
  bytes: Uint8Array;
  /** 取り込み後に追加・変更されたかどうか（upsertFile 経由で立つ） */
  modified: boolean;
}

export interface SdInventory {
  files: SdFileEntry[];
  /** 変更済みファイル数 */
  changedCount: number;
  totalBytes: number;
}

/** パスを正規化する: '\\' → '/', 先頭の './' と '/' を除去、空要素を潰す。 */
export function normalizePath(path: string): string {
  return path
    .replace(/\\/g, '/')
    .split('/')
    .filter((seg) => seg !== '' && seg !== '.')
    .join('/');
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  // WebCrypto はブラウザ / Node 19+ の両方で利用可能。
  // digest() の引数型のため、独立した ArrayBuffer にコピーして渡す。
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/** 生ファイル一覧からインベントリ（ハッシュ付き）を構築する。 */
export async function createInventory(rawFiles: RawFile[]): Promise<SdInventory> {
  const entries: SdFileEntry[] = [];
  const seen = new Set<string>();
  for (const raw of rawFiles) {
    const path = normalizePath(raw.path);
    if (path === '' || seen.has(path)) continue;
    seen.add(path);
    entries.push({
      path,
      size: raw.bytes.length,
      sha256: await sha256Hex(raw.bytes),
      bytes: raw.bytes,
      modified: false,
    });
  }
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return {
    files: entries,
    changedCount: entries.filter((f) => f.modified).length,
    totalBytes: entries.reduce((n, f) => n + f.size, 0),
  };
}

/** パスでファイルを引く。 */
export function findFile(inv: SdInventory, path: string): SdFileEntry | undefined {
  const normalized = normalizePath(path);
  return inv.files.find((f) => f.path === normalized);
}

/**
 * ファイルを 1 件追加または差し替えた新しいインベントリを返す（元の inv は変更しない）。
 * 編集モジュール（Sound Studio / Logo Studio 等）の成果物はこの関数経由で取り込む。
 * - 新規パス、または既存とバイト列が異なる場合は modified = true になり changedCount に数えられる。
 * - 既存とバイト同一の場合は何も変わらない（同じ inv を返す）。
 */
export async function upsertFile(
  inv: SdInventory,
  path: string,
  bytes: Uint8Array,
): Promise<SdInventory> {
  const normalized = normalizePath(path);
  if (normalized === '') return inv;
  const existing = inv.files.find((f) => f.path === normalized);
  if (existing && existing.bytes.length === bytes.length &&
      existing.bytes.every((b, i) => b === bytes[i])) {
    return inv;
  }
  const entry: SdFileEntry = {
    path: normalized,
    size: bytes.length,
    sha256: await sha256Hex(bytes),
    bytes,
    modified: true,
  };
  const files = existing
    ? inv.files.map((f) => (f.path === normalized ? entry : f))
    : [...inv.files, entry].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return {
    files,
    changedCount: files.filter((f) => f.modified).length,
    totalBytes: files.reduce((n, f) => n + f.size, 0),
  };
}

/**
 * ファイルを 1 件取り除いた新しいインベントリを返す（元の inv は変更しない）。
 * パッケージのアンインストール（新規追加したファイルの撤去）専用。
 * 取り込み時のファイル管理の原則として、通常の編集フローからは呼ばない。
 * 対象が存在しない場合は同じ inv を返す。
 */
export function removeFile(inv: SdInventory, path: string): SdInventory {
  const normalized = normalizePath(path);
  if (!inv.files.some((f) => f.path === normalized)) return inv;
  const files = inv.files.filter((f) => f.path !== normalized);
  return {
    files,
    changedCount: files.filter((f) => f.modified).length,
    totalBytes: files.reduce((n, f) => n + f.size, 0),
  };
}

/** 指定したトップレベルフォルダ配下のファイルがあるか。 */
export function hasTopLevelDir(inv: SdInventory, dir: string): boolean {
  const prefix = `${dir}/`;
  return inv.files.some((f) => f.path.startsWith(prefix));
}

// ---------- ZIP 入出力 ----------

/** ZIP ファイルのバイト列からインベントリを構築する。階層は ZIP 内のまま保持する。 */
export async function importZip(bytes: Uint8Array): Promise<SdInventory> {
  const zip = await JSZip.loadAsync(bytes);
  const rawFiles: RawFile[] = [];
  const entries = Object.values(zip.files).filter((e) => !e.dir);
  for (const entry of entries) {
    rawFiles.push({ path: entry.name, bytes: await entry.async('uint8array') });
  }
  return createInventory(rawFiles);
}

/**
 * インベントリを ZIP に書き出す。
 * 元の階層をそのまま維持し、余分な親フォルダは付けない。
 * 未変更ファイルは取り込み時のバイト列をそのまま格納する（バイト同一）。
 */
export async function exportZip(inv: SdInventory): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const file of inv.files) {
    zip.file(file.path, file.bytes);
  }
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

/**
 * ブラウザのフォルダ選択（webkitdirectory）の File 一覧からインベントリを構築する。
 * webkitRelativePath の先頭セグメント（選択したフォルダ名自体）は SD ルートに相当するため取り除く。
 */
export async function importFolderFiles(fileList: ArrayLike<File>): Promise<SdInventory> {
  const rawFiles: RawFile[] = [];
  for (let i = 0; i < fileList.length; i++) {
    const file = fileList[i];
    const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath ?? file.name;
    const segments = rel.split('/').filter((s) => s !== '');
    const path = segments.length > 1 ? segments.slice(1).join('/') : file.name;
    rawFiles.push({ path, bytes: new Uint8Array(await file.arrayBuffer()) });
  }
  return createInventory(rawFiles);
}
