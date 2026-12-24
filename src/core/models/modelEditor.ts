// Model Editor コア: /MODELS/model*.yml の一覧・安全な部分編集・保存と、
// カラー機の索引ファイル /MODELS/labels.yml の整合チェック・同期。
//
// 設計方針（Radio Config と同じ。仕様 §7 / ROADMAP Phase 5）:
//  - モデル YAML にチェックサムは無い（ファームウェア確認済み）。
//  - 編集対象は「ファイル内に実在するキー」だけ。存在しないキーは作らない。
//  - 編集可能フィールドは EdgeTX ファームウェアソースで名前・意味・制約を
//    実確認したものだけに限定する（下記の出典コメント参照）。それ以外
//    （ミキサー、インプット、アウトプット/リミット、カーブ、ロジカル
//    スイッチ、特殊機能、RF モジュール moduleData、テレメトリ等）は
//    読み取り専用ツリーで表示する。特に moduleData はバインドを壊し得る
//    ため絶対に編集しない。
//  - 保存は Document API 編集 → 再パースして意味内容が一致することの
//    検証、の順を踏み、検証を通ったバイト列だけを返す。
//
// ファームウェアソースでの実確認事項
// （出典は ~/workspace/edgetx-research/edgetx/radio/src/ 配下）:
//  - モデルヘッダ struct_ModelHeader:
//      カラー機（yaml_datastructs_x10.cpp 他）:
//        name = YAML_STRING(15), modelId, bitmap = YAML_STRING(14),
//        labels = YAML_STRING(100)
//      212x64 機（yaml_datastructs_x9d.cpp）:
//        name = YAML_STRING(12), bitmap = YAML_STRING(10)、labels 無し
//      128x64 機（yaml_datastructs_128x64.cpp 他）:
//        name = YAML_STRING(10) のみ（bitmap / labels 無し = モデル画像なし）
//    → 文字列長の上限はバイト数で判定する（C の char 配列長そのもの）。
//  - タイマー struct_TimerData（x10 / 128x64 共通の構成）:
//      start = YAML_UNSIGNED(22) 秒、swtch = 切替スイッチ源（文字列）、
//      value = 現在値（実行時に変わるので編集対象外）、
//      mode = YAML_ENUM(enum_TimerModes) でファイルには文字列で格納:
//        OFF / ON / START / THR / THR_REL / THR_START
//        （dataconstants.h の TMRMODE_OFF=0, ON=1, START=2, THR=3,
//          THR_REL=4, THR_START=5 に対応）
//      countdownBeep / minuteBeep / countdownStart / showElapsed /
//      extraHaptic / name は本フェーズでは読み取り専用。
//      persistent = YAML_UNSIGNED(2)。0 以外は電源再投入後も値を保持し、
//      2 は手動リセットのみ（myeeprom.h の IS_MANUAL_RESET_TIMER）。
//    timers は YAML_ARRAY(., 3) で最大 3 個、ファイル上は数値キーの
//    マップとして現れる（実 SD テンプレート F3K.yml の実表記で確認）。
//  - 索引ファイル: 現行ファームウェアの索引は /MODELS/models.yml では
//    なく /MODELS/labels.yml（sdcard.h の LABELS_FILENAME）。
//    書き込み形式は storage/modelslist.cpp の ModelsList::save():
//      Labels: { "<ラベル>": { selected: true? } }
//      Sort: <数値>
//      Models: { "<ファイル名>": { hash, name, modelId<N>/moduleType<N>/
//                moduleRfProtocol<N>（任意）, labels(CSV), bitmap?, lastopen } }
//    読み込みは storage/yaml/yaml_labelslist.cpp。Models のエントリは
//    実在するファイル名と一致するものだけ使われ、hash が実ファイルと
//    一致しないエントリは実機がモデルファイルを再スキャンして直す
//    （自己修復）。古い models.yml（カテゴリ形式、yaml_modelslist.cpp の
//    パーサのみ残存）は現行の読み込み経路では参照されない。
//  - モデルファイルの発見: 実機は /MODELS 内の「model<数字>.yml」だけを
//    走査対象にする（modelslist.cpp loadYaml）。STORAGE_MODELSLIST で
//    ない機種はスロット index から model%02d.yml を直接参照する
//    （sdcard_yaml.cpp getModelNumberStr）。
//  - 新規ファイル名: createModel()（sdcard_common.cpp）は
//    findNextFileIndex（sdcard.cpp）で model<N>.yml の N を 1 から
//    順に試し、最初に空いている番号を使う（隙間を埋める・ゼロ埋め無し）。

