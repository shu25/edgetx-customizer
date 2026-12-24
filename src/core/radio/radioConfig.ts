// Radio Config コア: /RADIO/radio.yml の診断・安全な部分編集・保存。
//
// 設計方針（仕様 §6 / ROADMAP Phase 6）:
//  - radio.yml のスキーマは機種ごとに異なるため、編集対象は「ファイル内に
//    実在するキー」だけに限定する。存在しないキーは決して作らない。
//  - 編集可能フィールドは EdgeTX ファームウェアソースで名前・型・範囲を
//    実確認したものだけに限定する（下記 RADIO_FIELD_DEFS の出典コメント参照）。
//    それ以外（キャリブレーション calib、ポット/スライダ/スイッチ等の
//    ハードウェア定義を含む全キー）は読み取り専用ツリーで表示する。
//  - 保存は Document API 編集 → CRC 再計算 → ファームウェア読み込み規則で
//    再検証、の順を踏み、検証を通ったバイト列だけを呼び出し側へ返す。

import { Document, parseDocument } from 'yaml';
import {
  verifyRadioYaml,
  writeRadioYaml,
  type RadioYamlStatus,
  type RadioYamlVerification,
} from '../yaml/radioYaml';

// ---------- 編集可能フィールドの定義（ファームウェアソースで実確認） ----------
//
// 出典（~/workspace/edgetx-research/edgetx/radio/src/ 配下）:
//  - フィールド名と YAML 型: storage/yaml/yaml_datastructs_x10.cpp（カラー機）と
//    storage/yaml/yaml_datastructs_128x64.cpp（モノクロ機）の struct_RadioData
//  - speakerVolume: YAML_SIGNED_CUST(8, r_vol, w_vol)。ファイル値 = 内部値 +
//    VOLUME_LEVEL_DEF で、使用時に limit(0, 値, VOLUME_LEVEL_MAX) でクランプ
//    される（edgetx.cpp 初期化処理）。VOLUME_LEVEL_MAX は機種により 20 または
//    23（targets/c14/board.h:209, targets/gx15/hal.h:174 等）、DEF は 12。
//    → 編集範囲はファイル値で 0..23（最も広い機種に合わせる）。
//  - beepVolume / wavVolume / varioVolume / backgroundVolume:
//    YAML_SIGNED_CUST(4, r_5pos, w_5pos)。ファイル値 = 内部値(-2..+2) + 2
//    （storage/yaml/yaml_datastructs_funcs.cpp の r_5pos / w_5pos）。
//    → ファイル値は 0..4 の 5 段階。
//  - backlightBright / blOffBright: YAML_UNSIGNED(8)。カラー機では起動時に
//    BACKLIGHT_LEVEL_MAX - BACKLIGHT_LEVEL_MIN へ補正される（edgetx.cpp）。
//    BACKLIGHT_LEVEL_MAX は 99（targets/c14/board.h:168）または 100
//    （targets/horus/board.h:206）と機種依存 → 編集範囲は 0..100。
//  - lightAutoOff: YAML_UNSIGNED(8)。resetBacklightTimeout() が
//    lightOffCounter = (値 * 250) << 1 とし、per10ms() で減算される
//    （edgetx.cpp）→ 単位は 値 × 5 秒。カラー機では 0 は 1 に補正される。
//  - contrast: YAML_UNSIGNED(8)、モノクロ機（128x64 構造体）のみ。有効範囲は
//    LCD により 0..45（targets/taranis/board.h:250-252）/ 2..254（同 OLED）/
//    10..30（同 その他）と大きく異なる → 編集範囲は共通して安全な 0..45 とし、
//    機種依存である旨を UI に明記する。
//  - stickMode: YAML_UNSIGNED(2)。初期化で stickMode = DEFAULT_MODE - 1 と
//    される（edgetx.cpp）→ ファイル値 0..3 が Mode 1..4 に対応。
//  - imperial: YAML_UNSIGNED(1)。0 = メートル法、1 = ヤード・ポンド法。
//  - inactivityTimer: YAML_UNSIGNED(8)。mixer.cpp で
//    inactivity.counter（秒）> inactivityTimer * 60 と比較 → 単位は分、0 = 無効。
//  - backlightMode: YAML_ENUM(3, enum_BacklightMode)。ファイルには文字列
//    （backlight_mode_off 等）で格納される（yaml_datastructs_128x64.cpp の
//    enum_BacklightMode 定義）。
//  - beepMode: YAML_SIGNED_CUST(2, r_beeperMode, w_beeperMode)。ファイルには
//    enum_BeeperMode の文字列（mode_quiet 等）で格納される（同上）。

