import { useEffect, useMemo, useState } from 'react';
import type { SdInventory } from '../../core/file-system/inventory';
import type { PackageManifest } from '../../core/packages/manifest';
import {
  ConflictError,
  browserFetchBytes,
  installPackage,
  loadInstallRecords,
  uninstallPackage,
  type InstallRecord,
} from '../../core/packages/installer';
import { browserStore } from '../../core/packages/storage';
import { LUA_MANIFESTS } from '../../data/lua-manifests';
import {
  GALLERY_CATEGORIES,
  fetchText,
  loadGallery,
  matchManifest,
  screenClassOf,
  screenshotUrl,
  type GalleryEntry,
  type ScreenClassFilter,
} from './gallery';

interface Props {
  inventory: SdInventory | null;
  onReplaceInventory: (next: SdInventory) => void;
}

type GalleryState =
  | { status: 'loading' }
  | { status: 'ready'; entries: GalleryEntry[]; fromCache: boolean }
  | { status: 'error'; message: string };

const SCREEN_LABEL: Record<string, string> = {
  color: 'カラー',
  'black-and-white': 'モノクロ',
  both: 'カラー/モノクロ',
};

export default function LuaLibrary({ inventory, onReplaceInventory }: Props) {
  const [gallery, setGallery] = useState<GalleryState>({ status: 'loading' });
  const [reloadKey, setReloadKey] = useState(0);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string>('all');
  const [screen, setScreen] = useState<'all' | ScreenClassFilter>('all');
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [records, setRecords] = useState<InstallRecord[]>(() =>
    loadInstallRecords(browserStore),
  );
  const [busyName, setBusyName] = useState<string | null>(null);
  const [pendingConflict, setPendingConflict] = useState<{
    manifest: PackageManifest;
    dests: string[];
  } | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setGallery({ status: 'loading' });
    loadGallery(fetchText, browserStore)
      .then((result) => {
        if (!cancelled) {
          setGallery({ status: 'ready', entries: result.entries, fromCache: result.fromCache });
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setGallery({
            status: 'error',
            message: e instanceof Error ? e.message : String(e),
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  const entries = gallery.status === 'ready' ? gallery.entries : [];
  const categories = useMemo(() => {
    const present = new Set(entries.map((e) => e.category));
    return GALLERY_CATEGORIES.filter((c) => present.has(c));
  }, [entries]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((e) => {
      if (category !== 'all' && e.category !== category) return false;
      if (screen !== 'all') {
        const sc = screenClassOf(e);
        if (sc !== screen && sc !== 'both') return false;
      }
      if (q && !`${e.name} ${e.description}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [entries, query, category, screen]);

  const selected = entries.find((e) => e.name === selectedName) ?? null;
  const selectedManifest = selected ? matchManifest(selected, LUA_MANIFESTS) : undefined;
  const selectedRecord = selectedManifest
    ? records.find((r) => r.name === selectedManifest.name)
    : undefined;

  async function doInstall(manifest: PackageManifest, approveOverwrite?: string[]) {
    if (!inventory) return;
    setBusyName(manifest.name);
    setError('');
    setMessage('');
    try {
      const { inventory: next, record } = await installPackage(
        { fetchBytes: browserFetchBytes, store: browserStore },
        manifest,
        inventory,
        { approveOverwrite },
      );
      onReplaceInventory(next);
      setRecords(loadInstallRecords(browserStore));
      setPendingConflict(null);
      setMessage(`${record.name} v${record.version} をインストールしました（${record.files.length} ファイル）`);
    } catch (e) {
      if (e instanceof ConflictError) {
        setPendingConflict({ manifest, dests: e.dests });
      } else {
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      setBusyName(null);
    }
  }

  async function doUninstall(manifest: PackageManifest) {
    if (!inventory) return;
    setBusyName(manifest.name);
    setError('');
    setMessage('');
    try {
      const { inventory: next } = await uninstallPackage(
        { store: browserStore },
        manifest.name,
        inventory,
      );
      onReplaceInventory(next);
      setRecords(loadInstallRecords(browserStore));
      setMessage(`${manifest.name} をアンインストールしました`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyName(null);
    }
  }

  return (
    <section>
      <h2 className="text-base font-semibold">Lua Library</h2>
      <p className="mt-1 text-sm text-zinc-400">
        EdgeTX 公式 Lua Scripts Gallery の索引です。Gallery のデータにはダウンロード URL・版数・
        作者・ライセンスが含まれないため、インストールできるのは Customizer に
        マニフェストが登録されたスクリプトだけです。
      </p>

      {gallery.status === 'loading' && (
        <p className="mt-6 text-sm text-zinc-400">Gallery を読み込み中…</p>
      )}
      {gallery.status === 'error' && (
        <div className="mt-6 space-y-2">
          <p role="alert" className="text-sm text-red-400">
            Gallery の取得に失敗しました: {gallery.message}
            （キャッシュもありません）
          </p>
          <button
            onClick={() => setReloadKey((k) => k + 1)}
            className="rounded bg-zinc-800 px-3 py-1.5 text-sm hover:bg-zinc-700"
          >
            再試行
          </button>
        </div>
      )}

      {gallery.status === 'ready' && (
        <>
          {gallery.fromCache && (
            <p className="mt-2 text-sm text-amber-400">
              ⚠ ネットワーク取得に失敗したため、キャッシュ済みの Gallery を表示しています
            </p>
          )}

          {/* 検索・フィルタ */}
          <div className="mt-4 flex flex-wrap gap-2">
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="名前・説明で検索"
              className="w-64 rounded border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-sm outline-none focus:border-zinc-500"
            />
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm"
            >
              <option value="all">全カテゴリ</option>
              {categories.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <select
              value={screen}
              onChange={(e) => setScreen(e.target.value as 'all' | ScreenClassFilter)}
              className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm"
            >
              <option value="all">全画面</option>
              <option value="color">カラー</option>
              <option value="black-and-white">モノクロ</option>
            </select>
            <span className="self-center text-sm text-zinc-500">
              {filtered.length} / {entries.length} 件
            </span>
          </div>

          {message && <p className="mt-3 text-sm text-emerald-400">{message}</p>}
          {error && <p role="alert" className="mt-3 text-sm text-red-400">{error}</p>}

          {/* 衝突の確認 */}
          {pendingConflict && (
            <div className="mt-3 rounded border border-amber-700 bg-amber-950/40 p-3">
              <p className="text-sm text-amber-300">
                以下の既存ファイルと内容が異なります。上書きしてインストールしますか？
                （元のファイルはバックアップされ、アンインストール時に復元されます）
              </p>
              <ul className="mt-1 list-inside list-disc text-sm text-amber-200">
                {pendingConflict.dests.map((d) => (
                  <li key={d}>{d}</li>
                ))}
              </ul>
              <div className="mt-2 flex gap-2">
                <button
                  onClick={() => void doInstall(pendingConflict.manifest, pendingConflict.dests)}
                  disabled={busyName !== null}
                  className="rounded bg-amber-700 px-3 py-1.5 text-sm text-white hover:bg-amber-600 disabled:opacity-50"
                >
                  上書きして続行
                </button>
                <button
                  onClick={() => setPendingConflict(null)}
                  className="rounded bg-zinc-800 px-3 py-1.5 text-sm hover:bg-zinc-700"
                >
                  キャンセル
                </button>
              </div>
            </div>
          )}

          <div className="mt-4 flex items-start gap-4">
            {/* 一覧 */}
            <div className="grid min-w-0 flex-1 grid-cols-1 gap-3 md:grid-cols-2 2xl:grid-cols-3">
              {filtered.map((entry) => {
                const manifest = matchManifest(entry, LUA_MANIFESTS);
                const installed = manifest
                  ? records.some((r) => r.name === manifest.name)
                  : false;
                const sc = screenClassOf(entry);
                const shot = screenshotUrl(entry);
                return (
                  <button
                    key={entry.name}
                    onClick={() => setSelectedName(entry.name)}
                    className={`rounded border p-3 text-left ${
                      selectedName === entry.name
                        ? 'border-zinc-400 bg-zinc-900'
                        : 'border-zinc-800 bg-zinc-950 hover:border-zinc-600'
                    }`}
                  >
                    {shot && (
                      <img
                        src={shot}
                        alt=""
                        loading="lazy"
                        className="mb-2 aspect-video w-full rounded object-cover"
                      />
                    )}
                    <p className="text-sm font-semibold">{entry.name}</p>
                    <p className="mt-0.5 line-clamp-2 text-xs text-zinc-400">{entry.description}</p>
                    <p className="mt-2 flex flex-wrap gap-1">
                      <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-xs">{entry.category}</span>
                      {sc && (
                        <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-xs">
                          {SCREEN_LABEL[sc]}
                        </span>
                      )}
                      {manifest ? (
                        <span className="rounded bg-emerald-900 px-1.5 py-0.5 text-xs text-emerald-300">
                          {installed ? 'インストール済み' : 'インストール可'}
                        </span>
                      ) : (
                        <span className="rounded bg-zinc-900 px-1.5 py-0.5 text-xs text-zinc-500">
                          マニフェスト未登録
                        </span>
                      )}
                    </p>
                  </button>
                );
              })}
              {filtered.length === 0 && (
                <p className="text-sm text-zinc-500">条件に一致するスクリプトがありません</p>
              )}
            </div>

            {/* 詳細 */}
            {selected && (
              <aside className="w-96 shrink-0 rounded border border-zinc-800 bg-zinc-950 p-4">
                <div className="flex items-start justify-between gap-2">
                  <h3 className="text-sm font-semibold">{selected.name}</h3>
                  <button
                    onClick={() => setSelectedName(null)}
                    className="text-zinc-500 hover:text-zinc-300"
                    aria-label="閉じる"
                  >
                    ✕
                  </button>
                </div>
                {screenshotUrl(selected) && (
                  <img
                    src={screenshotUrl(selected) ?? ''}
                    alt=""
                    className="mt-2 w-full rounded object-cover"
                  />
                )}
                <p className="mt-2 text-sm text-zinc-300">{selected.description}</p>
                <dl className="mt-3 space-y-1 text-xs text-zinc-400">
                  <div>カテゴリ: {selected.category}</div>
                  <div>画面: {screenClassOf(selected) ? SCREEN_LABEL[screenClassOf(selected)!] : '不明'}</div>
                  <div>
                    タグ: {selected.tags.length > 0 ? selected.tags.join(', ') : 'なし'}
                  </div>
                  <div>
                    配布元:{' '}
                    <a
                      href={selected.infourl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-sky-400 underline"
                    >
                      {selected.infourl}
                    </a>
                  </div>
                </dl>

                <div className="mt-3 rounded bg-zinc-900 p-2 text-xs text-zinc-400">
                  安全のため、取得した Lua スクリプトをこのアプリが自動実行することはありません。
                  ファイルとして SD カードに保存されるだけです。実行前に内容と配布元を確認してください。
                </div>

                {selectedManifest ? (
                  <div className="mt-3 space-y-2 text-xs text-zinc-400">
                    <dl className="space-y-1">
                      <div>バージョン: {selectedManifest.version}</div>
                      <div>作者: {selectedManifest.author}</div>
                      <div>ライセンス: {selectedManifest.license}</div>
                      <div>
                        保存先: {selectedManifest.files.map((f) => f.dest).join(', ')}
                      </div>
                      {selectedManifest.supportedTargets.length > 0 && (
                        <div>対応機種（作者確認）: {selectedManifest.supportedTargets.join(', ')}</div>
                      )}
                    </dl>
                    {!inventory && (
                      <p className="text-amber-400">
                        インストールには SD カード（ZIP / フォルダ）の読み込みが必要です
                      </p>
                    )}
                    {selectedRecord ? (
                      <>
                        <p className="text-emerald-400">
                          インストール済み v{selectedRecord.version}（
                          {new Date(selectedRecord.installedAt).toLocaleString('ja-JP')}）
                        </p>
                        <button
                          onClick={() => void doUninstall(selectedManifest)}
                          disabled={!inventory || busyName !== null}
                          className="rounded bg-zinc-800 px-3 py-1.5 text-sm text-zinc-100 hover:bg-zinc-700 disabled:opacity-50"
                        >
                          アンインストール
                        </button>
                      </>
                    ) : (
                      <button
                        onClick={() => void doInstall(selectedManifest)}
                        disabled={!inventory || busyName !== null}
                        className="rounded bg-sky-700 px-3 py-1.5 text-sm text-white hover:bg-sky-600 disabled:opacity-50"
                      >
                        {busyName === selectedManifest.name ? '処理中…' : 'インストール'}
                      </button>
                    )}
                  </div>
                ) : (
                  <button
                    disabled
                    className="mt-3 cursor-not-allowed rounded bg-zinc-900 px-3 py-1.5 text-sm text-zinc-500"
                    title="Customizer にマニフェストが登録されていないためインストールできません"
                  >
                    マニフェスト未登録
                  </button>
                )}
              </aside>
            )}
          </div>
        </>
      )}
    </section>
  );
}
