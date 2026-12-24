import { useState } from 'react';
import type { SdInventory } from '../../core/file-system/inventory';
import type { FileChange } from '../../core/file-system/changes';
import type { WriteBackResult, WriteBackTarget } from '../../core/file-system/directAccess';
import type { DetectionResult } from '../../core/profiles/detect';
import { DISPLAY_CLASSES } from '../../data/device-profiles/targets';

interface Props {
  inventory: SdInventory | null;
  detection: DetectionResult | null;
  sourceName: string;
  busy: boolean;
  /** 取り込み直後（pristine）との差分一覧 */
  changes: FileChange[];
  directAccessSupported: boolean;
  /** 現在のインベントリが直接アクセスで開いた SD 由来かどうか */
  isDirectSource: boolean;
  writeBackPlan: WriteBackTarget[];
  writeBackResults: WriteBackResult[] | null;
  onPickZip: () => void;
  onPickFolder: () => void;
  onPickDirectory: () => void;
  onExport: () => void;
  onDownloadBackup: () => void;
  onRestoreAll: () => void;
  onRevertFile: (path: string) => void;
  onWriteBack: () => void;
}

const MAX_ROWS = 500;

const CHANGE_KIND_LABEL: Record<FileChange['kind'], string> = {
  added: '新規',
  modified: '変更',
  removed: '削除',
};

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function shortHash(sha256: string | null): string {
  return sha256 ? `${sha256.slice(0, 12)}…` : '—';
}

