// 取り込み直後の状態（pristine スナップショット）と現在のインベントリの差分管理。
// 原則:
//  - 差分は SHA-256 の比較で導出する（modified フラグではなく内容ベースで正確に判定する）。
//  - 復元は pristine 側のエントリ（バイト列・ハッシュ）をそのまま戻す。
//    追加ファイルの復元 = インベントリからの撤去であり、実ファイルの削除ではない。

import {
  findFile,
  normalizePath,
  removeFile,
  type SdInventory,
} from './inventory';

export type FileChangeKind = 'added' | 'modified' | 'removed';

/** pristine と現在を比較した 1 ファイル分の差分。 */
export interface FileChange {
  path: string;
  kind: FileChangeKind;
  /** 取り込み直後のサイズ（added の場合は null） */
  beforeSize: number | null;
  /** 取り込み直後の SHA-256（added の場合は null） */
  beforeSha256: string | null;
  /** 現在のサイズ（removed の場合は null） */
  afterSize: number | null;
  /** 現在の SHA-256（removed の場合は null） */
  afterSha256: string | null;
}

/**
 * pristine → 現在 の差分一覧をパス順で返す。
 * - added: 現在にだけ存在（編集モジュールの成果物、インストール等）
 * - modified: 両方に存在しハッシュが異なる
 * - removed: pristine にだけ存在（パッケージのアンインストール等でインベントリから外れた）
 */
export function deriveChanges(pristine: SdInventory, current: SdInventory): FileChange[] {
  const changes: FileChange[] = [];
  const currentByPath = new Map(current.files.map((f) => [f.path, f]));
  const pristinePaths = new Set<string>();

  for (const before of pristine.files) {
    pristinePaths.add(before.path);
    const after = currentByPath.get(before.path);
    if (!after) {
      changes.push({
        path: before.path,
        kind: 'removed',
        beforeSize: before.size,
        beforeSha256: before.sha256,
        afterSize: null,
        afterSha256: null,
      });
    } else if (after.sha256 !== before.sha256) {
      changes.push({
        path: before.path,
        kind: 'modified',
        beforeSize: before.size,
        beforeSha256: before.sha256,
        afterSize: after.size,
        afterSha256: after.sha256,
      });
    }
  }
  for (const after of current.files) {
    if (!pristinePaths.has(after.path)) {
      changes.push({
        path: after.path,
        kind: 'added',
        beforeSize: null,
        beforeSha256: null,
        afterSize: after.size,
        afterSha256: after.sha256,
      });
    }
  }
  changes.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return changes;
}

/**
 * 1 ファイルだけを取り込み直後の状態に戻した新しいインベントリを返す。
 * - modified / removed: pristine のエントリをそのまま戻す（modified フラグも下りる）
 * - added: インベントリから取り除く（removeFile と同じ）
 * - 差分が無い場合は同じ inv を返す。
 */
export function revertToPristine(
  pristine: SdInventory,
  current: SdInventory,
  path: string,
): SdInventory {
  const normalized = normalizePath(path);
  const before = findFile(pristine, normalized);
  const after = findFile(current, normalized);
  if (!before && !after) return current;
  if (before && after && before.sha256 === after.sha256) return current;
  if (!before) {
    // added → 撤去
    return removeFile(current, normalized);
  }
  const files = after
    ? current.files.map((f) => (f.path === normalized ? { ...before } : f))
    : [...current.files, { ...before }].sort((a, b) =>
        a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
      );
  return {
    files,
    changedCount: files.filter((f) => f.modified).length,
    totalBytes: files.reduce((n, f) => n + f.size, 0),
  };
}
