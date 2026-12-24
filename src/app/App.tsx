import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import type { SdInventory } from '../core/file-system/inventory';
import {
  exportZip,
  importFolderFiles,
  importZip,
  upsertFile,
} from '../core/file-system/inventory';
import { deriveChanges, revertToPristine } from '../core/file-system/changes';
import {
  applyWrittenFiles,
  importDirectory,
  isDirectAccessSupported,
  pickSdDirectory,
  planWriteBack,
  writeBackFiles,
  type FsDirectoryHandleLike,
  type WriteBackResult,
} from '../core/file-system/directAccess';
import { detectProfile, type DetectionResult } from '../core/profiles/detect';
import { DISPLAY_CLASSES } from '../data/device-profiles/targets';
// 各モジュールは選択時に読み込む（初期バンドルをシェル＋SD Manager 相当に抑える）。
// SD Manager は初期表示のため通常 import のままにする。
import SdManager from '../modules/sd-manager/SdManager';
const FlightController = lazy(() => import('../modules/fc/FlightController'));
const ElrsLink = lazy(() => import('../modules/elrs/ElrsLink'));
const EscPanel = lazy(() => import('../modules/esc/EscPanel'));
const FirmwareSplash = lazy(() => import('../modules/firmware/FirmwareSplash'));
const LogoStudio = lazy(() => import('../modules/logo-studio/LogoStudio'));
const LuaLibrary = lazy(() => import('../modules/lua-library/LuaLibrary'));
const ModelEditor = lazy(() => import('../modules/model-editor/ModelEditor'));
const PackageManager = lazy(() => import('../modules/package-manager/PackageManager'));
const RadioConfig = lazy(() => import('../modules/radio-config/RadioConfig'));
const SoundStudio = lazy(() => import('../modules/sound-studio/SoundStudio'));
const ThemeStudio = lazy(() => import('../modules/theme-studio/ThemeStudio'));

const IMPLEMENTED: ReadonlySet<SectionId> = new Set(['sd', 'logo', 'sound', 'lua', 'package', 'theme', 'radio', 'model', 'firmware', 'fc', 'elrs', 'esc']);

type SectionId =
  | 'radio'
  | 'model'
  | 'theme'
  | 'logo'
  | 'sound'
  | 'lua'
  | 'package'
  | 'sd'
  | 'firmware'
  | 'fc'
  | 'elrs'
  | 'esc';

// ナビは作業対象でグループ化する（プロポ本体 / SD・拡張 / 機体側）。
const SECTION_GROUPS: { label: string; sections: { id: SectionId; label: string }[] }[] = [
  {
    label: 'プロポ（EdgeTX）',
    sections: [
      { id: 'sd', label: 'SD Manager' },
      { id: 'radio', label: 'Radio Config' },
      { id: 'model', label: 'Model Editor' },
      { id: 'firmware', label: 'Firmware' },
    ],
  },
  {
    label: 'カスタマイズ・拡張',
    sections: [
      { id: 'theme', label: 'Theme Studio' },
      { id: 'logo', label: 'Logo Studio' },
      { id: 'sound', label: 'Sound Studio' },
      { id: 'lua', label: 'Lua Library' },
      { id: 'package', label: 'Package Manager' },
    ],
  },
  {
    label: '機体側',
    sections: [
      { id: 'fc', label: 'FC (Betaflight)' },
      { id: 'elrs', label: 'Link (ExpressLRS)' },
      { id: 'esc', label: 'ESC' },
    ],
  },
];

const SECTIONS = SECTION_GROUPS.flatMap((g) => g.sections);

const SECTION_STORAGE_KEY = 'fpv-setup-studio:section';

function initialSection(): SectionId {
  try {
    const saved = localStorage.getItem(SECTION_STORAGE_KEY);
    if (saved && SECTIONS.some((s) => s.id === saved)) return saved as SectionId;
  } catch {
    // localStorage が使えない環境（file:// の制限等）では既定値に倒す
  }
  return 'sd';
}

const STATUS_LABEL: Record<DetectionResult['status'], string> = {
  confirmed: '確認済み',
  estimated: '推定',
  unknown: '不明',
};

function profileSummary(detection: DetectionResult | null): string {
  if (!detection) return '未読み込み';
  if (detection.matchedTarget) return detection.matchedTarget.name;
  if (detection.displayClass) {
    const dc = DISPLAY_CLASSES[detection.displayClass];
    return `${dc.id}（${dc.width}×${dc.height}・${dc.color ? 'カラー' : 'モノクロ'}）`;
  }
  if (detection.color === true) return 'カラー機（解像度不明）';
  return '機種不明';
}