export type RadioFieldDef =
  | {
      key: string;
      label: string;
      kind: 'range';
      min: number;
      max: number;
      step: number;
      /** 値の後ろに付ける単位表示 */
      unit?: string;
      /** 値から併記する換算表示を作る（例: lightAutoOff の秒換算） */
      describeValue?: (value: number) => string;
      note?: string;
    }
  | {
      key: string;
      label: string;
      kind: 'enum-int';
      options: { value: number; label: string }[];
      note?: string;
    }
  | {
      key: string;
      label: string;
      kind: 'enum-string';
      options: { value: string; label: string }[];
      note?: string;
    };

/** スティックモードのレイアウト（Mode 1〜4 の定義そのもの）。 */
export const STICK_MODE_LAYOUTS: Record<number, { left: string; right: string }> = {
  0: { left: '縦: エレベーター / 横: ラダー', right: '縦: スロットル / 横: エルロン' },
  1: { left: '縦: スロットル / 横: ラダー', right: '縦: エレベーター / 横: エルロン' },
  2: { left: '縦: エレベーター / 横: エルロン', right: '縦: スロットル / 横: ラダー' },
  3: { left: '縦: スロットル / 横: エルロン', right: '縦: エレベーター / 横: ラダー' },
};

export const RADIO_FIELD_DEFS: RadioFieldDef[] = [
  {
    key: 'speakerVolume',
    label: 'スピーカー音量',
    kind: 'range',
    min: 0,
    max: 23,
    step: 1,
    note: '実効上限は機種により 20 または 23（ファームウェアが使用時に制限）',
  },
  {
    key: 'beepVolume',
    label: 'ビープ音量',
    kind: 'range',
    min: 0,
    max: 4,
    step: 1,
    note: '5 段階（0 = 最小 〜 4 = 最大）',
  },
  {
    key: 'wavVolume',
    label: 'WAV 再生音量',
    kind: 'range',
    min: 0,
    max: 4,
    step: 1,
    note: '5 段階（0 = 最小 〜 4 = 最大）',
  },
  {
    key: 'varioVolume',
    label: 'バリオ音量',
    kind: 'range',
    min: 0,
    max: 4,
    step: 1,
    note: '5 段階（0 = 最小 〜 4 = 最大）',
  },
  {
    key: 'backgroundVolume',
    label: 'BGM 音量',
    kind: 'range',
    min: 0,
    max: 4,
    step: 1,
    note: '5 段階（0 = 最小 〜 4 = 最大）',
  },
  {
    key: 'beepMode',
    label: 'ビープモード',
    kind: 'enum-string',
    options: [
      { value: 'mode_quiet', label: '静音（mode_quiet）' },
      { value: 'mode_alarms', label: 'アラームのみ（mode_alarms）' },
      { value: 'mode_nokeys', label: 'キー操作音なし（mode_nokeys）' },
      { value: 'mode_all', label: '全て鳴らす（mode_all）' },
    ],
  },
  {
    key: 'backlightBright',
    label: 'バックライト輝度（点灯時）',
    kind: 'range',
    min: 0,
    max: 100,
    step: 1,
    note: '有効範囲は機種により異なる（上限 99 または 100。超過分は実機起動時に補正される）',
  },
  {
    key: 'blOffBright',
    label: 'バックライト輝度（消灯時）',
    kind: 'range',
    min: 0,
    max: 100,
    step: 1,
    note: 'カラー機のみ。有効範囲は機種により異なる',
  },
  {
    key: 'lightAutoOff',
    label: 'バックライト自動オフ',
    kind: 'range',
    min: 0,
    max: 255,
    step: 1,
    describeValue: (v) => (v === 0 ? '自動オフなし（カラー機では最小 1 = 5 秒に補正）' : `約 ${v * 5} 秒`),
    note: '単位は 値 × 5 秒（ファームウェア内部換算）',
  },
  {
    key: 'backlightMode',
    label: 'バックライト制御',
    kind: 'enum-string',
    options: [
      { value: 'backlight_mode_off', label: '常時オフ（backlight_mode_off）' },
      { value: 'backlight_mode_keys', label: 'キー操作で点灯（backlight_mode_keys）' },
      { value: 'backlight_mode_sticks', label: 'スティック操作で点灯（backlight_mode_sticks）' },
      { value: 'backlight_mode_all', label: 'キー＋スティック（backlight_mode_all）' },
      { value: 'backlight_mode_on', label: '常時点灯（backlight_mode_on）' },
    ],
  },
  {
    key: 'contrast',
    label: 'LCD コントラスト',
    kind: 'range',
    min: 0,
    max: 45,
    step: 1,
    note: 'モノクロ機のみ。有効範囲は LCD により異なる（0〜45 / 2〜254 / 10〜30 等）。範囲外の値は実機側で無視・補正される場合がある',
  },
  {
    key: 'stickMode',
    label: 'スティックモード',
    kind: 'enum-int',
    options: [
      { value: 0, label: 'Mode 1' },
      { value: 1, label: 'Mode 2' },
      { value: 2, label: 'Mode 3' },
      { value: 3, label: 'Mode 4' },
    ],
    note: 'ファイル値 = モード番号 − 1',
  },
  {
    key: 'imperial',
    label: '単位系',
    kind: 'enum-int',
    options: [
      { value: 0, label: 'メートル法（m / km/h 等）' },
      { value: 1, label: 'ヤード・ポンド法（ft / mph 等）' },
    ],
  },
  {
    key: 'inactivityTimer',
    label: '無操作アラーム',
    kind: 'range',
    min: 0,
    max: 255,
    step: 1,
    unit: '分',
    describeValue: (v) => (v === 0 ? '無効（0）' : `${v} 分操作が無いと警告`),
    note: '単位は分。0 = 無効',
  },
];

