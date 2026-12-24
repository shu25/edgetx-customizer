import { useEffect, useMemo, useState } from 'react';
import type { Document } from 'yaml';
import {
  findFile,
  sha256Hex,
  type SdInventory,
} from '../../core/file-system/inventory';
import type { DetectionResult } from '../../core/profiles/detect';
import { toTree, type YamlTreeNode } from '../../core/radio/radioConfig';
import {
  LABELS_YML_PATH,
  LEGACY_MODELS_YML_PATH,
  TIMER_MODES,
  TIMER_PERSISTENT,
  applyModelEdits,
  buildDuplicateBytes,
  buildNewModelBytes,
  buildSavedModel,
  computeIndexMismatches,
  computeModelChanges,
  currentModelRef,
  defaultDuplicateName,
  formatTimerStart,
  limitsForDisplayClass,
  listImageFiles,
  listModels,
  listTimers,
  loadModel,
  modelNameProblem,
  nextModelFilename,
  parseLabelsCsv,
  parseModelHeader,
  parseLabelsIndex,
  parseTimerStart,
  snapshotModelValues,
  updateLabelsIndexForModel,
  utf8Length,
  validateLabel,
  type LabelsIndex,
  type ModelHeaderInfo,
  type ModelLimits,
  type ModelSnapshot,
  type SavedModel,
} from '../../core/models/modelEditor';
import { MODEL_TEMPLATE_SOURCE } from '../../core/models/modelTemplate';

interface Props {
  inventory: SdInventory | null;
  detection: DetectionResult | null;
  onUpsertFile: (path: string, bytes: Uint8Array) => Promise<void>;
}

interface Session {
  path: string;
  sourceSha: string;
  restoreBytes: Uint8Array;
  doc: Document | null;
  loadError?: string;
  header: ModelHeaderInfo | null;
  baseline: ModelSnapshot;
  lastSavedSha: string | null;
  generation: number;
}

interface PendingSave {
  saved: SavedModel;
  indexBytes: Uint8Array | null;
}

interface PendingCreate {
  kind: 'create' | 'duplicate';
  filename: string;
  path: string;
  name: string;
  bytes: Uint8Array;
  indexBytes: Uint8Array | null;
}

