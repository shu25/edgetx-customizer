import { useEffect, useMemo, useState } from 'react';
import type { Document } from 'yaml';
import {
  findFile,
  sha256Hex,
  type SdInventory,
} from '../../core/file-system/inventory';
import type { RadioYamlStatus, RadioYamlVerification } from '../../core/yaml/radioYaml';
import {
  READONLY_NOTES,
  STICK_MODE_LAYOUTS,
  applyFieldEdits,
  buildSavedRadioConfig,
  clampFieldValue,
  computeFieldChanges,
  formatFieldValue,
  loadRadioConfig,
  presentFieldDefs,
  snapshotFieldValues,
  toTree,
  type RadioFieldDef,
  type SavedRadioConfig,
  type YamlTreeNode,
} from '../../core/radio/radioConfig';

const RADIO_YML_PATH = 'RADIO/radio.yml';

interface Props {
  inventory: SdInventory | null;
  onUpsertFile: (path: string, bytes: Uint8Array) => Promise<void>;
}

interface Session {
  /** セッション開始時点のファイル SHA-256 */
  sourceSha: string;
  /** セッション開始時点のバイト列（復元用。このセッション中は不変） */
  restoreBytes: Uint8Array;
  doc: Document | null;
  verification: RadioYamlVerification;
  statusAtLoad: RadioYamlStatus;
  /** 差分計算の基準値（保存成功時に保存後へ付け替える） */
  baselineValues: Record<string, unknown>;
  /** 直近の保存結果の SHA-256（インベントリ側の変化を自分の保存と判定するため） */
  lastSavedSha: string | null;
  generation: number;
}

const STATUS_BADGE: Record<RadioYamlStatus, { label: string; className: string }> = {
  ok: { label: 'チェックサム: 正当', className: 'bg-emerald-900 text-emerald-200' },
  'ok-legacy': { label: 'チェックサム: レガシー受理', className: 'bg-amber-900 text-amber-200' },
  failed: { label: 'チェックサム: 不一致', className: 'bg-red-900 text-red-200' },
  error: { label: '読み込みエラー', className: 'bg-red-900 text-red-200' },
};

