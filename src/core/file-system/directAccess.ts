// File System Access API による SD カードへの直接アクセス（Chromium 系ブラウザ専用）。
//
// 方針:
//  - コアは File System Access の最小サブセットを表す構造的インターフェース
//    （FsDirectoryHandleLike 等）にだけ依存する。実ハンドルは利用側でキャストして渡し、
//    テストではインメモリのフェイクで全経路を検証する。
//  - 書き戻しは「カードの既知の状態と現在のインベントリの差分」だけを対象にし、
//    ファイルの削除は一切行わない（追加・上書きのみ）。
//  - 書き込んだファイルは必ず読み戻して SHA-256 を照合し、結果を正直に報告する。

import { deriveChanges } from './changes';
import {
  createInventory,
  findFile,
  sha256Hex,
  type RawFile,
  type SdInventory,
} from './inventory';

// ---------- File System Access の最小構造（利用するサブセットのみ） ----------

export interface FsWritableLike {
  write(data: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort(reason?: unknown): Promise<void>;
}

export interface FsFileHandleLike {
  kind: 'file';
  name: string;
  getFile(): Promise<{ arrayBuffer(): Promise<ArrayBuffer> }>;
  createWritable(): Promise<FsWritableLike>;
}

export interface FsDirectoryHandleLike {
  kind: 'directory';
  name: string;
  values(): AsyncIterable<FsHandleLike>;
  getDirectoryHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<FsDirectoryHandleLike>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FsFileHandleLike>;
}

export type FsHandleLike = FsFileHandleLike | FsDirectoryHandleLike;

declare global {
  interface Window {
    showDirectoryPicker?: (options?: {
      mode?: 'read' | 'readwrite';
    }) => Promise<FileSystemDirectoryHandle>;
  }
}

/** 直接アクセスが使えるブラウザかどうか（showDirectoryPicker の有無で判定）。 */
export function isDirectAccessSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.showDirectoryPicker === 'function'
  );
}

/**
 * SD カードのフォルダをユーザーに選ばせる。
 * キャンセルされた場合は null を返す。それ以外の失敗は例外として伝える。
 */
export async function pickSdDirectory(): Promise<FsDirectoryHandleLike | null> {
  if (!isDirectAccessSupported()) {
    throw new Error('このブラウザは File System Access API に未対応です');
  }
  try {
    const handle = await window.showDirectoryPicker!({ mode: 'readwrite' });
    return handle as unknown as FsDirectoryHandleLike;
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') return null;
    throw e;
  }
}

// ---------- 読み取り ----------

/** ディレクトリツリーを再帰的に読み、全ファイルを RawFile 一覧にする。 */
export async function readDirectoryTree(root: FsDirectoryHandleLike): Promise<RawFile[]> {
  const out: RawFile[] = [];
  async function walk(dir: FsDirectoryHandleLike, prefix: string): Promise<void> {
    for await (const handle of dir.values()) {
      const path = prefix === '' ? handle.name : `${prefix}/${handle.name}`;
      if (handle.kind === 'file') {
        const file = await handle.getFile();
        out.push({ path, bytes: new Uint8Array(await file.arrayBuffer()) });
      } else {
        await walk(handle, path);
      }
    }
  }
  await walk(root, '');
  return out;
}

/** ディレクトリハンドルからインベントリを構築する（ZIP / フォルダ取り込みと同じモデル）。 */
export async function importDirectory(root: FsDirectoryHandleLike): Promise<SdInventory> {
  return createInventory(await readDirectoryTree(root));
}

// ---------- 書き戻し ----------

/** 書き戻し対象の 1 ファイル。 */
export interface WriteBackTarget {
  path: string;
  bytes: Uint8Array;
  sha256: string;
}

/**
 * カードの既知の状態（cardState）から現在のインベントリへの書き戻し計画を作る。
 * 対象は新規・変更ファイルのみ。インベントリから外れたファイルは
 * カード上で削除しない方針のため計画に含めない。
 */
export function planWriteBack(cardState: SdInventory, current: SdInventory): WriteBackTarget[] {
  return deriveChanges(cardState, current)
    .filter((c) => c.kind === 'added' || c.kind === 'modified')
    .map((c) => {
      const entry = findFile(current, c.path)!;
      return { path: c.path, bytes: entry.bytes, sha256: entry.sha256 };
    });
}

/** 1 ファイル分の書き戻し結果。ok は「書き込み＋読み戻し検証まで成功」を表す。 */
export interface WriteBackResult {
  path: string;
  ok: boolean;
  verified: boolean;
  error?: string;
}

/**
 * 計画されたファイルをカードへ書き戻す。
 * 途中のサブディレクトリは必要に応じて作成する。ファイル単位で失敗を捕捉し、
 * 1 件の失敗で残りを止めない。書き込み後は必ず読み戻してハッシュを照合する。
 */
export async function writeBackFiles(
  root: FsDirectoryHandleLike,
  targets: WriteBackTarget[],
): Promise<WriteBackResult[]> {
  const results: WriteBackResult[] = [];
  for (const target of targets) {
    try {
      const segments = target.path.split('/');
      let dir = root;
      for (const seg of segments.slice(0, -1)) {
        dir = await dir.getDirectoryHandle(seg, { create: true });
      }
      const fileHandle = await dir.getFileHandle(segments[segments.length - 1], {
        create: true,
      });
      const writable = await fileHandle.createWritable();
      try {
        await writable.write(target.bytes);
        await writable.close();
      } catch (e) {
        try {
          await writable.abort(e);
        } catch {
          // abort 自体の失敗は元のエラーを優先するため無視する
        }
        throw e;
      }
      const readBack = new Uint8Array(await (await fileHandle.getFile()).arrayBuffer());
      const verified = (await sha256Hex(readBack)) === target.sha256;
      results.push({
        path: target.path,
        ok: verified,
        verified,
        ...(verified ? {} : { error: '書き込み後の読み戻しでハッシュが一致しませんでした' }),
      });
    } catch (e) {
      results.push({
        path: target.path,
        ok: false,
        verified: false,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
  return results;
}

/**
 * 書き戻しに成功したファイルをカードの既知の状態へ反映した新しいインベントリを返す。
 * 失敗したファイルは据え置くため、次回の計画に再び現れる。
 */
export function applyWrittenFiles(
  cardState: SdInventory,
  current: SdInventory,
  okPaths: string[],
): SdInventory {
  if (okPaths.length === 0) return cardState;
  let files = cardState.files;
  for (const path of okPaths) {
    const entry = findFile(current, path);
    if (!entry) continue;
    const snapshot = { ...entry, modified: false };
    files = files.some((f) => f.path === path)
      ? files.map((f) => (f.path === path ? snapshot : f))
      : [...files, snapshot].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }
  return {
    files,
    changedCount: files.filter((f) => f.modified).length,
    totalBytes: files.reduce((n, f) => n + f.size, 0),
  };
}