import { Document, YAMLMap, isMap, parseDocument } from 'yaml';
import type { DisplayClassId } from '../../data/device-profiles/targets';
import { findFile, type SdInventory } from '../file-system/inventory';
import { verifyRadioYaml } from '../yaml/radioYaml';
import { MODEL_TEMPLATE_TEXT } from './modelTemplate';

export const MODELS_DIR = 'MODELS';
export const LABELS_YML_PATH = 'MODELS/labels.yml';
export const LEGACY_MODELS_YML_PATH = 'MODELS/models.yml';
const RADIO_YML_PATH = 'RADIO/radio.yml';

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();
export const decodeText = (b: Uint8Array): string => textDecoder.decode(b);
export const encodeText = (s: string): Uint8Array => textEncoder.encode(s);

/** UTF-8 バイト長（ファームウェアの char 配列長はバイト数で効くため）。 */
export function utf8Length(s: string): number {
  return textEncoder.encode(s).length;
}

// ---------- ファイル名・スロット番号 ----------

/** 実機の走査対象になるモデルファイル名（model<数字>.yml）。 */
export const MODEL_FILE_RE = /^model(\d+)\.yml$/i;

/** ファイル名が model<数字>.yml なら数字部分を、そうでなければ null。 */
export function modelSlotNumber(filename: string): number | null {
  const m = MODEL_FILE_RE.exec(filename);
  return m ? Number(m[1]) : null;
}

function basename(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx >= 0 ? path.slice(idx + 1) : path;
}

/** /MODELS 直下のモデルデータファイルか（索引ファイル labels.yml / models.yml は除く）。 */
export function isModelDataPath(path: string): boolean {
  if (!path.startsWith(`${MODELS_DIR}/`)) return false;
  const name = basename(path);
  if (path !== `${MODELS_DIR}/${name}`) return false; // サブフォルダ内は対象外
  if (!/\.yml$/i.test(name)) return false;
  const lower = name.toLowerCase();
  return lower !== 'labels.yml' && lower !== 'models.yml';
}

export interface NextModelSlot {
  filename: string;
  number: number;
  padded: boolean;
}

/**
 * 次に使うモデルファイル名を決める。
 * - style 'list'（カラー機 = STORAGE_MODELSLIST）: ファームウェア
 *   findNextFileIndex と同じく 1 から順に最初の空き番号（隙間埋め）。
 *   ゼロ埋めは既存ファイルの表記に合わせる（model00.yml 系があれば埋める）。
 * - style 'slots'（モノクロ機 = スロット参照）: 0 から最初の空きスロット、
 *   ファイル名は model%02d.yml（getModelNumberStr の形式）。上限 99。
 * 空きが無ければ null。
 */
export function nextModelFilename(
  existingFilenames: string[],
  style: 'list' | 'slots',
): NextModelSlot | null {
  const used = new Set<number>();
  let paddedStyle = style === 'slots';
  for (const name of existingFilenames) {
    const m = MODEL_FILE_RE.exec(name);
    if (!m) continue;
    used.add(Number(m[1]));
    if (m[1].length >= 2 && m[1].startsWith('0')) paddedStyle = true;
  }
  const start = style === 'slots' ? 0 : 1;
  for (let n = start; ; n++) {
    if (style === 'slots' && n > 99) return null;
    if (n > 999) return null; // LEN_MODEL_FILENAME に収まる現実的な上限
    if (!used.has(n)) {
      const digits = paddedStyle ? String(n).padStart(2, '0') : String(n);
      return { filename: `model${digits}.yml`, number: n, padded: paddedStyle };
    }
  }
}

// ---------- 画面クラス別の上限・対応可否 ----------

export interface ModelLimits {
  /** header.name の最大バイト数 */
  nameMaxBytes: number;
  /** header.bitmap の最大バイト数 */
  bitmapMaxBytes: number;
  /** モデル画像（header.bitmap）が存在し得るか */
  supportsBitmap: boolean;
  /** header.labels が存在し得るか（カラー機のみ） */
  supportsLabels: boolean;
  /** 新規ファイル名の方式 */
  slotStyle: 'list' | 'slots';
}