export default function RadioConfig({ inventory, onUpsertFile }: Props) {
  const entry = useMemo(
    () => (inventory ? findFile(inventory, RADIO_YML_PATH) : undefined),
    [inventory],
  );
  const [session, setSession] = useState<Session | null>(null);
  const [generation, setGeneration] = useState(0);
  const [, setTick] = useState(0);
  const [pendingSave, setPendingSave] = useState<SavedRadioConfig | null>(null);
  const [saveError, setSaveError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const entrySha = entry?.sha256;
  useEffect(() => {
    if (!entry || !entrySha) {
      setSession(null);
      return;
    }
    setSession((prev) => {
      if (
        prev &&
        prev.generation === generation &&
        (entrySha === prev.sourceSha || entrySha === prev.lastSavedSha)
      ) {
        return prev; // 自分の保存による変化、または同一ファイル → セッション維持
      }
      const loaded = loadRadioConfig(entry.bytes);
      return {
        sourceSha: entrySha,
        restoreBytes: entry.bytes,
        doc: loaded.doc,
        verification: loaded.verification,
        statusAtLoad: loaded.status,
        baselineValues: loaded.originalValues,
        lastSavedSha: null,
        generation,
      };
    });
    setPendingSave(null);
    setNotice('');
    setSaveError('');
    // entry は sha で代表させる（バイト列は sha と 1:1 対応）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entrySha, generation]);

  if (!inventory) {
    return (
      <section>
        <h2 className="text-base font-semibold">Radio Config</h2>
        <p className="mt-4 text-sm text-zinc-400">
          SD カードが読み込まれていません。SD Manager から ZIP / フォルダを取り込んでください。
        </p>
      </section>
    );
  }
  if (!entry) {
    return (
      <section>
        <h2 className="text-base font-semibold">Radio Config</h2>
        <p className="mt-4 text-sm text-zinc-400">
          RADIO/radio.yml が見つかりません。この SD には本体設定ファイルが含まれていません。
          YAML 非対応のレガシー機種では radio.yml 自体が存在しません。
        </p>
      </section>
    );
  }
  if (!session) {
    return (
      <section>
        <h2 className="text-base font-semibold">Radio Config</h2>
        <p className="mt-4 text-sm text-zinc-400">読み込み中…</p>
      </section>
    );
  }

  const { doc, verification, statusAtLoad } = session;
  const restoreBytes = session.restoreBytes;
  const badge = STATUS_BADGE[statusAtLoad];
  const changes = doc ? computeFieldChanges(session.baselineValues, doc) : [];
  const fieldDefs = doc ? presentFieldDefs(doc) : [];

  function editField(def: RadioFieldDef, value: unknown) {
    if (!doc) return;
    const v = def.kind === 'range' ? clampFieldValue(def, value) : value;
    if (v === null) return;
    applyFieldEdits(doc, { [def.key]: v });
    setPendingSave(null);
    setTick((t) => t + 1);
  }

  function prepareSave() {
    if (!doc) return;
    setSaveError('');
    try {
      setPendingSave(buildSavedRadioConfig(doc));
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : String(e));
    }
  }

  async function confirmSave() {
    if (!pendingSave) return;
    setBusy(true);
    setSaveError('');
    try {
      await onUpsertFile(RADIO_YML_PATH, pendingSave.bytes);
      const sha = await sha256Hex(pendingSave.bytes);
      setSession((prev) =>
        prev && prev.doc
          ? {
              ...prev,
              lastSavedSha: sha,
              baselineValues: snapshotFieldValues(prev.doc),
              verification: pendingSave.verification,
            }
          : prev,
      );
      setNotice(
        `保存しました（チェックサム再計算済み: ${pendingSave.checksum}）。ZIP 出力に反映されます。`,
      );
      setPendingSave(null);
    } catch (e) {
      setSaveError(`保存に失敗しました: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  async function restoreOriginal() {
    setBusy(true);
    setSaveError('');
    try {
      await onUpsertFile(RADIO_YML_PATH, restoreBytes);
      // セッションを作り直して編集内容を破棄する
      setGeneration((g) => g + 1);
      setSession(null);
      setPendingSave(null);
      setNotice('読み込み時点の内容に復元しました。');
    } catch (e) {
      setSaveError(`復元に失敗しました: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-6">
      <div>
        <h2 className="text-base font-semibold">Radio Config</h2>
        <p className="mt-1 text-sm text-zinc-400">
          本体設定ファイル <code className="text-zinc-200">RADIO/radio.yml</code>（{entry.size}{' '}
          バイト）の診断と、ファームウェアソースで名前・範囲を確認できた項目だけの安全な編集。
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
          <span className={`rounded px-2 py-0.5 ${badge.className}`}>{badge.label}</span>
          {statusAtLoad !== 'error' && (
            <span className="text-zinc-400">
              宣言値: {verification.fileChecksum} / 計算値: {verification.calculatedChecksum}
            </span>
          )}
        </div>
        {statusAtLoad === 'failed' && (
          <p className="mt-2 text-sm text-amber-400">
            ⚠ チェックサムが一致しません。このファイルは実機で読み込みを拒否される可能性があります。
            下の編集は可能で、<strong>保存すると正しいチェックサムが再計算され、ファイルは修復されます</strong>。
          </p>
        )}
        {statusAtLoad === 'ok-legacy' && (
          <p className="mt-2 text-sm text-amber-400">
            ⚠ チェックサム行の無い（または 0 の）旧形式ファイルとして受理されています。
            保存すると正規のチェックサム行が付与されます。
          </p>
        )}
        {statusAtLoad === 'error' && (
          <p role="alert" className="mt-2 text-sm text-red-400">
            ⚠ チェックサムヘッダが異常なため、本体を安全に切り出せません（
            {verification.error ?? '不明なエラー'}）。編集は無効化されています。
          </p>
        )}
        {notice && <p className="mt-2 text-sm text-emerald-400">{notice}</p>}
        {saveError && <p role="alert" className="mt-2 text-sm text-red-400">{saveError}</p>}
      </div>

      {doc && (
        <>
          {/* 編集セクション */}
          <div>
            <h3 className="text-sm font-semibold text-zinc-200">
              編集できる項目（ファイル内に存在するものだけを表示）
            </h3>
            {fieldDefs.length === 0 && (
              <p className="mt-2 text-sm text-zinc-500">
                編集対象として確認済みの項目はこのファイルに存在しません。
              </p>
            )}
            <div className="mt-3 space-y-4">
              {fieldDefs.map((def) => (
                <FieldControl
                  key={def.key}
                  def={def}
                  value={doc.get(def.key)}
                  onChange={(v) => editField(def, v)}
                />
              ))}
            </div>
            {changes.length > 0 && (
              <div className="mt-4 rounded border border-zinc-800 bg-zinc-900/50 p-3">
                <p className="text-sm font-semibold text-zinc-200">
                  未保存の変更: {changes.length} 件
                </p>
                <ul className="mt-1 space-y-0.5 text-sm text-zinc-300">
                  {changes.map((c) => (
                    <li key={c.key}>
                      {c.label}（{c.key}）: {c.oldText} → {c.newText}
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

            {/* 保存確認 */}
            {pendingSave && (
              <div className="mt-3 rounded border border-amber-800 bg-amber-950/40 p-3">
                <p className="text-sm font-semibold text-amber-200">保存前の最終確認</p>
                <ul className="mt-1 space-y-0.5 text-sm text-zinc-200">
                  {changes.map((c) => (
                    <li key={c.key}>
                      {c.label}（{c.key}）: {c.oldText} → {c.newText}
                    </li>
                  ))}
                </ul>
                <p className="mt-2 text-sm text-zinc-300">
                  保存後のファイル: {pendingSave.bytes.length} バイト / チェックサム:{' '}
                  {pendingSave.checksum}（生成バイト列はファームウェア読み込み規則で再検証済み）
                </p>
                {statusAtLoad === 'failed' && (
                  <p className="mt-1 text-sm text-amber-300">
                    ※ 現在のファイルはチェックサム不一致です。この保存により正しいチェックサムへ修復されます。
                  </p>
                )}
                {statusAtLoad === 'ok-legacy' && (
                  <p className="mt-1 text-sm text-amber-300">
                    ※ 旧形式ファイルのため、保存時に正規のチェックサム行が追加されます。
                  </p>
                )}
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
            <h3 className="text-sm font-semibold text-zinc-200">
              全設定（読み取り専用ツリー）
            </h3>
            <p className="mt-1 text-sm text-zinc-400">
              上の編集対象以外のキーはすべて読み取り専用です。スキーマは機種ごとに異なるため、
              ここではファイルの内容をそのまま表示します。
            </p>
            {READONLY_NOTES.filter((n) => n.keys.some((k) => doc.has(k))).map((n) => (
              <p key={n.keys.join(',')} className="mt-1 text-xs text-zinc-500">
                ※ {n.reason}
              </p>
            ))}
            <div className="mt-2 rounded border border-zinc-800 bg-zinc-900/50 p-3 font-mono text-xs leading-5">
              {toTree(doc).children.map((node) => (
                <TreeNode key={node.name} node={node} depth={0} />
              ))}
            </div>
          </div>
        </>
      )}
    </section>
  );
}

function FieldControl({
  def,
  value,
  onChange,
}: {
  def: RadioFieldDef;
  value: unknown;
  onChange: (v: unknown) => void;
}) {
  return (
    <div className="rounded border border-zinc-800 bg-zinc-900/50 p-3">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <span className="text-sm font-semibold text-zinc-100">{def.label}</span>
        <span className="font-mono text-xs text-zinc-500">{def.key}</span>
        <span className="text-xs text-zinc-400">現在: {formatFieldValue(def, value)}</span>
      </div>
      <div className="mt-2">
        {def.kind === 'range' ? (
          <RangeControl def={def} value={value} onChange={onChange} />
        ) : (
          <select
            value={String(value)}
            onChange={(e) =>
              onChange(def.kind === 'enum-int' ? Number(e.target.value) : e.target.value)
            }
            className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm text-zinc-100"
          >
            {def.options.every((o) => String(o.value) !== String(value)) && (
              <option value={String(value)}>
                現在値: {String(value)}（定義外・そのまま保持）
              </option>
            )}
            {def.options.map((o) => (
              <option key={String(o.value)} value={String(o.value)}>
                {o.label}
              </option>
            ))}
          </select>
        )}
      </div>
      {def.key === 'stickMode' && typeof value === 'number' && STICK_MODE_LAYOUTS[value] && (
        <div className="mt-2 grid max-w-md grid-cols-2 gap-2 text-xs text-zinc-300">
          <div className="rounded bg-zinc-800/70 p-2">
            <p className="font-semibold text-zinc-400">左スティック</p>
            <p>{STICK_MODE_LAYOUTS[value].left}</p>
          </div>
          <div className="rounded bg-zinc-800/70 p-2">
            <p className="font-semibold text-zinc-400">右スティック</p>
            <p>{STICK_MODE_LAYOUTS[value].right}</p>
          </div>
        </div>
      )}
      {def.note && <p className="mt-1.5 text-xs text-zinc-500">{def.note}</p>}
    </div>
  );
}

function RangeControl({
  def,
  value,
  onChange,
}: {
  def: Extract<RadioFieldDef, { kind: 'range' }>;
  value: unknown;
  onChange: (v: unknown) => void;
}) {
  const numValue = typeof value === 'number' ? value : null;
  const [text, setText] = useState(numValue === null ? '' : String(numValue));
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) setText(numValue === null ? '' : String(numValue));
  }, [numValue, focused]);

  const outOfRange = numValue !== null && (numValue < def.min || numValue > def.max);
  const sliderValue =
    numValue === null ? def.min : Math.min(def.max, Math.max(def.min, numValue));

  return (
    <div>
      <div className="flex items-center gap-3">
        <input
          type="range"
          min={def.min}
          max={def.max}
          step={def.step}
          value={sliderValue}
          onChange={(e) => onChange(Number(e.target.value))}
          className="w-56 accent-zinc-300"
        />
        <input
          value={text}
          inputMode="numeric"
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onChange={(e) => {
            setText(e.target.value);
            const v = Number(e.target.value);
            if (e.target.value.trim() !== '' && Number.isFinite(v)) onChange(v);
          }}
          className="w-20 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-sm text-zinc-100"
        />
        <span className="text-xs text-zinc-500">
          範囲: {def.min} 〜 {def.max}
          {def.unit ? `（${def.unit}）` : ''}
        </span>
      </div>
      {outOfRange && (
        <p className="mt-1 text-xs text-amber-400">
          ⚠ 現在の値 {numValue} はこの編集範囲の外にあります（機種差によるもの）。
          変更すると範囲内に丸められます。変更しなければ元の値のまま保持されます。
        </p>
      )}
    </div>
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
