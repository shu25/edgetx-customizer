import { useEffect, useMemo, useRef, useState } from 'react';
import type { Document } from 'yaml';
import { findFile, type SdInventory } from '../../core/file-system/inventory';
import type { DetectionResult } from '../../core/profiles/detect';
import {
  ConflictError,
  browserFetchBytes,
  installPackage,
  loadInstallRecords,
  uninstallPackage,
  type InstallRecord,
} from '../../core/packages/installer';
import type { PackageManifest } from '../../core/packages/manifest';
import { browserStore } from '../../core/packages/storage';
import { computeFit } from '../../core/image/fit';
import {
  THEME_COLOR_DEFS,
  THEME_COLOR_KEYS,
  THEME_DEFAULTS,
  colorToCss,
  createThemeDocument,
  cssToColor,
  formatColor,
  isValidThemeFolderName,
  parseThemeYml,
  serializeTheme,
  themeFolderNames,
  toEditorColors,
  type ThemeSummary,
} from '../../core/themes/theme';
import { extractPalette, paletteToThemeColors } from '../../core/themes/palette';
import { fetchText } from '../lua-library/gallery';
import {
  buildThemeManifest,
  isInstallableThemeFile,
  loadThemeFiles,
  loadThemeIndex,
  themeManifestName,
  themeRawUrl,
  type GithubContentEntry,
} from './gallery';
import ThemePreview from './ThemePreview';

interface Props {
  inventory: SdInventory | null;
  detection: DetectionResult | null;
  onUpsertFile: (path: string, bytes: Uint8Array) => Promise<void>;
  onReplaceInventory: (next: SdInventory) => void;
}

interface EditorState {
  folder: string;
  isNew: boolean;
  doc: Document;
  /** 元ファイルに存在した色キー（保存時に書き戻す対象の下限） */
  presentKeys: ReadonlySet<string>;
  summary: ThemeSummary;
  /** 編集モデル（13 キー全てに値がある） */
  colors: Record<string, number>;
  editedKeys: ReadonlySet<string>;
  unknownColorKeys: string[];
  invalidColors: Record<string, unknown>;
}

type IndexState =
  | { status: 'loading' }
  | { status: 'ready'; names: string[]; fromCache: boolean }
  | { status: 'error'; message: string };

interface GalleryDetail {
  name: string;
  files: GithubContentEntry[];
  fromCache: boolean;
}

const LOGO_SIZES = [
  { id: '480x272', width: 480, height: 272 },
  { id: '225x128', width: 225, height: 128 },
] as const;

/** 背景画像の対象解像度（structure.md にある公式の background_<res>.png 一覧）。 */
const BG_SIZES = [
  { id: '320x240', width: 320, height: 240 },
  { id: '320x480', width: 320, height: 480 },
  { id: '480x272', width: 480, height: 272 },
  { id: '480x320', width: 480, height: 320 },
  { id: '800x480', width: 800, height: 480 },
] as const;

function ColorField({
  value,
  onChange,
}: {
  value: number;
  onChange: (v: number) => void;
}) {
  const [text, setText] = useState(formatColor(value));
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) setText(formatColor(value));
  }, [value, focused]);
  return (
    <span className="flex items-center gap-1.5">
      <input
        type="color"
        value={colorToCss(value)}
        onChange={(e) => {
          const v = cssToColor(e.target.value);
          if (v !== null) onChange(v);
        }}
        className="h-7 w-9 shrink-0 cursor-pointer rounded border border-zinc-700 bg-zinc-900 p-0.5"
      />
      <input
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          const v = cssToColor(e.target.value);
          if (v !== null) onChange(v);
        }}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          setText(formatColor(value));
        }}
        spellCheck={false}
        className="w-24 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 font-mono text-xs outline-none focus:border-zinc-500"
      />
    </span>
  );
}