export const RADIO_FIELD_KEYS: string[] = RADIO_FIELD_DEFS.map((d) => d.key);

export function fieldDef(key: string): RadioFieldDef | undefined {
  return RADIO_FIELD_DEFS.find((d) => d.key === key);
}

// ---------- 読み込み ----------

export interface LoadedRadioConfig {
  /** ファームウェア読み込み規則による検証結果 */
  verification: RadioYamlVerification;
  /** チェックサム状態の表示用ラベル区分 */
  status: RadioYamlStatus;
  /**
   * 本体の Document（チェックサム行を除いた部分）。
   * status が 'error'（ヘッダ異常で本体を切り出せない）の場合は null。
   */
  doc: Document | null;
  /** 読み込み時点の編集可能フィールド値スナップショット（差分計算用） */
  originalValues: Record<string, unknown>;
}

const textDecoder = new TextDecoder();

export function loadRadioConfig(bytes: Uint8Array): LoadedRadioConfig {
  const verification = verifyRadioYaml(bytes);
  if (verification.status === 'error') {
    return { verification, status: verification.status, doc: null, originalValues: {} };
  }
  const doc = parseDocument(textDecoder.decode(verification.body));
  return {
    verification,
    status: verification.status,
    doc,
    originalValues: snapshotFieldValues(doc),
  };
}

/** ファイル内に実在する編集可能フィールドだけを定義順で返す。 */
export function presentFieldDefs(doc: Document): RadioFieldDef[] {
  return RADIO_FIELD_DEFS.filter((def) => doc.has(def.key));
}

/** 編集可能フィールドの現在値を { key: 生値 } で取り出す（存在するキーのみ）。 */
export function snapshotFieldValues(doc: Document): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const def of RADIO_FIELD_DEFS) {
    if (doc.has(def.key)) out[def.key] = doc.get(def.key);
  }
  return out;
}

// ---------- 値の検証・整形 ----------

/** range フィールドの値を定義範囲へ丸める。数値でなければ null。 */
export function clampFieldValue(def: RadioFieldDef, value: unknown): number | null {
  if (def.kind !== 'range') return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const clamped = Math.min(def.max, Math.max(def.min, Math.round(value / def.step) * def.step));
  return clamped;
}

/** フィールド値が定義に適合するか（enum の選択肢内か、range の範囲内か）。 */
export function isValidFieldValue(def: RadioFieldDef, value: unknown): boolean {
  if (def.kind === 'range') {
    return (
      typeof value === 'number' &&
      Number.isFinite(value) &&
      value >= def.min &&
      value <= def.max
    );
  }
  if (def.kind === 'enum-int') {
    return typeof value === 'number' && def.options.some((o) => o.value === value);
  }
  return typeof value === 'string' && def.options.some((o) => o.value === value);
}

/** 値の表示用文字列（enum はラベル、range は数値＋単位＋換算）。 */
export function formatFieldValue(def: RadioFieldDef, value: unknown): string {
  if (value === undefined || value === null) return '（なし）';
  if (def.kind === 'enum-int' || def.kind === 'enum-string') {
    const opt = def.options.find((o) => o.value === value);
    return opt ? opt.label : String(value);
  }
  if (typeof value === 'number') {
    const base = def.unit ? `${value} ${def.unit}` : String(value);
    return def.describeValue ? `${base}（${def.describeValue(value)}）` : base;
  }
  return String(value);
}

// ---------- 編集・差分 ----------