export function limitsForDisplayClass(dc: DisplayClassId | undefined): ModelLimits {
  switch (dc) {
    case 'bw128x64':
      // yaml_datastructs_128x64.cpp: name(10) のみ
      return { nameMaxBytes: 10, bitmapMaxBytes: 0, supportsBitmap: false, supportsLabels: false, slotStyle: 'slots' };
    case 'bw212x64':
      // yaml_datastructs_x9d.cpp: name(12), bitmap(10)、labels 無し
      return { nameMaxBytes: 12, bitmapMaxBytes: 10, supportsBitmap: true, supportsLabels: false, slotStyle: 'slots' };
    case undefined:
      // クラス不明時は最も広い（カラー機）前提。ただし編集は実在キーのみ。
      return { nameMaxBytes: 15, bitmapMaxBytes: 14, supportsBitmap: true, supportsLabels: true, slotStyle: 'list' };
    default:
      // カラー機（x10 系 datastructs）: name(15), bitmap(14), labels(100)
      return { nameMaxBytes: 15, bitmapMaxBytes: 14, supportsBitmap: true, supportsLabels: true, slotStyle: 'list' };
  }
}

// ---------- モデルヘッダ ----------

export interface ModelHeaderInfo {
  name: string;
  /** header に bitmap キーが実在するか */
  hasBitmapKey: boolean;
  bitmap: string;
  /** header に labels キーが実在するか */
  hasLabelsKey: boolean;
  /** ラベル一覧（CSV を分解したもの） */
  labels: string[];
}

/** ラベル文字列の区切りはカンマ（modelslist.cpp の toCSV / joinLabels(,)）。 */
export function parseLabelsCsv(csv: string): string[] {
  return csv
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '');
}

export function formatLabelsCsv(labels: string[]): string {
  return labels.join(',');
}

/**
 * ラベルに使えない文字（modelslist.h の labelExcludedChars = "\\\":'-"）。
 * カンマは CSV 区切りなので当然使えない。
 */
export const LABEL_FORBIDDEN_CHARS = ['\\', '"', ':', "'", '-', ','];

export function validateLabel(label: string): string | null {
  if (label === '') return '空のラベルは使えません';
  const bad = LABEL_FORBIDDEN_CHARS.find((c) => label.includes(c));
  if (bad) return `ラベルに文字 "${bad}" は使えません（ファームウェアの除外文字）`;
  return null;
}

/** Document から header 情報を読む。header が無い/壊れている場合は null。 */
export function parseModelHeader(doc: Document): ModelHeaderInfo | null {
  const headerNode = doc.get('header', true);
  if (!isMap(headerNode)) return null;
  const name = doc.getIn(['header', 'name']);
  const bitmap = doc.getIn(['header', 'bitmap']);
  const labels = doc.getIn(['header', 'labels']);
  return {
    name: typeof name === 'string' ? name : name == null ? '' : String(name),
    hasBitmapKey: headerNode.has('bitmap'),
    bitmap: typeof bitmap === 'string' ? bitmap : '',
    hasLabelsKey: headerNode.has('labels'),
    labels: typeof labels === 'string' ? parseLabelsCsv(labels) : [],
  };
}

// ---------- 読み込み ----------

export interface LoadedModel {
  doc: Document | null;
  /** パース失敗時の理由（doc が null のとき） */
  error?: string;
  header: ModelHeaderInfo | null;
}

export function loadModel(bytes: Uint8Array): LoadedModel {
  const doc = parseDocument(decodeText(bytes));
  if (doc.errors.length > 0) {
    return { doc: null, error: doc.errors[0].message, header: null };
  }
  return { doc, header: parseModelHeader(doc) };
}

// ---------- タイマー ----------

/** enum_TimerModes の文字列値（ファイル表記そのまま）と説明。 */
export const TIMER_MODES: { value: string; label: string }[] = [
  { value: 'OFF', label: 'OFF（無効）' },
  { value: 'ON', label: 'ON（常時カウント）' },
  { value: 'START', label: 'START（スイッチで開始）' },
  { value: 'THR', label: 'THR（スロットル連動）' },
  { value: 'THR_REL', label: 'THR%（スロットル比例）' },
  { value: 'THR_START', label: 'THR START（スロットルで開始）' },
];

/** persistent の値と説明（2 = 手動リセットのみ、は myeeprom.h で確認）。 */
export const TIMER_PERSISTENT: { value: number; label: string }[] = [
  { value: 0, label: '0（保持しない）' },
  { value: 1, label: '1（保持する）' },
  { value: 2, label: '2（保持・手動リセットのみ）' },
];

/**
 * 編集 UI の都合で設ける start の上限（99:59:59）。
 * 保存形式自体は 22 ビット秒（最大 4194303 秒）まで表現できる。
 */
export const TIMER_START_MAX = 359999;