export default function ThemeStudio({
  inventory,
  detection,
  onUpsertFile,
  onReplaceInventory,
}: Props) {
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null);
  const [loadError, setLoadError] = useState('');
  const [newName, setNewName] = useState('');
  const [newBase, setNewBase] = useState<string>('defaults');
  const [logoSize, setLogoSize] = useState<(typeof LOGO_SIZES)[number]>(LOGO_SIZES[0]);
  const [bgSize, setBgSize] = useState<(typeof BG_SIZES)[number]>(BG_SIZES[2]);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const [index, setIndex] = useState<IndexState>({ status: 'loading' });
  const [indexReload, setIndexReload] = useState(0);
  const [detail, setDetail] = useState<GalleryDetail | null>(null);
  const [detailBusy, setDetailBusy] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [records, setRecords] = useState<InstallRecord[]>(() => loadInstallRecords(browserStore));
  const [busyName, setBusyName] = useState<string | null>(null);
  const [pendingConflict, setPendingConflict] = useState<{
    manifest: PackageManifest;
    dests: string[];
  } | null>(null);

  const paletteInputRef = useRef<HTMLInputElement>(null);
  const logoInputRef = useRef<HTMLInputElement>(null);
  const bgInputRef = useRef<HTMLInputElement>(null);

  const sdThemeFolders = useMemo(
    () => (inventory ? themeFolderNames(inventory.files.map((f) => f.path)) : []),
    [inventory],
  );

  // ---------- SD テーマの読み込み ----------
  useEffect(() => {
    if (!selectedFolder || !inventory) return;
    const entry = findFile(inventory, `THEMES/${selectedFolder}/theme.yml`);
    if (!entry) {
      setLoadError(`THEMES/${selectedFolder}/theme.yml が見つかりません`);
      setEditor(null);
      return;
    }
    try {
      const parsed = parseThemeYml(new TextDecoder().decode(entry.bytes));
      setEditor({
        folder: selectedFolder,
        isNew: false,
        doc: parsed.doc,
        presentKeys: new Set(Object.keys(parsed.colors)),
        summary: parsed.summary,
        colors: toEditorColors(parsed),
        editedKeys: new Set(),
        unknownColorKeys: parsed.unknownColorKeys,
        invalidColors: parsed.invalidColors,
      });
      setLoadError('');
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
      setEditor(null);
    }
    // inventory は依存に含めない: 保存後の状態再構築は doSave 内で行う。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedFolder]);

  // ---------- 公式 Gallery 一覧 ----------
  useEffect(() => {
    let cancelled = false;
    setIndex({ status: 'loading' });
    loadThemeIndex(fetchText, browserStore)
      .then((r) => {
        if (!cancelled) setIndex({ status: 'ready', names: r.names, fromCache: r.fromCache });
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setIndex({ status: 'error', message: e instanceof Error ? e.message : String(e) });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [indexReload]);

  // ---------- 編集操作 ----------
  function setColor(key: string, value: number) {
    setEditor((prev) =>
      prev
        ? {
            ...prev,
            colors: { ...prev.colors, [key]: value },
            editedKeys: new Set(prev.editedKeys).add(key),
          }
        : prev,
    );
  }

  function setSummaryField(key: keyof ThemeSummary, value: string) {
    setEditor((prev) => (prev ? { ...prev, summary: { ...prev.summary, [key]: value } } : prev));
  }

  function serializeEditor(): string | null {
    if (!editor) return null;
    const keysToWrite = new Set<string>([...editor.presentKeys, ...editor.editedKeys]);
    return serializeTheme(editor.doc, editor.summary, editor.colors, keysToWrite);
  }

  async function doSave() {
    if (!editor || !inventory) return;
    const text = serializeEditor();
    if (text === null) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await onUpsertFile(
        `THEMES/${editor.folder}/theme.yml`,
        new TextEncoder().encode(text),
      );
      // 保存内容で編集状態を再構築する（presentKeys 等を実ファイルに同期）。
      const parsed = parseThemeYml(text);
      setEditor({
        folder: editor.folder,
        isNew: false,
        doc: parsed.doc,
        presentKeys: new Set(Object.keys(parsed.colors)),
        summary: parsed.summary,
        colors: toEditorColors(parsed),
        editedKeys: new Set(),
        unknownColorKeys: parsed.unknownColorKeys,
        invalidColors: parsed.invalidColors,
      });
      setSelectedFolder(editor.folder);
      setMessage(`THEMES/${editor.folder}/theme.yml を保存しました`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  function doDownload() {
    const text = serializeEditor();
    if (text === null) return;
    const blob = new Blob([text], { type: 'text/yaml' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'theme.yml';
    a.click();
    URL.revokeObjectURL(url);
  }

  function startNewTheme() {
    setError('');
    setMessage('');
    const name = newName.trim();
    if (!isValidThemeFolderName(name)) {
      setError('フォルダ名が不正です（パス区切り等は使えません）');
      return;
    }
    if (sdThemeFolders.includes(name)) {
      setError(`THEMES/${name} は既に存在します。一覧から選択して編集してください`);
      return;
    }
    let baseColors: Record<string, number> = { ...THEME_DEFAULTS };
    if (newBase !== 'defaults' && inventory) {
      const entry = findFile(inventory, `THEMES/${newBase}/theme.yml`);
      if (!entry) {
        setError(`コピー元 THEMES/${newBase}/theme.yml が見つかりません`);
        return;
      }
      try {
        baseColors = toEditorColors(
          parseThemeYml(new TextDecoder().decode(entry.bytes)),
        );
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        return;
      }
    }
    const summary: ThemeSummary = { name, author: '', info: '' };
    setEditor({
      folder: name,
      isNew: true,
      doc: createThemeDocument(summary, baseColors),
      presentKeys: new Set(THEME_COLOR_KEYS),
      summary,
      colors: baseColors,
      editedKeys: new Set(),
      unknownColorKeys: [],
      invalidColors: {},
    });
    setSelectedFolder(null);
    setLoadError('');
  }

  async function decodeImageFile(file: File): Promise<{ img: HTMLImageElement; url: string }> {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.src = url;
    await img.decode();
    return { img, url };
  }

  async function handlePaletteImage(file: File) {
    if (!editor) return;
    setError('');
    setMessage('');
    let url = '';
    try {
      const decoded = await decodeImageFile(file);
      url = decoded.url;
      const { img } = decoded;
      const scale = Math.min(1, 160 / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.max(1, Math.round(img.naturalWidth * scale));
      const h = Math.max(1, Math.round(img.naturalHeight * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('canvas 2d コンテキストが使えません');
      ctx.drawImage(img, 0, 0, w, h);
      const data = ctx.getImageData(0, 0, w, h).data;
      const palette = extractPalette(data, 8);
      if (palette.length === 0) throw new Error('画像から色を抽出できませんでした');
      setEditor({
        ...editor,
        colors: paletteToThemeColors(palette),
        editedKeys: new Set(THEME_COLOR_KEYS),
      });
      setMessage(
        '画像からパレットを生成しました（割り当ては目安です。全色が編集対象になるため、保存すると 13 色すべてがファイルに書き込まれます）',
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  }

  /** 画像を cover で切り抜いて PNG 化し、テーマフォルダ内の destName へ書き込む。 */
  async function handleThemeImage(
    file: File,
    destName: string,
    width: number,
    height: number,
  ) {
    if (!editor || !inventory) return;
    setError('');
    setMessage('');
    setBusy(true);
    let url = '';
    try {
      const decoded = await decodeImageFile(file);
      url = decoded.url;
      const { img } = decoded;
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('canvas 2d コンテキストが使えません');
      const fit = computeFit(img.naturalWidth, img.naturalHeight, width, height, 'cover');
      ctx.drawImage(img, fit.dx, fit.dy, fit.drawWidth, fit.drawHeight);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/png'),
      );
      if (!blob) throw new Error('PNG への変換に失敗しました');
      await onUpsertFile(
        `THEMES/${editor.folder}/${destName}`,
        new Uint8Array(await blob.arrayBuffer()),
      );
      setMessage(`THEMES/${editor.folder}/${destName}（${width}×${height}）を書き込みました`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (url) URL.revokeObjectURL(url);
      setBusy(false);
    }
  }

  // ---------- Gallery ----------
  async function openGalleryTheme(name: string) {
    setDetailBusy(true);
    setDetailError('');
    try {
      const result = await loadThemeFiles(fetchText, browserStore, name);
      setDetail({ name, files: result.files, fromCache: result.fromCache });
    } catch (e) {
      setDetail(null);
      setDetailError(e instanceof Error ? e.message : String(e));
    } finally {
      setDetailBusy(false);
    }
  }

  const detailManifest = detail ? buildThemeManifest(detail.name, detail.files) : null;
  const detailRecord = detailManifest
    ? records.find((r) => r.name === detailManifest.name)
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
      setMessage(
        `テーマ「${record.name}」をインストールしました（${record.files.length} ファイル）`,
      );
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
      setMessage(`テーマ「${manifest.name}」をアンインストールしました`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyName(null);
    }
  }

  // ---------- ゲーティング ----------
  if (detection?.color === false) {
    return (
      <section>
        <h2 className="text-base font-semibold">Theme Studio</h2>
        <p className="mt-4 rounded border border-zinc-800 bg-zinc-950 p-4 text-sm text-zinc-300">
          テーマはカラー液晶機専用の機能です。読み込まれた SD はモノクロ機
          {detection.displayClass ? `（${detection.displayClass}）` : ''}向けと判定されたため、
          Theme Studio は使用できません。
        </p>
      </section>
    );
  }

  return (
    <section>
      <h2 className="text-base font-semibold">Theme Studio</h2>
      <p className="mt-1 text-sm text-zinc-400">
        カラー機用テーマ（/THEMES/&lt;名前&gt;/theme.yml）の編集と、公式テーマ
        リポジトリ（EdgeTX/themes）からのインストールができます。色変数は 13 個で、
        QM_BG / QM_FG は EdgeTX 2.12 以降でのみ使われます。
      </p>

      {!inventory && (
        <p className="mt-3 text-sm text-amber-400">
          ⚠ SD が読み込まれていません。テーマの新規作成と theme.yml のダウンロードは可能ですが、
          SD への保存と Gallery からのインストールには SD の読み込みが必要です
        </p>
      )}
      {inventory && detection && detection.color === undefined && (
        <p className="mt-3 text-sm text-amber-400">
          ⚠ 機種の画面種別（カラー/モノクロ）が判定できていません。モノクロ機ではテーマは
          動作しないため、保存前に機種を確認してください
        </p>
      )}

      {message && <p className="mt-3 text-sm text-emerald-400">{message}</p>}
      {error && <p role="alert" className="mt-3 text-sm text-red-400">{error}</p>}

      {/* SD 内テーマ一覧 + 新規作成 */}
      <div className="mt-4 rounded border border-zinc-800 bg-zinc-950 p-3">
        <h3 className="text-sm font-semibold">SD 内のテーマ</h3>
        {inventory ? (
          sdThemeFolders.length > 0 ? (
            <div className="mt-2 flex flex-wrap gap-2">
              {sdThemeFolders.map((name) => (
                <button
                  key={name}
                  onClick={() => setSelectedFolder(name)}
                  className={`rounded px-3 py-1.5 text-sm ${
                    editor && !editor.isNew && editor.folder === name
                      ? 'bg-zinc-700 text-white'
                      : 'bg-zinc-800 text-zinc-200 hover:bg-zinc-700'
                  }`}
                >
                  {name}
                  {records.some((r) => r.name === themeManifestName(name)) && (
                    <span className="ml-1.5 text-xs text-emerald-300">PKG</span>
                  )}
                </button>
              ))}
            </div>
          ) : (
            <p className="mt-2 text-sm text-zinc-500">/THEMES/ にテーマがありません</p>
          )
        ) : (
          <p className="mt-2 text-sm text-zinc-500">SD 未読み込み</p>
        )}
        {loadError && <p role="alert" className="mt-2 text-sm text-red-400">{loadError}</p>}

        <div className="mt-3 flex flex-wrap items-end gap-2 border-t border-zinc-800 pt-3">
          <label className="text-xs text-zinc-400">
            新規テーマのフォルダ名
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="例: MyTheme"
              className="mt-1 block w-48 rounded border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm text-zinc-100 outline-none focus:border-zinc-500"
            />
          </label>
          <label className="text-xs text-zinc-400">
            ベース
            <select
              value={newBase}
              onChange={(e) => setNewBase(e.target.value)}
              className="mt-1 block rounded border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm"
            >
              <option value="defaults">EdgeTX 既定色</option>
              {sdThemeFolders.map((name) => (
                <option key={name} value={name}>
                  {name} をコピー
                </option>
              ))}
            </select>
          </label>
          <button
            onClick={startNewTheme}
            className="rounded bg-sky-700 px-3 py-1.5 text-sm text-white hover:bg-sky-600"
          >
            新規作成
          </button>
        </div>
      </div>

      {/* エディタ */}
      {editor && (
        <div className="mt-4 flex flex-col gap-4 xl:flex-row">
          <div className="min-w-0 flex-1 rounded border border-zinc-800 bg-zinc-950 p-3">
            <h3 className="text-sm font-semibold">
              {editor.isNew ? '新規テーマ' : 'テーマ'}: THEMES/{editor.folder}/
            </h3>

            <div className="mt-3 grid grid-cols-1 gap-2 md:grid-cols-3">
              {(
                [
                  ['name', 'テーマ名'],
                  ['author', '作者'],
                  ['info', '説明'],
                ] as [keyof ThemeSummary, string][]
              ).map(([key, label]) => (
                <label key={key} className="text-xs text-zinc-400">
                  {label}
                  <input
                    value={editor.summary[key]}
                    onChange={(e) => setSummaryField(key, e.target.value)}
                    className="mt-1 block w-full rounded border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm text-zinc-100 outline-none focus:border-zinc-500"
                  />
                </label>
              ))}
            </div>

            {editor.unknownColorKeys.length > 0 && (
              <p className="mt-3 text-xs text-zinc-500">
                未知の色キー（{editor.unknownColorKeys.join(', ')}
                ）は編集対象外ですが、保存時にそのまま保持されます
              </p>
            )}
            {Object.keys(editor.invalidColors).length > 0 && (
              <p className="mt-3 text-xs text-amber-400">
                ⚠ 解釈できなかった色値: {Object.keys(editor.invalidColors).join(', ')}
                （編集しない限り元の表記のまま保持されます）
              </p>
            )}

            <table className="mt-3 w-full text-sm">
              <tbody>
                {THEME_COLOR_DEFS.map((def) => {
                  const inFile = editor.presentKeys.has(def.key) || editor.editedKeys.has(def.key);
                  return (
                    <tr key={def.key} className="border-b border-zinc-900">
                      <td className="py-1.5 pr-2">
                        <span className="font-medium">{def.label}</span>{' '}
                        <span className="font-mono text-xs text-zinc-500">{def.key}</span>
                        {def.since212 && (
                          <span className="ml-1.5 rounded bg-zinc-800 px-1 py-0.5 text-[10px] text-zinc-300">
                            2.12+
                          </span>
                        )}
                        {!inFile && (
                          <span className="ml-1.5 text-[10px] text-zinc-500">
                            （ファイルに未収録・既定値を表示）
                          </span>
                        )}
                        <span className="block text-xs text-zinc-500">{def.description}</span>
                      </td>
                      <td className="py-1.5 text-right">
                        <span className="flex items-center justify-end gap-2">
                          <ColorField
                            value={editor.colors[def.key]}
                            onChange={(v) => setColor(def.key, v)}
                          />
                          <button
                            onClick={() => setColor(def.key, THEME_DEFAULTS[def.key])}
                            title="既定値に戻す"
                            className="rounded bg-zinc-800 px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-700"
                          >
                            既定
                          </button>
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            <div className="mt-3 flex flex-wrap gap-2">
              <button
                onClick={() => void doSave()}
                disabled={!inventory || busy}
                className="rounded bg-sky-700 px-3 py-1.5 text-sm text-white hover:bg-sky-600 disabled:opacity-50"
              >
                SD に保存（theme.yml）
              </button>
              <button
                onClick={doDownload}
                className="rounded bg-zinc-800 px-3 py-1.5 text-sm hover:bg-zinc-700"
              >
                theme.yml をダウンロード
              </button>
              <button
                onClick={() => paletteInputRef.current?.click()}
                className="rounded bg-zinc-800 px-3 py-1.5 text-sm hover:bg-zinc-700"
              >
                画像からパレット生成
              </button>
            </div>

            <div className="mt-3 flex flex-wrap items-end gap-2 border-t border-zinc-800 pt-3">
              <label className="text-xs text-zinc-400">
                logo.png のサイズ（実テーマの主な実績値）
                <select
                  value={logoSize.id}
                  onChange={(e) =>
                    setLogoSize(LOGO_SIZES.find((s) => s.id === e.target.value) ?? LOGO_SIZES[0])
                  }
                  className="mt-1 block rounded border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm"
                >
                  {LOGO_SIZES.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.width}×{s.height}
                    </option>
                  ))}
                </select>
              </label>
              <button
                onClick={() => logoInputRef.current?.click()}
                disabled={!inventory || busy}
                className="rounded bg-zinc-800 px-3 py-1.5 text-sm hover:bg-zinc-700 disabled:opacity-50"
              >
                画像から logo.png を作成
              </button>
              <label className="text-xs text-zinc-400">
                背景画像の解像度
                <select
                  value={bgSize.id}
                  onChange={(e) =>
                    setBgSize(BG_SIZES.find((s) => s.id === e.target.value) ?? BG_SIZES[2])
                  }
                  className="mt-1 block rounded border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm"
                >
                  {BG_SIZES.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.width}×{s.height}
                    </option>
                  ))}
                </select>
              </label>
              <button
                onClick={() => bgInputRef.current?.click()}
                disabled={!inventory || busy}
                className="rounded bg-zinc-800 px-3 py-1.5 text-sm hover:bg-zinc-700 disabled:opacity-50"
              >
                画像から background を作成
              </button>
            </div>
          </div>

          <div className="w-full shrink-0 xl:w-[420px]">
            <h3 className="text-sm font-semibold">プレビュー（モック画面）</h3>
            <div className="mt-2">
              <ThemePreview colors={editor.colors} themeName={editor.summary.name} />
            </div>
            <p className="mt-2 text-xs text-zinc-500">
              実機の画面レイアウト再現ではなく、色の組み合わせ確認用です。
            </p>
          </div>
        </div>
      )}

      {/* 公式 Gallery */}
      <div className="mt-6 rounded border border-zinc-800 bg-zinc-950 p-3">
        <h3 className="text-sm font-semibold">公式テーマ Gallery（EdgeTX/themes）</h3>
        <p className="mt-1 text-xs text-zinc-500">
          GitHub API からテーマ一覧を取得します（未認証 API のためレート制限があり、
          応答はキャッシュされます）。インストールは theme.yml / logo.png /
          background / screenshot のみを /THEMES/&lt;名前&gt;/ へ入れ、Package Manager で
          管理されます（アンインストールもそちらと共通）。
        </p>

        {index.status === 'loading' && (
          <p className="mt-3 text-sm text-zinc-400">テーマ一覧を読み込み中…</p>
        )}
        {index.status === 'error' && (
          <div className="mt-3 space-y-2">
            <p role="alert" className="text-sm text-red-400">
              テーマ一覧の取得に失敗しました: {index.message}（キャッシュもありません）
            </p>
            <button
              onClick={() => setIndexReload((k) => k + 1)}
              className="rounded bg-zinc-800 px-3 py-1.5 text-sm hover:bg-zinc-700"
            >
              再試行
            </button>
          </div>
        )}
        {index.status === 'ready' && (
          <>
            {index.fromCache && (
              <p className="mt-2 text-sm text-amber-400">
                ⚠ ネットワーク取得に失敗したため、キャッシュ済みの一覧を表示しています
              </p>
            )}
            <div className="mt-3 flex flex-wrap gap-1.5">
              {index.names.map((name) => {
                const installed = records.some((r) => r.name === themeManifestName(name));
                return (
                  <button
                    key={name}
                    onClick={() => void openGalleryTheme(name)}
                    className={`rounded px-2 py-1 text-xs ${
                      detail?.name === name
                        ? 'bg-zinc-600 text-white'
                        : 'bg-zinc-800 text-zinc-200 hover:bg-zinc-700'
                    }`}
                  >
                    {name}
                    {installed && <span className="ml-1 text-emerald-300">●</span>}
                  </button>
                );
              })}
            </div>

            {detailBusy && <p className="mt-3 text-sm text-zinc-400">ファイル一覧を読み込み中…</p>}
            {detailError && (
              <p role="alert" className="mt-3 text-sm text-red-400">
                ファイル一覧の取得に失敗しました: {detailError}
              </p>
            )}

            {detail && (
              <div className="mt-4 border-t border-zinc-800 pt-3">
                <h4 className="text-sm font-semibold">{detail.name}</h4>
                {detail.fromCache && (
                  <p className="mt-1 text-xs text-amber-400">
                    ⚠ キャッシュ済みのファイル一覧を表示しています
                  </p>
                )}
                {detail.files.some((f) => f.name === 'screenshot1.png') && (
                  <img
                    src={themeRawUrl(detail.name, 'screenshot1.png')}
                    alt=""
                    loading="lazy"
                    className="mt-2 w-full max-w-[480px] rounded border border-zinc-800"
                  />
                )}
                <ul className="mt-2 space-y-0.5 text-xs text-zinc-400">
                  {detail.files
                    .filter((f) => f.type === 'file')
                    .map((f) => (
                      <li key={f.name}>
                        {f.name}
                        {isInstallableThemeFile(f.name) ? (
                          <span className="ml-2 text-emerald-400">インストール対象</span>
                        ) : (
                          <span className="ml-2 text-zinc-600">対象外</span>
                        )}
                      </li>
                    ))}
                </ul>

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
                        onClick={() =>
                          void doInstall(pendingConflict.manifest, pendingConflict.dests)
                        }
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

                <div className="mt-3">
                  {!detailManifest ? (
                    <p className="text-sm text-amber-400">
                      このフォルダには theme.yml が無いため、テーマとしてインストールできません
                    </p>
                  ) : detailRecord ? (
                    <span className="flex items-center gap-2">
                      <span className="text-sm text-emerald-400">
                        インストール済み（{new Date(detailRecord.installedAt).toLocaleString('ja-JP')}）
                      </span>
                      <button
                        onClick={() => void doUninstall(detailManifest)}
                        disabled={!inventory || busyName !== null}
                        className="rounded bg-zinc-800 px-3 py-1.5 text-sm text-zinc-100 hover:bg-zinc-700 disabled:opacity-50"
                      >
                        アンインストール
                      </button>
                    </span>
                  ) : (
                    <button
                      onClick={() => void doInstall(detailManifest)}
                      disabled={!inventory || busyName !== null}
                      className="rounded bg-sky-700 px-3 py-1.5 text-sm text-white hover:bg-sky-600 disabled:opacity-50"
                    >
                      {busyName === detailManifest.name ? '処理中…' : 'インストール'}
                    </button>
                  )}
                  {!inventory && detailManifest && !detailRecord && (
                    <p className="mt-1 text-xs text-amber-400">
                      インストールには SD カード（ZIP / フォルダ）の読み込みが必要です
                    </p>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* 隠しファイル入力 */}
      <input
        ref={paletteInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handlePaletteImage(f);
          e.target.value = '';
        }}
      />
      <input
        ref={logoInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleThemeImage(f, 'logo.png', logoSize.width, logoSize.height);
          e.target.value = '';
        }}
      />
      <input
        ref={bgInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleThemeImage(f, `background_${bgSize.id}.png`, bgSize.width, bgSize.height);
          e.target.value = '';
        }}
      />
    </section>
  );
}