export default function SdManager({
  inventory,
  detection,
  sourceName,
  busy,
  changes,
  directAccessSupported,
  isDirectSource,
  writeBackPlan,
  writeBackResults,
  onPickZip,
  onPickFolder,
  onPickDirectory,
  onExport,
  onDownloadBackup,
  onRestoreAll,
  onRevertFile,
  onWriteBack,
}: Props) {
  const [confirmRestore, setConfirmRestore] = useState(false);
  const [confirmWriteBack, setConfirmWriteBack] = useState(false);
  const rows = inventory?.files.slice(0, MAX_ROWS) ?? [];
  const hiddenCount = (inventory?.files.length ?? 0) - rows.length;
  const hasChanges = changes.length > 0;

  return (
    <section>
      <h2 className="text-base font-semibold">SD Manager</h2>

      <div className="mt-3 flex flex-wrap gap-2">
        <button
          onClick={onPickZip}
          disabled={busy}
          className="rounded bg-zinc-800 px-3 py-1.5 text-sm hover:bg-zinc-700 disabled:opacity-50"
        >
          ZIP を読み込む
        </button>
        <button
          onClick={onPickFolder}
          disabled={busy}
          className="rounded bg-zinc-800 px-3 py-1.5 text-sm hover:bg-zinc-700 disabled:opacity-50"
        >
          フォルダを読み込む
        </button>
        <button
          onClick={onPickDirectory}
          disabled={busy || !directAccessSupported}
          className="rounded bg-zinc-800 px-3 py-1.5 text-sm hover:bg-zinc-700 disabled:opacity-50"
          title={
            directAccessSupported
              ? 'File System Access API で SD カードのフォルダを直接開きます'
              : 'このブラウザは File System Access API に未対応です'
          }
        >
          SD カードを直接開く
        </button>
        <button
          onClick={onExport}
          disabled={busy || !inventory}
          className="rounded bg-emerald-800 px-3 py-1.5 text-sm hover:bg-emerald-700 disabled:opacity-50"
        >
          ZIP で書き出す
        </button>
        {busy && <span className="self-center text-sm text-zinc-400">処理中…</span>}
      </div>
      {!directAccessSupported && (
        <p className="mt-2 text-sm text-zinc-500">
          ※「SD カードを直接開く」は Chromium 系ブラウザ専用です（File System Access API）。
          このブラウザでは ZIP / フォルダ経由で読み込んでください。
        </p>
      )}

      {!inventory && (
        <p className="mt-4 text-sm text-zinc-400">
          SD カードの ZIP ファイル、またはフォルダを選んでください。取り込んだファイルは
          元のバイト列のまま保持され、未知のファイルも含めて変更・削除されません。
        </p>
      )}

      {inventory && detection && (
        <>
          <div className="mt-4 rounded border border-zinc-800 p-3 text-sm">
            <p>
              読み込み元: {sourceName || '—'} / {inventory.files.length} ファイル / 合計{' '}
              {formatSize(inventory.totalBytes)}
            </p>
            <p className="mt-1">
              判定:{' '}
              {detection.matchedTarget
                ? `${detection.matchedTarget.name}（ファームウェアファイル名で特定）`
                : detection.displayClass
                  ? `${detection.displayClass}（${DISPLAY_CLASSES[detection.displayClass].width}×${DISPLAY_CLASSES[detection.displayClass].height}）`
                  : detection.color
                    ? 'カラー機（解像度は特定できず）'
                    : '機種不明'}
            </p>
            {detection.candidateTargets.length > 1 && (
              <p className="mt-1 text-zinc-400">
                候補機種（{detection.candidateTargets.length} 件）:{' '}
                {detection.candidateTargets.map((t) => t.name).join(' / ')}
              </p>
            )}
            {detection.reasons.map((r) => (
              <p key={r} className="mt-1 text-zinc-400">
                根拠: {r}
              </p>
            ))}
          </div>

          {/* バックアップ / 復元 */}
          <div className="mt-4 rounded border border-zinc-800 p-3 text-sm">
            <h3 className="font-semibold">バックアップ / 復元</h3>
            <p className="mt-1 text-zinc-400">
              取り込み直後の状態を保持しています。編集前にバックアップを保存しておくと、
              ZIP から丸ごと戻せます。
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                onClick={onDownloadBackup}
                disabled={busy}
                className="rounded bg-zinc-800 px-3 py-1.5 text-sm hover:bg-zinc-700 disabled:opacity-50"
              >
                バックアップをダウンロード
              </button>
              {!confirmRestore ? (
                <button
                  onClick={() => setConfirmRestore(true)}
                  disabled={busy || !hasChanges}
                  className="rounded bg-zinc-800 px-3 py-1.5 text-sm hover:bg-zinc-700 disabled:opacity-50"
                >
                  取り込み直後に戻す
                </button>
              ) : (
                <>
                  <span className="text-amber-400">
                    全ての変更を取り込み直後の状態へ戻しますか？
                  </span>
                  <button
                    onClick={() => {
                      setConfirmRestore(false);
                      onRestoreAll();
                    }}
                    disabled={busy}
                    className="rounded bg-red-800 px-3 py-1.5 text-sm hover:bg-red-700 disabled:opacity-50"
                  >
                    戻す
                  </button>
                  <button
                    onClick={() => setConfirmRestore(false)}
                    disabled={busy}
                    className="rounded bg-zinc-800 px-3 py-1.5 text-sm hover:bg-zinc-700 disabled:opacity-50"
                  >
                    キャンセル
                  </button>
                </>
              )}
              {!hasChanges && <span className="text-zinc-500">変更はありません</span>}
            </div>
          </div>

          {/* 変更一覧 */}
          {hasChanges && (
            <div className="mt-4 rounded border border-zinc-800 p-3 text-sm">
              <h3 className="font-semibold">変更一覧（取り込み直後との差分 {changes.length} 件）</h3>
              <table className="mt-2 w-full table-auto text-left">
                <thead>
                  <tr className="border-b border-zinc-800 text-zinc-400">
                    <th className="py-1 pr-2 font-medium">パス</th>
                    <th className="py-1 pr-2 font-medium">種別</th>
                    <th className="py-1 pr-2 font-medium">変更前</th>
                    <th className="py-1 pr-2 font-medium">変更後</th>
                    <th className="py-1 font-medium">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {changes.map((c) => (
                    <tr key={c.path} className="border-b border-zinc-900">
                      <td className="break-all py-1 pr-2 font-mono text-xs">{c.path}</td>
                      <td className="whitespace-nowrap py-1 pr-2">
                        {CHANGE_KIND_LABEL[c.kind]}
                      </td>
                      <td className="whitespace-nowrap py-1 pr-2 text-zinc-400">
                        {c.beforeSize === null ? '—' : formatSize(c.beforeSize)}{' '}
                        <span className="font-mono text-xs">{shortHash(c.beforeSha256)}</span>
                      </td>
                      <td className="whitespace-nowrap py-1 pr-2 text-zinc-400">
                        {c.afterSize === null ? '—' : formatSize(c.afterSize)}{' '}
                        <span className="font-mono text-xs">{shortHash(c.afterSha256)}</span>
                      </td>
                      <td className="whitespace-nowrap py-1">
                        <button
                          onClick={() => onRevertFile(c.path)}
                          disabled={busy}
                          className="rounded bg-zinc-800 px-2 py-0.5 text-xs hover:bg-zinc-700 disabled:opacity-50"
                        >
                          元に戻す
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-2 text-zinc-500">
                「削除」はインベントリ上で外れたファイル（パッケージのアンインストール等）です。
                実カードのファイルを消す操作ではありません。
              </p>
            </div>
          )}

          {/* SD への書き戻し（直接アクセス時のみ） */}
          {isDirectSource && (
            <div className="mt-4 rounded border border-zinc-800 p-3 text-sm">
              <h3 className="font-semibold">SD への書き戻し</h3>
              <p className="mt-1 text-zinc-400">
                カードとの差分（新規・変更ファイル）だけを書き込みます。
                カード上のファイルを削除することはありません。書き込み後は読み戻して
                ハッシュを照合します。
              </p>
              {writeBackPlan.length === 0 ? (
                <p className="mt-2 text-zinc-400">カードとの差分はありません。</p>
              ) : !confirmWriteBack ? (
                <button
                  onClick={() => setConfirmWriteBack(true)}
                  disabled={busy}
                  className="mt-2 rounded bg-emerald-800 px-3 py-1.5 text-sm hover:bg-emerald-700 disabled:opacity-50"
                >
                  SD へ書き戻す（{writeBackPlan.length} 件）
                </button>
              ) : (
                <div className="mt-2">
                  <p className="text-amber-400">次のファイルをカードへ書き込みます:</p>
                  <ul className="mt-1 space-y-0.5">
                    {writeBackPlan.map((t) => (
                      <li key={t.path} className="font-mono text-xs">
                        {t.path}（{formatSize(t.bytes.length)}）
                      </li>
                    ))}
                  </ul>
                  <div className="mt-2 flex gap-2">
                    <button
                      onClick={() => {
                        setConfirmWriteBack(false);
                        onWriteBack();
                      }}
                      disabled={busy}
                      className="rounded bg-emerald-800 px-3 py-1.5 text-sm hover:bg-emerald-700 disabled:opacity-50"
                    >
                      書き込む
                    </button>
                    <button
                      onClick={() => setConfirmWriteBack(false)}
                      disabled={busy}
                      className="rounded bg-zinc-800 px-3 py-1.5 text-sm hover:bg-zinc-700 disabled:opacity-50"
                    >
                      キャンセル
                    </button>
                  </div>
                </div>
              )}
              {writeBackResults && (
                <ul className="mt-3 space-y-0.5">
                  {writeBackResults.map((r) => (
                    <li key={r.path} className={r.ok ? 'text-zinc-300' : 'text-red-400'}>
                      {r.ok ? '✓' : '✗'} <span className="font-mono text-xs">{r.path}</span>
                      {r.ok ? '（書き込み・検証 OK）' : `（失敗: ${r.error ?? '不明なエラー'}）`}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <table className="mt-4 w-full table-auto text-left text-sm">
            <thead>
              <tr className="border-b border-zinc-800 text-zinc-400">
                <th className="py-1 pr-2 font-medium">パス</th>
                <th className="py-1 pr-2 font-medium">サイズ</th>
                <th className="py-1 pr-2 font-medium">SHA-256</th>
                <th className="py-1 font-medium">状態</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((f) => (
                <tr key={f.path} className="border-b border-zinc-900">
                  <td className="break-all py-1 pr-2 font-mono text-xs">{f.path}</td>
                  <td className="whitespace-nowrap py-1 pr-2">{formatSize(f.size)}</td>
                  <td className="py-1 pr-2 font-mono text-xs text-zinc-400">
                    {f.sha256.slice(0, 12)}…
                  </td>
                  <td className="whitespace-nowrap py-1">
                    {f.modified ? '変更済み' : '未変更'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {hiddenCount > 0 && (
            <p className="mt-2 text-sm text-zinc-500">他 {hiddenCount} 件（表示省略）</p>
          )}
        </>
      )}
    </section>
  );
}