export interface TimerInfo {
  /** timers マップ内のキー（数値インデックス） */
  index: number;
  name?: string;
  mode?: string;
  start?: number;
  persistent?: number;
  /** 切替スイッチ源（読み取り専用表示用） */
  swtch?: string;
  /** 現在値（読み取り専用表示用） */
  value?: number;
}

/** timers に実在するタイマーをインデックス順で返す。 */
export function listTimers(doc: Document): TimerInfo[] {
  const timersNode = doc.get('timers', true);
  if (!isMap(timersNode)) return [];
  const out: TimerInfo[] = [];
  for (const item of timersNode.items) {
    const key = (item.key as { value?: unknown })?.value ?? item.key;
    const index = typeof key === 'number' ? key : Number(key);
    if (!Number.isFinite(index)) continue;
    const get = (field: string): unknown => doc.getIn(['timers', key as string | number, field]);
    const name = get('name');
    const mode = get('mode');
    const start = get('start');
    const persistent = get('persistent');
    const swtch = get('swtch');
    const value = get('value');
    out.push({
      index,
      name: typeof name === 'string' ? name : undefined,
      mode: typeof mode === 'string' ? mode : undefined,
      start: typeof start === 'number' ? start : undefined,
      persistent: typeof persistent === 'number' ? persistent : undefined,
      swtch: swtch == null ? undefined : String(swtch),
      value: typeof value === 'number' ? value : undefined,
    });
  }
  return out.sort((a, b) => a.index - b.index);
}

/** 秒を h:mm:ss 表記にする。 */
export function formatTimerStart(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  const ss = String(sec).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/**
 * "秒" / "分:秒" / "時:分:秒" をパースする。不正な形式は null。
 */
export function parseTimerStart(text: string): number | null {
  const t = text.trim();
  if (t === '') return null;
  const parts = t.split(':');
  if (parts.length > 3) return null;
  const nums = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : NaN));
  if (nums.some((n) => !Number.isFinite(n))) return null;
  if (nums.length === 3) {
    if (nums[1] >= 60 || nums[2] >= 60) return null;
    return nums[0] * 3600 + nums[1] * 60 + nums[2];
  }
  if (nums.length === 2) {
    if (nums[1] >= 60) return null;
    return nums[0] * 60 + nums[1];
  }
  return nums[0];
}

// ---------- 編集・差分・保存 ----------

export interface TimerEdits {
  start?: number;
  mode?: string;
  persistent?: number;
}

export interface ModelEdits {
  name?: string;
  bitmap?: string;
  labels?: string[];
  timers?: Record<number, TimerEdits>;
}

export interface TimerSnapshot {
  start?: number;
  mode?: string;
  persistent?: number;
}

export interface ModelSnapshot {
  name?: string;
  bitmap?: string;
  labelsCsv?: string;
  timers: Record<number, TimerSnapshot>;
}

/** 編集対象フィールドの現在値スナップショット（実在するものだけ）。 */
export function snapshotModelValues(doc: Document): ModelSnapshot {
  const header = parseModelHeader(doc);
  const snap: ModelSnapshot = { timers: {} };
  if (header) {
    snap.name = header.name;
    if (header.hasBitmapKey) snap.bitmap = header.bitmap;
    if (header.hasLabelsKey) snap.labelsCsv = formatLabelsCsv(header.labels);
  }
  for (const t of listTimers(doc)) {
    snap.timers[t.index] = { start: t.start, mode: t.mode, persistent: t.persistent };
  }
  return snap;
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

function isValidModelName(name: unknown, limits: ModelLimits): boolean {
  return (
    typeof name === 'string' &&
    !CONTROL_CHARS.test(name) &&
    utf8Length(name) <= limits.nameMaxBytes
  );
}

function isValidBitmap(bitmap: unknown, limits: ModelLimits): boolean {
  return (
    typeof bitmap === 'string' &&
    !bitmap.includes('/') &&
    !bitmap.includes('\\') &&
    !CONTROL_CHARS.test(bitmap) &&
    utf8Length(bitmap) <= limits.bitmapMaxBytes
  );
}

function dedupeLabels(labels: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const l of labels) {
    if (!seen.has(l)) {
      seen.add(l);
      out.push(l);
    }
  }
  return out;
}

function isValidLabels(labels: unknown): labels is string[] {
  if (!Array.isArray(labels)) return false;
  for (const l of labels) {
    if (typeof l !== 'string' || validateLabel(l.trim()) !== null || l.trim() !== l) return false;
  }
  return utf8Length(formatLabelsCsv(dedupeLabels(labels))) <= 100; // labels = YAML_STRING(100)
}