function downloadBytes(filename: string, bytes: Uint8Array) {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  const url = URL.createObjectURL(new Blob([copy.buffer], { type: 'application/zip' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function timestampSuffix(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

export default function App() {
  const [section, setSectionState] = useState<SectionId>(initialSection);

  function setSection(next: SectionId) {
    setSectionState(next);
    try {
      localStorage.setItem(SECTION_STORAGE_KEY, next);
    } catch {
      // 保存できなくても遷移自体は成立させる
    }
  }
  const [inventory, setInventory] = useState<SdInventory | null>(null);
  // 取り込み直後の状態（バックアップ・復元の基準）。インベントリはイミュータブルのため
  // 取り込み時点のオブジェクトを保持するだけでスナップショットになる。
  const [pristine, setPristine] = useState<SdInventory | null>(null);
  // 直接アクセス時のカードの既知の状態（書き戻し計画の基準）とルートハンドル。
  const [cardState, setCardState] = useState<SdInventory | null>(null);
  const [sdDirHandle, setSdDirHandle] = useState<FsDirectoryHandleLike | null>(null);
  const [writeBackResults, setWriteBackResults] = useState<WriteBackResult[] | null>(null);
  const [sourceName, setSourceName] = useState<string>('');
  const [error, setError] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const zipInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  const detection = useMemo(
    () => (inventory ? detectProfile(inventory) : null),
    [inventory],
  );

  const changes = useMemo(
    () => (pristine && inventory ? deriveChanges(pristine, inventory) : []),
    [pristine, inventory],
  );

  // 未書き出しの変更があるままタブを閉じる／リロードすると編集が消えるため警告する。
  useEffect(() => {
    if (changes.length === 0) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [changes.length]);

  /** 再取り込みで未書き出しの変更を捨てることになる場合に確認する。 */
  function confirmDiscardChanges(): boolean {
    if (changes.length === 0) return true;
    return window.confirm(
      `未書き出しの変更が ${changes.length} 件あります。再読み込みすると失われます。続けますか？`,
    );
  }

  const writeBackPlan = useMemo(
    () => (sdDirHandle && cardState && inventory ? planWriteBack(cardState, inventory) : []),
    [sdDirHandle, cardState, inventory],
  );

  /** 取り込み完了時の共通処理: 現在・pristine を差し替え、直接アクセス由来の状態をリセットする。 */
  function adoptImportedInventory(inv: SdInventory, source: string) {
    inventoryRef.current = inv;
    setInventory(inv);
    setPristine(inv);
    setCardState(null);
    setSdDirHandle(null);
    setWriteBackResults(null);
    setSourceName(source);
  }

  async function handleZipFile(file: File) {
    if (!confirmDiscardChanges()) return;
    setBusy(true);
    setError('');
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      adoptImportedInventory(await importZip(bytes), file.name);
    } catch (e) {
      setError(`ZIP の読み込みに失敗しました: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleFolderFiles(files: FileList) {
    if (!confirmDiscardChanges()) return;
    setBusy(true);
    setError('');
    try {
      adoptImportedInventory(await importFolderFiles(files), 'フォルダ');
    } catch (e) {
      setError(`フォルダの読み込みに失敗しました: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  async function handlePickDirectory() {
    if (!confirmDiscardChanges()) return;
    setError('');
    let root: FsDirectoryHandleLike | null;
    try {
      root = await pickSdDirectory();
    } catch (e) {
      setError(`フォルダ選択に失敗しました: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    if (!root) return; // キャンセル時は何もしない
    setBusy(true);
    try {
      const inv = await importDirectory(root);
      adoptImportedInventory(inv, `SD カード（直接アクセス）: ${root.name}`);
      setCardState(inv);
      setSdDirHandle(root);
    } catch (e) {
      setError(`SD カードの読み込みに失敗しました: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  // 編集モジュール（Studio 群）からの成果物取り込み。連続書き込みでも
  // 最新のインベントリを基準にするため ref で写しを持つ。
  const inventoryRef = useRef<SdInventory | null>(null);
  inventoryRef.current = inventory;

  async function handleUpsertFile(path: string, bytes: Uint8Array) {
    const current = inventoryRef.current;
    if (!current) return;
    const next = await upsertFile(current, path, bytes);
    inventoryRef.current = next;
    setInventory(next);
  }

  // パッケージのインストール/アンインストールは複数ファイルの追加・
  // 削除・復元を伴うため、インベントリ全体を差し替える入口を用意する。
  function handleReplaceInventory(next: SdInventory) {
    inventoryRef.current = next;
    setInventory(next);
  }

  async function handleExport() {
    if (!inventory) return;
    setBusy(true);
    setError('');
    try {
      downloadBytes('edgetx-sdcard.zip', await exportZip(inventory));
    } catch (e) {
      setError(`ZIP の書き出しに失敗しました: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  /** 取り込み直後の状態（pristine）をバックアップ ZIP としてダウンロードする。 */
  async function handleDownloadBackup() {
    if (!pristine) return;
    setBusy(true);
    setError('');
    try {
      downloadBytes(
        `edgetx-sdcard-backup-${timestampSuffix(new Date())}.zip`,
        await exportZip(pristine),
      );
    } catch (e) {
      setError(`バックアップの書き出しに失敗しました: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  /** インベントリ全体を取り込み直後の状態へ戻す（カード実物には触れない）。 */
  function handleRestoreAll() {
    if (!pristine) return;
    handleReplaceInventory(pristine);
    setWriteBackResults(null);
  }

  /** 1 ファイルを取り込み直後の状態へ戻す。 */
  function handleRevertFile(path: string) {
    const current = inventoryRef.current;
    if (!pristine || !current) return;
    handleReplaceInventory(revertToPristine(pristine, current, path));
  }

  /** 直接アクセス中の SD カードへ差分だけを書き戻し、結果を保持する。 */
  async function handleWriteBack() {
    const current = inventoryRef.current;
    if (!sdDirHandle || !cardState || !current) return;
    setBusy(true);
    setError('');
    try {
      const results = await writeBackFiles(sdDirHandle, planWriteBack(cardState, current));
      setWriteBackResults(results);
      const okPaths = results.filter((r) => r.ok).map((r) => r.path);
      if (okPaths.length > 0) {
        setCardState((prev) => (prev ? applyWrittenFiles(prev, current, okPaths) : prev));
      }
    } catch (e) {
      setError(`SD への書き戻しに失敗しました: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  const warnings = detection?.warnings ?? [];

  return (
    <div className="flex min-h-screen flex-col bg-[#0b0f14] text-zinc-100">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-sky-700 focus:px-3 focus:py-2 focus:text-sm focus:text-white"
      >
        本文へスキップ
      </a>
      {/* ヘッダー: 機種・バージョン・変更数・警告（スクロール時も状態が見えるよう固定） */}
      <header className="sticky top-0 z-40 border-b border-zinc-800 bg-[#0b0f14]/95 px-4 py-3 backdrop-blur">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <h1 className="text-lg font-bold">EdgeTX Customizer</h1>
          <span className="text-sm text-zinc-300">
            機種: {profileSummary(detection)}
            {detection && (
              <span className="ml-2 rounded bg-zinc-800 px-1.5 py-0.5 text-xs">
                判定: {STATUS_LABEL[detection.status]}
              </span>
            )}
          </span>
          <span className="text-sm text-zinc-300">
            SD バージョン: {detection?.sdVersion ?? '不明'}
          </span>
          <span className="text-sm text-zinc-300">
            ファイル: {inventory ? `${inventory.files.length} 件` : '—'}
          </span>
          {/* 未書き出しの変更は色＋文言のバッジで常時分かるようにする */}
          {changes.length > 0 ? (
            <span className="rounded bg-amber-950/60 px-2 py-0.5 text-sm font-medium text-amber-300 ring-1 ring-amber-800">
              未書き出しの変更 {changes.length} 件
            </span>
          ) : (
            <span className="text-sm text-zinc-400">変更なし</span>
          )}
          {busy && (
            <span role="status" className="flex items-center gap-2 text-sm text-sky-300">
              <span
                aria-hidden
                className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-sky-300 border-t-transparent"
              />
              処理中…
            </span>
          )}
        </div>
        {(warnings.length > 0 || error) && (
          <div className="mt-2 space-y-1">
            {warnings.map((w) => (
              <p key={w} className="text-sm text-amber-400">
                ⚠ {w}
              </p>
            ))}
            {error && (
              <p role="alert" className="text-sm text-red-400">
                {error}
              </p>
            )}
          </div>
        )}
      </header>

      <div className="flex flex-1 flex-col md:flex-row">
        {/*
          ナビゲーション: md 以上は左サイドバー（グループ見出し付き）、
          md 未満は横スクロールのタブ列にして本文幅を圧迫しない。
        */}
        <nav
          aria-label="セクション"
          className="shrink-0 overflow-x-auto border-b border-zinc-800 p-2 md:w-52 md:overflow-visible md:border-b-0 md:border-r"
        >
          <div className="flex gap-1 md:block md:space-y-4">
            {SECTION_GROUPS.map((group) => (
              <div key={group.label} className="flex gap-1 md:block">
                <p
                  aria-hidden
                  className="hidden px-3 pb-1 text-xs font-semibold uppercase tracking-wide text-zinc-500 md:block"
                >
                  {group.label}
                </p>
                {group.sections.map((s) => (
                  <button
                    key={s.id}
                    onClick={() => setSection(s.id)}
                    aria-current={section === s.id ? 'page' : undefined}
                    className={`whitespace-nowrap rounded px-3 py-2 text-left text-sm md:block md:w-full ${
                      section === s.id
                        ? 'bg-zinc-800 font-semibold text-white ring-1 ring-zinc-700'
                        : 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200'
                    }`}
                  >
                    {s.label}
                    {!IMPLEMENTED.has(s.id) && (
                      <span className="ml-2 text-xs text-zinc-600">未実装</span>
                    )}
                  </button>
                ))}
              </div>
            ))}
          </div>
        </nav>

        {/* 中央: 編集画面 */}
        <main id="main" aria-busy={busy} className="min-w-0 flex-1 p-4">
          <Suspense
            fallback={
              <p role="status" className="text-sm text-zinc-400">
                読み込み中…
              </p>
            }
          >
          {section === 'sd' ? (
            <SdManager
              inventory={inventory}
              detection={detection}
              sourceName={sourceName}
              busy={busy}
              changes={changes}
              directAccessSupported={isDirectAccessSupported()}
              isDirectSource={sdDirHandle !== null}
              writeBackPlan={writeBackPlan}
              writeBackResults={writeBackResults}
              onPickZip={() => zipInputRef.current?.click()}
              onPickFolder={() => folderInputRef.current?.click()}
              onPickDirectory={() => void handlePickDirectory()}
              onExport={handleExport}
              onDownloadBackup={() => void handleDownloadBackup()}
              onRestoreAll={handleRestoreAll}
              onRevertFile={handleRevertFile}
              onWriteBack={() => void handleWriteBack()}
            />
          ) : section === 'sound' ? (
            <SoundStudio inventory={inventory} onUpsertFile={handleUpsertFile} />
          ) : section === 'logo' ? (
            <LogoStudio
              inventory={inventory}
              detection={detection}
              onUpsertFile={handleUpsertFile}
            />
          ) : section === 'firmware' ? (
            <FirmwareSplash detection={detection} />
          ) : section === 'fc' ? (
            <FlightController />
          ) : section === 'elrs' ? (
            <ElrsLink />
          ) : section === 'esc' ? (
            <EscPanel />
          ) : section === 'radio' ? (
            <RadioConfig inventory={inventory} onUpsertFile={handleUpsertFile} />
          ) : section === 'model' ? (
            <ModelEditor
              inventory={inventory}
              detection={detection}
              onUpsertFile={handleUpsertFile}
            />
          ) : section === 'theme' ? (
            <ThemeStudio
              inventory={inventory}
              detection={detection}
              onUpsertFile={handleUpsertFile}
              onReplaceInventory={handleReplaceInventory}
            />
          ) : section === 'lua' ? (
            <LuaLibrary inventory={inventory} onReplaceInventory={handleReplaceInventory} />
          ) : section === 'package' ? (
            <PackageManager inventory={inventory} onReplaceInventory={handleReplaceInventory} />
          ) : (
            <section>
              <h2 className="text-base font-semibold">
                {SECTIONS.find((s) => s.id === section)?.label}
              </h2>
              <p className="mt-4 text-sm text-zinc-400">未実装です</p>
            </section>
          )}
          </Suspense>
        </main>
      </div>

      {/* 隠しファイル入力 */}
      <input
        ref={zipInputRef}
        type="file"
        accept=".zip,application/zip"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleZipFile(f);
          e.target.value = '';
        }}
      />
      <input
        ref={(el) => {
          folderInputRef.current = el;
          if (el) {
            el.setAttribute('webkitdirectory', '');
            el.setAttribute('directory', '');
          }
        }}
        type="file"
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) void handleFolderFiles(e.target.files);
          e.target.value = '';
        }}
      />
    </div>
  );
}