/**
 * 編集を Document へ適用する。存在しないキー・定義に適合しない値は
 * 適用せず、適用できなかったキーを返す（呼び出し側で警告に使う）。
 */
export function applyFieldEdits(
  doc: Document,
  edits: Record<string, unknown>,
): { applied: string[]; rejected: string[] } {
  const applied: string[] = [];
  const rejected: string[] = [];
  for (const [key, value] of Object.entries(edits)) {
    const def = fieldDef(key);
    if (!def || !doc.has(key) || !isValidFieldValue(def, value)) {
      rejected.push(key);
      continue;
    }
    doc.set(key, value);
    applied.push(key);
  }
  return { applied, rejected };
}

export interface FieldChange {
  key: string;
  label: string;
  /** 表示用（旧値） */
  oldText: string;
  /** 表示用（新値） */
  newText: string;
}

/** 読み込み時スナップショットと現在の Document の差分（編集可能フィールドのみ）。 */
export function computeFieldChanges(
  originalValues: Record<string, unknown>,
  doc: Document,
): FieldChange[] {
  const changes: FieldChange[] = [];
  for (const def of RADIO_FIELD_DEFS) {
    if (!(def.key in originalValues)) continue;
    const before = originalValues[def.key];
    const after = doc.get(def.key);
    if (before !== after) {
      changes.push({
        key: def.key,
        label: def.label,
        oldText: formatFieldValue(def, before),
        newText: formatFieldValue(def, after),
      });
    }
  }
  return changes;
}

// ---------- 保存 ----------

export interface SavedRadioConfig {
  /** チェックサム行を含む完成バイト列 */
  bytes: Uint8Array;
  /** 再計算されたチェックサム */
  checksum: number;
  /** 完成バイト列をファームウェア読み込み規則で再検証した結果 */
  verification: RadioYamlVerification;
}

/**
 * Document を radio.yml バイト列へ変換し、ファームウェア読み込み規則で
 * 再検証する。検証で 'ok'（または CRC=0 のレガシー受理 'ok-legacy'）に
 * ならない場合は例外を投げ、呼び出し側は保存を中止しなければならない。
 */
export function buildSavedRadioConfig(doc: Document): SavedRadioConfig {
  const written = writeRadioYaml(doc);
  const verification = verifyRadioYaml(written.bytes);
  if (verification.status !== 'ok' && verification.status !== 'ok-legacy') {
    throw new Error(
      `保存用バイト列の再検証に失敗しました (status: ${verification.status}` +
        `${verification.error ? `, ${verification.error}` : ''})`,
    );
  }
  return { bytes: written.bytes, checksum: written.checksum, verification };
}

// ---------- 読み取り専用ツリー ----------

export interface YamlTreeNode {
  /** 表示名（マップのキー、配列のインデックス、ルートは ''） */
  name: string;
  /** スカラーなら表示用文字列、マップ/配列なら undefined */
  scalarText?: string;
  children: YamlTreeNode[];
}

/** スカラー値の表示用文字列。 */
export function formatScalar(value: unknown): string {
  if (value === null || value === undefined) return '（空）';
  if (typeof value === 'string') return value === '' ? '（空文字列）' : value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return String(value);
}

/**
 * Document 全体を読み取り専用表示用のツリーへ変換する。
 * 値は toJS() 経由（表示専用なのでコメントは含まない）。
 */
export function toTree(doc: Document): YamlTreeNode {
  const root = doc.toJS() as unknown;
  const build = (name: string, value: unknown): YamlTreeNode => {
    if (Array.isArray(value)) {
      return { name, children: value.map((v, i) => build(`[${i}]`, v)) };
    }
    if (value !== null && typeof value === 'object') {
      return {
        name,
        children: Object.entries(value as Record<string, unknown>).map(([k, v]) => build(k, v)),
      };
    }
    return { name, scalarText: formatScalar(value), children: [] };
  };
  return build('', root);
}

/** 常に読み取り専用とする代表キーとその理由（UI の注記用）。 */
export const READONLY_NOTES: { keys: string[]; reason: string }[] = [
  {
    keys: ['calib'],
    reason:
      'キャリブレーション値（calib）はスティック/アナログ入力の実測校正データで、実機のキャリブレーション手順でのみ生成されるものなので編集しません',
  },
  {
    keys: ['potsConfig', 'slidersConfig', 'sticksConfig', 'switchConfig', 'flexSwitches', 'serialPort'],
    reason:
      'ポット/スライダ/スイッチ等のハードウェア定義は機種の物理構成と結びついた定義で、誤ると入力が正常に読めなくなるため編集しません',
  },
];