/**
 * 編集を Document へ適用する。実在しないキー/範囲外の値は適用せず、
 * 適用できなかったパスを rejected で返す（キーは決して作らない。
 * 例外: header 自体が無いモデルでは何も編集できない）。
 */
export function applyModelEdits(
  doc: Document,
  edits: ModelEdits,
  limits: ModelLimits,
): { applied: string[]; rejected: string[] } {
  const applied: string[] = [];
  const rejected: string[] = [];
  const header = parseModelHeader(doc);

  if (edits.name !== undefined) {
    if (header && isValidModelName(edits.name, limits)) {
      doc.setIn(['header', 'name'], edits.name);
      applied.push('header.name');
    } else rejected.push('header.name');
  }
  if (edits.bitmap !== undefined) {
    if (header?.hasBitmapKey && limits.supportsBitmap && isValidBitmap(edits.bitmap, limits)) {
      doc.setIn(['header', 'bitmap'], edits.bitmap);
      applied.push('header.bitmap');
    } else rejected.push('header.bitmap');
  }
  if (edits.labels !== undefined) {
    if (header?.hasLabelsKey && limits.supportsLabels && isValidLabels(edits.labels)) {
      doc.setIn(['header', 'labels'], formatLabelsCsv(dedupeLabels(edits.labels)));
      applied.push('header.labels');
    } else rejected.push('header.labels');
  }
  if (edits.timers) {
    const existing = new Map(listTimers(doc).map((t) => [t.index, t]));
    // setIn に使う実際のキー表現を取得する（数値キー）
    const timersNode = doc.get('timers', true);
    const keyOf = new Map<number, unknown>();
    if (isMap(timersNode)) {
      for (const item of timersNode.items) {
        const k = (item.key as { value?: unknown })?.value ?? item.key;
        const idx = typeof k === 'number' ? k : Number(k);
        if (Number.isFinite(idx)) keyOf.set(idx, k);
      }
    }
    for (const [idxText, tEdits] of Object.entries(edits.timers)) {
      const idx = Number(idxText);
      const current = existing.get(idx);
      const key = keyOf.get(idx);
      if (!current || key === undefined) {
        rejected.push(`timers.${idxText}`);
        continue;
      }
      if (tEdits.start !== undefined) {
        const path = `timers.${idx}.start`;
        if (
          Number.isInteger(tEdits.start) &&
          tEdits.start >= 0 &&
          tEdits.start <= TIMER_START_MAX &&
          current.start !== undefined
        ) {
          doc.setIn(['timers', key as string | number, 'start'], tEdits.start);
          applied.push(path);
        } else rejected.push(path);
      }
      if (tEdits.mode !== undefined) {
        const path = `timers.${idx}.mode`;
        if (TIMER_MODES.some((m) => m.value === tEdits.mode) && current.mode !== undefined) {
          doc.setIn(['timers', key as string | number, 'mode'], tEdits.mode);
          applied.push(path);
        } else rejected.push(path);
      }
      if (tEdits.persistent !== undefined) {
        const path = `timers.${idx}.persistent`;
        if (
          TIMER_PERSISTENT.some((p) => p.value === tEdits.persistent) &&
          current.persistent !== undefined
        ) {
          doc.setIn(['timers', key as string | number, 'persistent'], tEdits.persistent);
          applied.push(path);
        } else rejected.push(path);
      }
    }
  }
  return { applied, rejected };
}

export interface ModelChange {
  path: string;
  label: string;
  oldText: string;
  newText: string;
}

const TIMER_MODE_LABEL = new Map(TIMER_MODES.map((m) => [m.value, m.label]));
const TIMER_PERSISTENT_LABEL = new Map(TIMER_PERSISTENT.map((p) => [p.value, p.label]));

function timerStartText(v: number | undefined): string {
  return v === undefined ? '（なし）' : `${formatTimerStart(v)}（${v} 秒）`;
}