export default function ModelEditor({ inventory, detection, onUpsertFile }: Props) {
  const limits: ModelLimits = useMemo(
    () => limitsForDisplayClass(detection?.displayClass),
    [detection?.displayClass],
  );
  const models = useMemo(() => (inventory ? listModels(inventory) : []), [inventory]);
  const imageFiles = useMemo(() => (inventory ? listImageFiles(inventory) : []), [inventory]);
  const labelsEntry = useMemo(
    () => (inventory ? findFile(inventory, LABELS_YML_PATH) : undefined),
    [inventory],
  );
  const legacyEntry = useMemo(
    () => (inventory ? findFile(inventory, LEGACY_MODELS_YML_PATH) : undefined),
    [inventory],
  );
  const labelsIndex: LabelsIndex | null = useMemo(
    () => (labelsEntry ? parseLabelsIndex(labelsEntry.bytes) : null),
    [labelsEntry],
  );
  const mismatches = useMemo(
    () =>
      labelsIndex
        ? computeIndexMismatches(
            labelsIndex,
            models.map((m) => ({ filename: m.filename, header: m.header })),
          )
        : [],
    [labelsIndex, models],
  );
  const currentRef = useMemo(() => (inventory ? currentModelRef(inventory) : null), [inventory]);

  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [generation, setGeneration] = useState(0);
  const [, setTick] = useState(0);
  const [pendingSave, setPendingSave] = useState<PendingSave | null>(null);
  const [pendingCreate, setPendingCreate] = useState<PendingCreate | null>(null);
  const [newModelName, setNewModelName] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  // 選択が無ければ「現在のモデル → 先頭」の順で自動選択する
  const effectivePath =
    selectedPath && models.some((m) => m.path === selectedPath)
      ? selectedPath
      : (models.find(
          (m) =>
            (currentRef?.filename && m.filename === currentRef.filename) ||
            (currentRef?.slot !== undefined && m.slot === currentRef.slot),
        )?.path ?? models[0]?.path ?? null);

  const entry = useMemo(
    () => (inventory && effectivePath ? findFile(inventory, effectivePath) : undefined),
    [inventory, effectivePath],
  );
  const entrySha = entry?.sha256;

  useEffect(() => {
    if (!entry || !entrySha || !effectivePath) {
      setSession(null);
      return;
    }
    setSession((prev) => {
      if (
        prev &&
        prev.path === effectivePath &&
        prev.generation === generation &&
        (entrySha === prev.sourceSha || entrySha === prev.lastSavedSha)
      ) {
        return prev;
      }
      const loaded = loadModel(entry.bytes);
      return {
        path: effectivePath,
        sourceSha: entrySha,
        restoreBytes: entry.bytes,
        doc: loaded.doc,
        loadError: loaded.error,
        header: loaded.header,
        baseline: loaded.doc ? snapshotModelValues(loaded.doc) : { timers: {} },
        lastSavedSha: null,
        generation,
      };
    });
    setPendingSave(null);
    // entry は sha で代表させる
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entrySha, effectivePath, generation]);

  if (!inventory) {
    return (
      <section>
        <h2 className="text-base font-semibold">Model Editor</h2>
        <p className="mt-4 text-sm text-zinc-400">
          SD カードが読み込まれていません。SD Manager から ZIP / フォルダを取り込んでください。
        </p>
      </section>
    );
  }

  const doc = session?.doc ?? null;
  const header = session?.header ?? null;
  const changes = doc ? computeModelChanges(session!.baseline, doc) : [];
  const timers = doc ? listTimers(doc) : [];
  const isCurrent = (filename: string, slot: number | null): boolean =>
    (currentRef?.filename !== undefined && currentRef.filename === filename) ||
    (currentRef?.slot !== undefined && slot !== null && currentRef.slot === slot);

  /** labels.yml が解釈可能なら、指定モデルのエントリを同期したバイト列を返す。 */
  function buildIndexSync(filename: string, hdr: ModelHeaderInfo): Uint8Array | null {
    if (!labelsEntry || !labelsIndex) return null;
    try {
      return updateLabelsIndexForModel(labelsEntry.bytes, filename, hdr);
    } catch {
      return null;
    }
  }

  function refreshDocState() {
    if (doc) {
      setSession((prev) =>
        prev && prev.doc ? { ...prev, header: parseModelHeader(doc) } : prev,
      );
    }
    setPendingSave(null);
    setTick((t) => t + 1);
  }

  function prepareSave() {
    if (!doc || !session) return;
    setError('');
    try {
      const saved = buildSavedModel(doc);
      const hdr = parseModelHeader(doc);
      const indexBytes = hdr ? buildIndexSync(basenameOf(session.path), hdr) : null;
      setPendingSave({ saved, indexBytes });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function confirmSave() {
    if (!pendingSave || !session) return;
    setBusy(true);
    setError('');
    try {
      await onUpsertFile(session.path, pendingSave.saved.bytes);
      if (pendingSave.indexBytes) await onUpsertFile(LABELS_YML_PATH, pendingSave.indexBytes);
      const sha = await sha256Hex(pendingSave.saved.bytes);
      setSession((prev) =>
        prev && prev.doc
          ? {
              ...prev,
              lastSavedSha: sha,
              baseline: snapshotModelValues(prev.doc),
              header: parseModelHeader(prev.doc),
            }
          : prev,
      );
      setNotice(
        `保存しました（${session.path}${pendingSave.indexBytes ? ' + labels.yml の索引も同期' : ''}）。ZIP 出力に反映されます。`,
      );
      setPendingSave(null);
    } catch (e) {
      setError(`保存に失敗しました: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  async function restoreOriginal() {
    if (!session) return;
    setBusy(true);
    setError('');
    try {
      await onUpsertFile(session.path, session.restoreBytes);
      const restoredHeader = loadModel(session.restoreBytes).header;
      if (restoredHeader) {
        const indexBytes = buildIndexSync(basenameOf(session.path), restoredHeader);
        if (indexBytes) await onUpsertFile(LABELS_YML_PATH, indexBytes);
      }
      setGeneration((g) => g + 1);
      setSession(null);
      setPendingSave(null);
      setNotice('読み込み時点の内容に復元しました。');
    } catch (e) {
      setError(`復元に失敗しました: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  function prepareCreate() {
    setError('');
    const name = newModelName.trim() === '' ? 'New Model' : newModelName;
    const problem = modelNameProblem(name, limits);
    if (problem) {
      setError(problem);
      return;
    }
    const slot = nextModelFilename(models.map((m) => m.filename), limits.slotStyle);
    if (!slot) {
      setError('空きのモデルスロットがありません');
      return;
    }
    try {
      const bytes = buildNewModelBytes(name, limits);
      const hdr = loadModel(bytes).header;
      setPendingCreate({
        kind: 'create',
        filename: slot.filename,
        path: `MODELS/${slot.filename}`,
        name,
        bytes,
        indexBytes: hdr ? buildIndexSync(slot.filename, hdr) : null,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  function prepareDuplicate(sourcePath: string) {
    setError('');
    const source = inventory ? findFile(inventory, sourcePath) : undefined;
    if (!source) return;
    const slot = nextModelFilename(models.map((m) => m.filename), limits.slotStyle);
    if (!slot) {
      setError('空きのモデルスロットがありません');
      return;
    }
    const srcHeader = loadModel(source.bytes).header;
    const newName = srcHeader ? defaultDuplicateName(srcHeader.name, limits) : null;
    try {
      const bytes = buildDuplicateBytes(source.bytes, newName, limits);
      const hdr = loadModel(bytes).header;
      setPendingCreate({
        kind: 'duplicate',
        filename: slot.filename,
        path: `MODELS/${slot.filename}`,
        name: hdr?.name ?? '',
        bytes,
        indexBytes: hdr ? buildIndexSync(slot.filename, hdr) : null,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function confirmCreate() {
    if (!pendingCreate) return;
    setBusy(true);
    setError('');
    try {
      await onUpsertFile(pendingCreate.path, pendingCreate.bytes);
      if (pendingCreate.indexBytes) await onUpsertFile(LABELS_YML_PATH, pendingCreate.indexBytes);
      setNotice(
        `${pendingCreate.kind === 'create' ? '新規モデルを作成' : 'モデルを複製'}しました: ${pendingCreate.path}（${pendingCreate.name}）`,
      );
      setPendingCreate(null);
      setNewModelName('');
      setSelectedPath(pendingCreate.path);
    } catch (e) {
      setError(`作成に失敗しました: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-6">
      <div>
        <h2 className="text-base font-semibold">Model Editor</h2>
        <p className="mt-1 text-sm text-zinc-400">
          /MODELS のモデル設定（YAML、チェックサムなし）。編集できるのはファームウェアソースで
          確認できた基本項目（名前・タイマー・モデル画像・ラベル）だけで、それ以外は
          読み取り専用ツリーで表示します。RF モジュール設定（moduleData）はバインドを
          壊し得るため編集しません。
        </p>
        {notice && <p className="mt-2 text-sm text-emerald-400">{notice}</p>}
        {error && <p role="alert" className="mt-2 text-sm text-red-400">{error}</p>}
      </div>

      {/* 索引ファイル (labels.yml / models.yml) の状態 */}
      <div className="rounded border border-zinc-800 bg-zinc-900/50 p-3">
        <h3 className="text-sm font-semibold text-zinc-200">索引ファイル</h3>
        {labelsEntry ? (
          labelsIndex ? (
            <p className="mt-1 text-sm text-zinc-300">
              labels.yml: ラベル {labelsIndex.labels.length} 件 / モデルエントリ{' '}
              {labelsIndex.entries.size} 件
              {labelsIndex.labels.length > 0 && (
                <span className="text-zinc-400">（{labelsIndex.labels.join(', ')}）</span>
              )}
            </p>
          ) : (
            <p className="mt-1 text-sm text-amber-400">
              ⚠ labels.yml はありますが解釈できませんでした。索引の同期は行いません。
            </p>
          )
        ) : (
          <p className="mt-1 text-sm text-zinc-400">
            labels.yml はありません（カラー機では実機が自動生成します。このツールからは作成しません）。
          </p>
        )}
        {legacyEntry && (
          <p className="mt-1 text-sm text-amber-400">
            ⚠ 旧形式の索引 models.yml があります。現行ファームウェアの索引は labels.yml で、
            models.yml は読み込み経路では参照されません（編集も削除もしません）。
          </p>
        )}
        {mismatches.length > 0 && (
          <ul className="mt-2 space-y-0.5 text-sm text-amber-300">
            {mismatches.map((m) => (
              <li key={`${m.kind}:${m.filename}`}>
                ⚠ {m.filename}: {m.detail}
                <span className="text-zinc-500">（実機が次回起動・保存時に自動で直します）</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* モデル一覧 */}
      <div>
        <h3 className="text-sm font-semibold text-zinc-200">モデル一覧（{models.length} 件）</h3>
        {models.length === 0 && (
          <p className="mt-2 text-sm text-zinc-500">/MODELS にモデルファイルがありません。</p>
        )}
        <div className="mt-2 space-y-1">
          {models.map((m) => (
            <div
              key={m.path}
              className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded border px-3 py-2 text-sm ${
                m.path === effectivePath
                  ? 'border-zinc-500 bg-zinc-800/70'
                  : 'border-zinc-800 bg-zinc-900/50'
              }`}
            >
              <span className="font-mono text-zinc-200">{m.filename}</span>
              <span className="font-semibold text-zinc-100">
                {m.parseError ? '（読み込みエラー）' : (m.header?.name ?? '（名前なし）')}
              </span>
              {isCurrent(m.filename, m.slot) && (
                <span className="rounded bg-emerald-900 px-1.5 py-0.5 text-xs text-emerald-200">
                  現在のモデル
                </span>
              )}
              {m.slot === null && (
                <span className="rounded bg-amber-900 px-1.5 py-0.5 text-xs text-amber-200">
                  model&lt;数字&gt;.yml でないため実機の走査対象外
                </span>
              )}
              {m.header && m.header.labels.length > 0 && (
                <span className="text-xs text-zinc-400">
                  ラベル: {m.header.labels.join(', ')}
                </span>
              )}
              <span className="text-xs text-zinc-500">{m.size} バイト</span>
              <span className="ml-auto flex gap-2">
                <button
                  onClick={() => {
                    setSelectedPath(m.path);
                    setNotice('');
                    setError('');
                  }}
                  className="rounded bg-zinc-700 px-2 py-1 text-xs text-white hover:bg-zinc-600"
                >
                  編集
                </button>
                <button
                  onClick={() => prepareDuplicate(m.path)}
                  disabled={busy}
                  className="rounded bg-zinc-800 px-2 py-1 text-xs text-zinc-200 hover:bg-zinc-700 disabled:opacity-40"
                >
                  複製
                </button>
              </span>
            </div>
          ))}
        </div>

        {/* 新規作成 */}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <input
            value={newModelName}
            onChange={(e) => setNewModelName(e.target.value)}
            placeholder="新しいモデル名"
            className="w-56 rounded border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm text-zinc-100"
          />
          <button
            onClick={prepareCreate}
            disabled={busy}
            className="rounded bg-zinc-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-zinc-600 disabled:opacity-40"
          >
            テンプレートから新規作成
          </button>
          <span className="text-xs text-zinc-500">
            テンプレート: {MODEL_TEMPLATE_SOURCE}
            {limits.slotStyle === 'list' &&
              '（カラー機用テンプレートのため、モノクロ機では余分なセクションが含まれますが実機は読み飛ばします）'}
          </span>
        </div>

        {pendingCreate && (
          <div className="mt-3 rounded border border-amber-800 bg-amber-950/40 p-3">
            <p className="text-sm font-semibold text-amber-200">
              {pendingCreate.kind === 'create' ? '新規モデルの作成' : 'モデルの複製'}の確認
            </p>
            <p className="mt-1 text-sm text-zinc-200">
              {pendingCreate.path} を作成します（モデル名: {pendingCreate.name}、{' '}
              {pendingCreate.bytes.length} バイト）
              {pendingCreate.indexBytes && '。labels.yml の索引にも登録します'}
            </p>
            <div className="mt-2 flex gap-2">
              <button
                onClick={() => void confirmCreate()}
                disabled={busy}
                className="rounded bg-amber-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-amber-600 disabled:opacity-40"
              >
                作成する
              </button>
              <button
                onClick={() => setPendingCreate(null)}
                disabled={busy}
                className="rounded bg-zinc-800 px-3 py-1.5 text-sm text-zinc-200 hover:bg-zinc-700 disabled:opacity-40"
              >
                キャンセル
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 編集セクション */}
      {entry && !session && <p className="text-sm text-zinc-400">読み込み中…</p>}
      {session && session.loadError && (
        <p role="alert" className="text-sm text-red-400">
          ⚠ {session.path} を解釈できませんでした（{session.loadError}）。編集は無効化されています。
        </p>
      )}
      {session && doc && (
        <div className="space-y-6">
          <div>
            <h3 className="text-sm font-semibold text-zinc-200">
              編集中: <span className="font-mono">{session.path}</span>
            </h3>

            {!header && (
              <p className="mt-2 text-sm text-amber-400">
                ⚠ header が無い/壊れているため、基本項目は編集できません（ツリー表示のみ）。
              </p>
            )}

            {header && (
              <div className="mt-3 space-y-4">
                {/* モデル名 */}
                <div className="rounded border border-zinc-800 bg-zinc-900/50 p-3">
                  <div className="flex flex-wrap items-baseline gap-x-3">
                    <span className="text-sm font-semibold text-zinc-100">モデル名</span>
                    <span className="font-mono text-xs text-zinc-500">header.name</span>
                    <span className="text-xs text-zinc-500">
                      最大 {limits.nameMaxBytes} バイト（この機種クラス）
                    </span>
                  </div>
                  <TextCommitField
                    key={`name:${session.path}:${session.generation}`}
                    initial={header.name}
                    onCommit={(v) => {
                      const { rejected } = applyModelEdits(doc, { name: v }, limits);
                      if (rejected.length > 0) {
                        setError(`モデル名を適用できませんでした（最大 ${limits.nameMaxBytes} バイト、制御文字不可）`);
                      } else {
                        setError('');
                      }
                      refreshDocState();
                    }}
                  />
                </div>

                {/* モデル画像 */}
                {header.hasBitmapKey && limits.supportsBitmap && (
                  <div className="rounded border border-zinc-800 bg-zinc-900/50 p-3">
                    <div className="flex flex-wrap items-baseline gap-x-3">
                      <span className="text-sm font-semibold text-zinc-100">モデル画像</span>
                      <span className="font-mono text-xs text-zinc-500">header.bitmap</span>
                      <span className="text-xs text-zinc-500">/IMAGES 内のファイルから選択</span>
                    </div>
                    <select
                      value={header.bitmap}
                      onChange={(e) => {
                        const { rejected } = applyModelEdits(doc, { bitmap: e.target.value }, limits);
                        if (rejected.length > 0) {
                          setError(
                            `モデル画像を適用できませんでした（ファイル名は最大 ${limits.bitmapMaxBytes} バイト）`,
                          );
                        } else setError('');
                        refreshDocState();
                      }}
                      className="mt-2 rounded border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm text-zinc-100"
                    >
                      <option value="">（なし）</option>
                      {header.bitmap !== '' && !imageFiles.includes(header.bitmap) && (
                        <option value={header.bitmap}>
                          {header.bitmap}（現在の値・IMAGES に存在しません）
                        </option>
                      )}
                      {imageFiles.map((f) => (
                        <option key={f} value={f}>
                          {f}
                          {utf8Length(f) > limits.bitmapMaxBytes
                            ? `（${limits.bitmapMaxBytes} バイト上限超過・実機で切り捨てられます）`
                            : ''}
                        </option>
                      ))}
                    </select>
                    {imageFiles.length === 0 && (
                      <p className="mt-1 text-xs text-zinc-500">
                        /IMAGES にファイルがありません（Logo Studio で作成できます）。
                      </p>
                    )}
                  </div>
                )}
                {header.hasBitmapKey && !limits.supportsBitmap && (
                  <p className="text-xs text-zinc-500">
                    ※ この機種クラス（128×64）ではモデル画像は使われないため、header.bitmap は編集しません。
                  </p>
                )}

                {/* ラベル */}
                {header.hasLabelsKey && limits.supportsLabels && (
                  <div className="rounded border border-zinc-800 bg-zinc-900/50 p-3">
                    <div className="flex flex-wrap items-baseline gap-x-3">
                      <span className="text-sm font-semibold text-zinc-100">ラベル</span>
                      <span className="font-mono text-xs text-zinc-500">header.labels</span>
                      <span className="text-xs text-zinc-500">
                        カンマ区切り。合計 100 バイトまで。文字 \ &quot; : &apos; - は使えません
                      </span>
                    </div>
                    <TextCommitField
                      key={`labels:${session.path}:${session.generation}`}
                      initial={header.labels.join(', ')}
                      onCommit={(v) => {
                        const labels = parseLabelsCsv(v);
                        const bad = labels.map(validateLabel).find((r) => r !== null);
                        if (bad) {
                          setError(`ラベルを適用できませんでした: ${bad}`);
                          refreshDocState();
                          return;
                        }
                        const { rejected } = applyModelEdits(doc, { labels }, limits);
                        if (rejected.length > 0) {
                          setError('ラベルを適用できませんでした（合計 100 バイトまで）');
                        } else setError('');
                        refreshDocState();
                      }}
                    />
                  </div>
                )}
              </div>
            )}

            {/* タイマー */}
            {timers.length > 0 && (
              <div className="mt-4 space-y-3">
                <h4 className="text-sm font-semibold text-zinc-200">タイマー</h4>
                {timers.map((t) => (
                  <div key={t.index} className="rounded border border-zinc-800 bg-zinc-900/50 p-3">
                    <div className="flex flex-wrap items-baseline gap-x-3">
                      <span className="text-sm font-semibold text-zinc-100">
                        タイマー {t.index + 1}
                        {t.name ? `（${t.name}）` : ''}
                      </span>
                      <span className="font-mono text-xs text-zinc-500">timers.{t.index}</span>
                      <span className="text-xs text-zinc-500">
                        切替: {t.swtch ?? '—'} / 現在値: {t.value !== undefined ? formatTimerStart(t.value) : '—'}
                        （swtch・現在値・名前は読み取り専用）
                      </span>
                    </div>
                    <div className="mt-2 flex flex-wrap items-end gap-4">
                      <label className="block">
                        <span className="text-xs text-zinc-400">モード (mode)</span>
                        <select
                          value={t.mode ?? ''}
                          disabled={t.mode === undefined}
                          onChange={(e) => {
                            applyModelEdits(doc, { timers: { [t.index]: { mode: e.target.value } } }, limits);
                            refreshDocState();
                          }}
                          className="mt-0.5 block rounded border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm text-zinc-100"
                        >
                          {t.mode !== undefined && !TIMER_MODES.some((m) => m.value === t.mode) && (
                            <option value={t.mode}>現在値: {t.mode}（定義外・そのまま保持）</option>
                          )}
                          {TIMER_MODES.map((m) => (
                            <option key={m.value} value={m.value}>
                              {m.label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="block">
                        <span className="text-xs text-zinc-400">開始値 (start)</span>
                        <TextCommitField
                          key={`tstart:${session.path}:${session.generation}:${t.index}`}
                          initial={t.start !== undefined ? formatTimerStart(t.start) : ''}
                          disabled={t.start === undefined}
                          placeholder="分:秒（例 5:00）"
                          onCommit={(v) => {
                            const sec = parseTimerStart(v);
                            if (sec === null) {
                              setError(`タイマー ${t.index + 1} の開始値を解釈できませんでした（例: 5:00 / 1:00:00 / 300）`);
                              refreshDocState();
                              return;
                            }
                            const { rejected } = applyModelEdits(
                              doc,
                              { timers: { [t.index]: { start: sec } } },
                              limits,
                            );
                            if (rejected.length > 0) {
                              setError(`タイマー ${t.index + 1} の開始値を適用できませんでした（0〜99:59:59）`);
                            } else setError('');
                            refreshDocState();
                          }}
                        />
                        {t.start !== undefined && (
                          <span className="mt-0.5 block text-xs text-zinc-500">
                            現在: {formatTimerStart(t.start)}（{t.start} 秒）
                          </span>
                        )}
                      </label>
                      <label className="block">
                        <span className="text-xs text-zinc-400">永続化 (persistent)</span>
                        <select
                          value={t.persistent !== undefined ? String(t.persistent) : ''}
                          disabled={t.persistent === undefined}
                          onChange={(e) => {
                            applyModelEdits(
                              doc,
                              { timers: { [t.index]: { persistent: Number(e.target.value) } } },
                              limits,
                            );
                            refreshDocState();
                          }}
                          className="mt-0.5 block rounded border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm text-zinc-100"
                        >
                          {t.persistent !== undefined &&
                            !TIMER_PERSISTENT.some((p) => p.value === t.persistent) && (
                              <option value={String(t.persistent)}>
                                現在値: {t.persistent}（定義外・そのまま保持）
                              </option>
                            )}
                          {TIMER_PERSISTENT.map((p) => (
                            <option key={p.value} value={String(p.value)}>
                              {p.label}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {timers.length === 0 && (
              <p className="mt-3 text-sm text-zinc-500">
                このモデルには timers が記録されていません（全て既定値のため省略されています）。
                タイマーの編集項目はありません。
              </p>
            )}

            {/* 変更と保存 */}
            {changes.length > 0 && (
              <div className="mt-4 rounded border border-zinc-800 bg-zinc-900/50 p-3">
                <p className="text-sm font-semibold text-zinc-200">未保存の変更: {changes.length} 件</p>
                <ul className="mt-1 space-y-0.5 text-sm text-zinc-300">
                  {changes.map((c) => (
                    <li key={c.path}>
                      {c.label}（{c.path}）: {c.oldText} → {c.newText}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                onClick={prepareSave}
                disabled={changes.length === 0 || busy}
                className="rounded bg-zinc-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-zinc-600 disabled:cursor-not-allowed disabled:opacity-40"
              >
                変更を確認して保存
              </button>
              <button
                onClick={() => void restoreOriginal()}
                disabled={busy}
                className="rounded bg-zinc-800 px-3 py-1.5 text-sm text-zinc-200 hover:bg-zinc-700 disabled:opacity-40"
              >
                読み込み時点の内容に復元
              </button>
            </div>
            {pendingSave && (
              <div className="mt-3 rounded border border-amber-800 bg-amber-950/40 p-3">
                <p className="text-sm font-semibold text-amber-200">保存前の最終確認</p>
                <ul className="mt-1 space-y-0.5 text-sm text-zinc-200">
                  {changes.map((c) => (
                    <li key={c.path}>
                      {c.label}（{c.path}）: {c.oldText} → {c.newText}
                    </li>
                  ))}
                </ul>
                <p className="mt-2 text-sm text-zinc-300">
                  保存後のファイル: {session.path}（{pendingSave.saved.bytes.length} バイト、
                  再パース検証済み）
                  {pendingSave.indexBytes && ' + labels.yml の索引エントリも同期します'}
                </p>
                <div className="mt-2 flex gap-2">
                  <button
                    onClick={() => void confirmSave()}
                    disabled={busy}
                    className="rounded bg-amber-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-amber-600 disabled:opacity-40"
                  >
                    この内容で保存する
                  </button>
                  <button
                    onClick={() => setPendingSave(null)}
                    disabled={busy}
                    className="rounded bg-zinc-800 px-3 py-1.5 text-sm text-zinc-200 hover:bg-zinc-700 disabled:opacity-40"
                  >
                    キャンセル
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* 読み取り専用ツリー */}
          <div>
            <h3 className="text-sm font-semibold text-zinc-200">全設定（読み取り専用ツリー）</h3>
            <p className="mt-1 text-sm text-zinc-400">
              ミキサー、インプット、アウトプット、カーブ、ロジカルスイッチ、特殊機能、
              RF モジュール（moduleData）、テレメトリ等はすべて読み取り専用です。
            </p>
            <div className="mt-2 rounded border border-zinc-800 bg-zinc-900/50 p-3 font-mono text-xs leading-5">
              {toTree(doc).children.map((node) => (
                <TreeNode key={node.name} node={node} depth={0} />
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function basenameOf(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx >= 0 ? path.slice(idx + 1) : path;
}

/** blur / Enter で確定するテキスト入力（編集中はローカル状態に保持）。 */
function TextCommitField({
  initial,
  onCommit,
  disabled,
  placeholder,
}: {
  initial: string;
  onCommit: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
}) {
  const [text, setText] = useState(initial);
  return (
    <input
      value={text}
      disabled={disabled}
      placeholder={placeholder}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        if (text !== initial) onCommit(text);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
      }}
      className="mt-2 w-72 max-w-full rounded border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm text-zinc-100 disabled:opacity-40"
    />
  );
}

function TreeNode({ node, depth }: { node: YamlTreeNode; depth: number }) {
  if (node.children.length === 0) {
    return (
      <div style={{ paddingLeft: depth * 16 }}>
        <span className="text-zinc-400">{node.name}</span>
        <span className="text-zinc-600">: </span>
        <span className="text-zinc-100">{node.scalarText}</span>
      </div>
    );
  }
  return (
    <details open={depth < 1}>
      <summary
        className="cursor-pointer text-zinc-300 hover:text-zinc-100"
        style={{ paddingLeft: depth * 16 }}
      >
        {node.name}
        <span className="text-zinc-600"> （{node.children.length} 項目）</span>
      </summary>
      {node.children.map((child) => (
        <TreeNode key={child.name} node={child} depth={depth + 1} />
      ))}
    </details>
  );
}