/** スナップショットと現在の Document の差分（編集対象フィールドのみ）。 */
export function computeModelChanges(snapshot: ModelSnapshot, doc: Document): ModelChange[] {
  const changes: ModelChange[] = [];
  const now = snapshotModelValues(doc);

  if (snapshot.name !== undefined && now.name !== snapshot.name) {
    changes.push({
      path: 'header.name',
      label: 'モデル名',
      oldText: snapshot.name === '' ? '（空）' : snapshot.name,
      newText: now.name === '' || now.name === undefined ? '（空）' : now.name,
    });
  }
  if (snapshot.bitmap !== undefined && now.bitmap !== snapshot.bitmap) {
    changes.push({
      path: 'header.bitmap',
      label: 'モデル画像',
      oldText: snapshot.bitmap === '' ? '（なし）' : snapshot.bitmap,
      newText: now.bitmap === '' || now.bitmap === undefined ? '（なし）' : now.bitmap,
    });
  }
  if (snapshot.labelsCsv !== undefined && now.labelsCsv !== snapshot.labelsCsv) {
    changes.push({
      path: 'header.labels',
      label: 'ラベル',
      oldText: snapshot.labelsCsv === '' ? '（なし）' : snapshot.labelsCsv,
      newText: now.labelsCsv === '' || now.labelsCsv === undefined ? '（なし）' : now.labelsCsv,
    });
  }
  for (const [idxText, before] of Object.entries(snapshot.timers)) {
    const idx = Number(idxText);
    const after = now.timers[idx];
    if (!after) continue;
    if (before.start !== after.start) {
      changes.push({
        path: `timers.${idx}.start`,
        label: `タイマー ${idx + 1} 開始値`,
        oldText: timerStartText(before.start),
        newText: timerStartText(after.start),
      });
    }
    if (before.mode !== after.mode) {
      changes.push({
        path: `timers.${idx}.mode`,
        label: `タイマー ${idx + 1} モード`,
        oldText: before.mode ? (TIMER_MODE_LABEL.get(before.mode) ?? before.mode) : '（なし）',
        newText: after.mode ? (TIMER_MODE_LABEL.get(after.mode) ?? after.mode) : '（なし）',
      });
    }
    if (before.persistent !== after.persistent) {
      changes.push({
        path: `timers.${idx}.persistent`,
        label: `タイマー ${idx + 1} 永続化`,
        oldText:
          before.persistent === undefined
            ? '（なし）'
            : (TIMER_PERSISTENT_LABEL.get(before.persistent) ?? String(before.persistent)),
        newText:
          after.persistent === undefined
            ? '（なし）'
            : (TIMER_PERSISTENT_LABEL.get(after.persistent) ?? String(after.persistent)),
      });
    }
  }
  return changes;
}

/** キー順に依存しない安定した JSON 化（再パース検証用）。 */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export interface SavedModel {
  bytes: Uint8Array;
  text: string;
}

/**
 * Document をモデル YAML バイト列へ変換し、再パースして意味内容
 * （toJS の深さ比較）が一致することを検証する。一致しない場合は例外。
 * モデル YAML にはチェックサムは無い。インデントは実ファイルと同じ 3。
 */
export function buildSavedModel(doc: Document): SavedModel {
  const text = doc.toString({ indent: 3 });
  const reparsed = parseDocument(text);
  if (reparsed.errors.length > 0) {
    throw new Error(`保存用 YAML の再パースに失敗しました: ${reparsed.errors[0].message}`);
  }
  if (stableStringify(reparsed.toJS()) !== stableStringify(doc.toJS())) {
    throw new Error('保存用 YAML の再パース結果が編集内容と一致しませんでした');
  }
  return { bytes: encodeText(text), text };
}

// ---------- labels.yml 索引 ----------

export interface LabelsIndexEntry {
  filename: string;
  name?: string;
  labels: string[];
  bitmap?: string;
}

export interface LabelsIndex {
  /** Labels セクションのラベル名一覧（順序保持） */
  labels: string[];
  /** Models セクションのエントリ（ファイル名 → キャッシュ情報） */
  entries: Map<string, LabelsIndexEntry>;
  sort?: number;
}

/** /MODELS/labels.yml を解釈する。解釈できなければ null。 */
export function parseLabelsIndex(bytes: Uint8Array): LabelsIndex | null {
  const doc = parseDocument(decodeText(bytes));
  if (doc.errors.length > 0) return null;
  const labelsNode = doc.get('Labels', true);
  const modelsNode = doc.get('Models', true);
  if (!isMap(labelsNode) && !isMap(modelsNode)) return null;
  const labels: string[] = [];
  if (isMap(labelsNode)) {
    for (const item of labelsNode.items) {
      const k = (item.key as { value?: unknown })?.value ?? item.key;
      labels.push(String(k));
    }
  }
  const entries = new Map<string, LabelsIndexEntry>();
  if (isMap(modelsNode)) {
    for (const item of modelsNode.items) {
      const k = (item.key as { value?: unknown })?.value ?? item.key;
      const filename = String(k);
      const get = (field: string): unknown => doc.getIn(['Models', filename, field]);
      const name = get('name');
      const labelsCsv = get('labels');
      const bitmap = get('bitmap');
      entries.set(filename, {
        filename,
        name: typeof name === 'string' ? name : undefined,
        labels: typeof labelsCsv === 'string' ? parseLabelsCsv(labelsCsv) : [],
        bitmap: typeof bitmap === 'string' ? bitmap : undefined,
      });
    }
  }
  const sort = doc.get('Sort');
  return { labels, entries, sort: typeof sort === 'number' ? sort : undefined };
}

export type IndexMismatchKind = 'missing-entry' | 'orphan-entry' | 'stale-entry';

export interface IndexMismatch {
  kind: IndexMismatchKind;
  filename: string;
  detail: string;
}

/**
 * 実ファイル一覧と labels.yml 索引の食い違いを列挙する。
 * hash は実ファイルのメタデータ（サイズ・更新日時）由来のため外部では
 * 再現できず、比較対象は name / labels / bitmap のキャッシュ値のみ。
 * どの種類の食い違いも実機が次回起動・保存時に再スキャンして直す。
 */
export function computeIndexMismatches(
  index: LabelsIndex,
  models: { filename: string; header: ModelHeaderInfo | null }[],
): IndexMismatch[] {
  const out: IndexMismatch[] = [];
  const known = new Set(models.map((m) => m.filename));
  for (const model of models) {
    const entry = index.entries.get(model.filename);
    if (!entry) {
      out.push({
        kind: 'missing-entry',
        filename: model.filename,
        detail: 'モデルファイルが索引 (labels.yml) に登録されていません',
      });
      continue;
    }
    if (!model.header) continue;
    const diffs: string[] = [];
    if (entry.name !== undefined && entry.name !== model.header.name) diffs.push('名前');
    if (formatLabelsCsv(entry.labels) !== formatLabelsCsv(model.header.labels)) diffs.push('ラベル');
    if (
      model.header.hasBitmapKey &&
      entry.bitmap !== undefined &&
      entry.bitmap !== model.header.bitmap
    ) {
      diffs.push('モデル画像');
    }
    if (diffs.length > 0) {
      out.push({
        kind: 'stale-entry',
        filename: model.filename,
        detail: `索引のキャッシュ（${diffs.join('・')}）がモデルファイルと食い違っています`,
      });
    }
  }
  for (const filename of index.entries.keys()) {
    if (!known.has(filename)) {
      out.push({
        kind: 'orphan-entry',
        filename,
        detail: '索引にエントリがありますが、モデルファイルが存在しません',
      });
    }
  }
  return out;
}

/**
 * labels.yml の Models エントリを 1 モデル分だけ更新/追加した
 * バイト列を返す（Document API で他エントリ・コメントを保持）。
 * 新規エントリの hash は空文字にする: 実機は hash 不一致を検出して
 * そのモデルを再スキャンするため、壊れた値にはならない。
 * Labels セクションへのラベル追加は行わない（ラベルの発見は実機の
 * モデル走査でも行われるため、索引側のキャッシュ同期に留める）。
 */
export function updateLabelsIndexForModel(
  indexBytes: Uint8Array,
  filename: string,
  header: ModelHeaderInfo,
): Uint8Array {
  const doc = parseDocument(decodeText(indexBytes));
  if (doc.errors.length > 0) {
    throw new Error(`labels.yml の解釈に失敗しました: ${doc.errors[0].message}`);
  }
  if (!isMap(doc.get('Models', true))) {
    doc.set('Models', new YAMLMap());
  }
  const entryNode = doc.getIn(['Models', filename], true);
  if (!isMap(entryNode)) {
    doc.setIn(['Models', filename], new YAMLMap());
    doc.setIn(['Models', filename, 'hash'], '');
  }
  doc.setIn(['Models', filename, 'name'], header.name);
  doc.setIn(['Models', filename, 'labels'], formatLabelsCsv(header.labels));
  if (header.hasBitmapKey) {
    doc.setIn(['Models', filename, 'bitmap'], header.bitmap);
  }
  return encodeText(doc.toString());
}

// ---------- モデル一覧・現在のモデル ----------

export interface ModelListEntry {
  /** SD ルートからのパス（MODELS/xxx.yml） */
  path: string;
  filename: string;
  /** model<数字>.yml の数字。パターン外は null（実機の走査対象外） */
  slot: number | null;
  size: number;
  header: ModelHeaderInfo | null;
  parseError?: string;
}

/** /MODELS 直下のモデルデータファイルを列挙する（スロット順）。 */
export function listModels(inv: SdInventory): ModelListEntry[] {
  const out: ModelListEntry[] = [];
  for (const file of inv.files) {
    if (!isModelDataPath(file.path)) continue;
    const filename = basename(file.path);
    const loaded = loadModel(file.bytes);
    out.push({
      path: file.path,
      filename,
      slot: modelSlotNumber(filename),
      size: file.size,
      header: loaded.header,
      parseError: loaded.doc === null ? loaded.error : undefined,
    });
  }
  return out.sort((a, b) => {
    if (a.slot !== null && b.slot !== null) return a.slot - b.slot;
    if (a.slot !== null) return -1;
    if (b.slot !== null) return 1;
    return a.filename < b.filename ? -1 : 1;
  });
}

/** /IMAGES 直下のファイル名一覧（モデル画像の選択肢）。 */
export function listImageFiles(inv: SdInventory): string[] {
  return inv.files
    .filter((f) => f.path.startsWith('IMAGES/') && !f.path.slice('IMAGES/'.length).includes('/'))
    .map((f) => basename(f.path))
    .sort();
}

export interface CurrentModelRef {
  filename?: string;
  slot?: number;
}

/**
 * RADIO/radio.yml から現在選択中のモデルを引く。
 * STORAGE_MODELSLIST 機は currModelFilename（ファイル名）、それ以外は
 * currModel（スロット番号）が入る。どちらも無ければ null。
 */
export function currentModelRef(inv: SdInventory): CurrentModelRef | null {
  const entry = findFile(inv, RADIO_YML_PATH);
  if (!entry) return null;
  const { body } = verifyRadioYaml(entry.bytes);
  const doc = parseDocument(decodeText(body));
  if (doc.errors.length > 0) return null;
  const filename = doc.get('currModelFilename');
  if (typeof filename === 'string' && filename !== '') {
    return { filename: basename(filename) };
  }
  const idx = doc.get('currModel');
  if (typeof idx === 'number') return { slot: idx };
  return null;
}

// ---------- 新規作成・複製 ----------

/** モデル名の検証（作成・複製時）。問題があれば理由を返す。 */
export function modelNameProblem(name: string, limits: ModelLimits): string | null {
  if (name.trim() === '') return 'モデル名を入力してください';
  if (CONTROL_CHARS.test(name)) return 'モデル名に制御文字は使えません';
  if (utf8Length(name) > limits.nameMaxBytes) {
    return `モデル名が長すぎます（最大 ${limits.nameMaxBytes} バイト、この機種クラス）`;
  }
  return null;
}

/**
 * 公式テンプレートから新規モデルのバイト列を作る（名前だけ差し替え）。
 * テンプレートはカラー機用（c480x272）のため、モノクロ機では画面設定等
 * の余分なセクションが含まれるが、実機パーサは未知セクションを読み
 * 飛ばす。内容は buildSavedModel で再パース検証を通ったものだけ返す。
 */
export function buildNewModelBytes(name: string, limits: ModelLimits): Uint8Array {
  const problem = modelNameProblem(name, limits);
  if (problem) throw new Error(problem);
  const doc = parseDocument(MODEL_TEMPLATE_TEXT);
  if (doc.errors.length > 0) {
    throw new Error(`テンプレートの解釈に失敗しました: ${doc.errors[0].message}`);
  }
  doc.setIn(['header', 'name'], name);
  return buildSavedModel(doc).bytes;
}

/** 既存モデルの複製バイト列を作る（newName があれば名前を差し替える）。 */
export function buildDuplicateBytes(
  sourceBytes: Uint8Array,
  newName: string | null,
  limits: ModelLimits,
): Uint8Array {
  const loaded = loadModel(sourceBytes);
  if (!loaded.doc) {
    throw new Error(`複製元のモデルを読み込めませんでした: ${loaded.error ?? '不明なエラー'}`);
  }
  if (newName !== null) {
    const problem = modelNameProblem(newName, limits);
    if (problem) throw new Error(problem);
    if (!loaded.header) throw new Error('複製元に header が無いため名前を変更できません');
    loaded.doc.setIn(['header', 'name'], newName);
  }
  return buildSavedModel(loaded.doc).bytes;
}

/** 複製時の既定名: 元名 + " copy"（バイト上限を超える場合は元名のまま）。 */
export function defaultDuplicateName(name: string, limits: ModelLimits): string {
  const candidate = name === '' ? 'copy' : `${name} copy`;
  return utf8Length(candidate) <= limits.nameMaxBytes ? candidate : name;
}
