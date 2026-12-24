// ESC の識別情報（署名表・インターフェースモード）と、
// SiLabs 系 EEPROM 設定レイアウトの定義・パース（独立実装）。
//
// 事実の出典（2026-11-11 に一次資料で確認）:
//   - 署名 → MCU 対応と EEPROM 配置アドレス: esc-configurator の
//     ハードウェア定義（SiLabs EFM8 系の公開対応表）。コードは流用せず
//     値の事実のみを写した
//   - EEPROM レイアウトのオフセット: BLHeli_S / Bluejay 両系統の
//     公開レイアウト定義。Bluejay についてはファームウェア本体
//     （bird-sanctuary/bluejay の src/Modules/Eeprom.asm）でも
//     「フラッシュ内 EEPROM エミュレーション」「先頭 3 バイトが
//     FW Main/Sub/Layout リビジョン」であることを裏取りした
//   - Bluejay 設定値の意味（モーター方向・タイミング・温度保護等の
//     選択肢）: Bluejay の公開設定定義
//
// パースして表示するのは Bluejay の主要項目のみ。BLHeli_S は
// バージョンと文字列フィールド（LAYOUT / MCU / NAME）までとし、
// 詳細項目の解釈は未対応（値は raw バックアップに含まれる）。

/** インターフェースモード（DeviceInfo の params[3]）の名前表。 */
export const INTERFACE_MODE_NAMES: Record<number, string> = {
  0: 'SiLC2',
  1: 'SiLBLB',
  2: 'AtmBLB',
  3: 'AtmSK',
  4: 'ARMBLB',
};

export function interfaceModeName(mode: number): string {
  return INTERFACE_MODE_NAMES[mode] ?? `不明 (mode ${mode})`;
}

/** インターフェースモードが SiLabs 系（C2 / BLHeli ブートローダ）かどうか。 */
export function isSilabsMode(mode: number): boolean {
  return mode === 0 || mode === 1;
}

export interface SilabsMcu {
  signature: number;
  /** MCU 系統名（例: EFM8BB21x）。 */
  name: string;
  flashSize: number;
  pageSize: number;
  /** 設定（EEPROM エミュレーション領域）のフラッシュアドレス。 */
  eepromAddress: number;
  bootloaderAddress: number;
}

/**
 * SiLabs EFM8 系の署名表。表に無い署名は「未確認」として扱い、
 * 設定アドレスが分からないため設定読み取りは行わない。
 */
export const SILABS_MCUS: ReadonlyMap<number, SilabsMcu> = new Map([
  [
    0xe8b1,
    {
      signature: 0xe8b1,
      name: 'EFM8BB10x',
      flashSize: 8192,
      pageSize: 512,
      eepromAddress: 0x1a00,
      bootloaderAddress: 0x1c00,
    },
  ],
  [
    0xe8b2,
    {
      signature: 0xe8b2,
      name: 'EFM8BB21x',
      flashSize: 8192,
      pageSize: 512,
      eepromAddress: 0x1a00,
      bootloaderAddress: 0x1c00,
    },
  ],
  [
    0xe8b5,
    {
      signature: 0xe8b5,
      name: 'EFM8BB51x',
      flashSize: 63485,
      pageSize: 2048,
      eepromAddress: 0x3000,
      bootloaderAddress: 0xf000,
    },
  ],
]);

// ---- レイアウト共通 ----

/** BLHeli_S の設定レイアウト長（先頭からこのバイト数を読む）。 */
export const BLHELI_S_LAYOUT_SIZE = 0x70;
/** Bluejay の設定レイアウト長。 */
export const BLUEJAY_LAYOUT_SIZE = 0xff;

// 文字列フィールドの位置は両系統で共通
const OFFSET_LAYOUT_STRING = 0x40;
const OFFSET_MCU_STRING = 0x50;
const OFFSET_NAME_STRING = 0x60;
const STRING_FIELD_SIZE = 16;

/**
 * 固定長文字列フィールドを解釈する。
 * 未使用部は 0xFF や 0x00 で埋まっていることが多いため、
 * 印刷可能 ASCII の連続した最初の塊だけを取り出す。
 */
export function decodeLayoutString(
  bytes: Uint8Array,
  offset: number,
  size: number,
): string {
  let out = '';
  for (let i = offset; i < Math.min(bytes.length, offset + size); i++) {
    const b = bytes[i];
    if (b < 0x20 || b > 0x7e) break;
    out += String.fromCharCode(b);
  }
  return out.trim();
}

/** NAME 文字列が Bluejay のものか（Bluejay の公開判定方法と同じ照合）。 */
export function looksLikeBluejayName(name: string): boolean {
  return /Bluejay( \(.*\))?/.test(name);
}

export interface EscHeaderInfo {
  /** "0.19" のような FW バージョン表記（Main.Sub）。 */
  version: string;
  layoutRevision: number;
  /** ESC レイアウト名（対象 ESC の信号タイミング定義名）。 */
  layoutName: string;
  /** EEPROM に記録された MCU 名文字列。 */
  mcuString: string;
  /** ファームウェア名文字列（NAME フィールド）。 */
  name: string;
}

/** バージョン＋文字列フィールド（両系統共通の先頭 0x70 バイト範囲）を解釈する。 */
export function parseEscHeader(bytes: Uint8Array): EscHeaderInfo {
  if (bytes.length < OFFSET_NAME_STRING + STRING_FIELD_SIZE) {
    throw new Error(`設定データが短すぎます: ${bytes.length} バイト`);
  }
  return {
    version: `${bytes[0]}.${bytes[1]}`,
    layoutRevision: bytes[2],
    layoutName: decodeLayoutString(bytes, OFFSET_LAYOUT_STRING, STRING_FIELD_SIZE),
    mcuString: decodeLayoutString(bytes, OFFSET_MCU_STRING, STRING_FIELD_SIZE),
    name: decodeLayoutString(bytes, OFFSET_NAME_STRING, STRING_FIELD_SIZE),
  };
}

// ---- Bluejay 設定パース ----

export interface ParsedEscSetting {
  /** レイアウト上の項目キー（例: MOTOR_DIRECTION）。 */
  key: string;
  /** 表示ラベル（日本語）。 */
  label: string;
  /** 生の値（数値化できない場合は null）。 */
  raw: number | null;
  /** 人間向けの表示値。 */
  display: string;
}

interface SettingDef {
  key: string;
  label: string;
  offset: number;
  format: (value: number) => string;
}

const rawNumber = (v: number) => String(v);
const asBool = (v: number) => (v === 0 ? 'OFF' : 'ON');
const enumOf =
  (table: Record<number, string>) =>
  (v: number): string =>
    table[v] ?? `不明な値 (${v})`;

/**
 * Bluejay の主要設定項目（オフセットは Bluejay の公開レイアウト定義、
 * 値の意味は Bluejay の公開設定定義による）。全項目ではなく、
 * 読み取り表示として意味のある主要項目に絞っている。
 */
const BLUEJAY_SETTING_DEFS: SettingDef[] = [
  { key: 'STARTUP_POWER_MIN', label: '始動パワー（最小）', offset: 0x04, format: rawNumber },
  { key: 'STARTUP_BEEP', label: '起動ビープ', offset: 0x05, format: asBool },
  { key: 'DITHERING', label: 'ディザリング', offset: 0x06, format: asBool },
  { key: 'STARTUP_POWER_MAX', label: '始動パワー（最大）', offset: 0x07, format: rawNumber },
  { key: 'RPM_POWER_SLOPE', label: 'ランプアップ（RPM パワースロープ）', offset: 0x09, format: rawNumber },
  {
    key: 'PWM_FREQUENCY',
    label: 'PWM 周波数',
    offset: 0x0a,
    format: (v) => (v === 0 ? '0（可変/自動）' : `${v} kHz`),
  },
  {
    key: 'MOTOR_DIRECTION',
    label: 'モーター方向',
    offset: 0x0b,
    format: enumOf({
      1: 'Normal（正転）',
      2: 'Reversed（逆転）',
      3: '双方向 3D',
      4: '双方向 3D（逆転）',
    }),
  },
  { key: 'PROGRAMMING_BY_TX', label: 'プロポからの設定変更', offset: 0x0f, format: asBool },
  { key: 'BRAKING_STRENGTH', label: 'ブレーキ強度', offset: 0x10, format: rawNumber },
  {
    key: 'COMMUTATION_TIMING',
    label: 'モータータイミング',
    offset: 0x15,
    format: enumOf({
      1: '0° (Low)',
      2: '7.5° (MediumLow)',
      3: '15° (Medium)',
      4: '22.5° (MediumHigh)',
      5: '30° (High)',
    }),
  },
  { key: 'BEEP_STRENGTH', label: 'ビープ音量', offset: 0x1b, format: rawNumber },
  { key: 'BEACON_STRENGTH', label: 'ビーコン音量', offset: 0x1c, format: rawNumber },
  {
    key: 'BEACON_DELAY',
    label: 'ビーコン開始までの時間',
    offset: 0x1d,
    format: enumOf({ 1: '1 分', 2: '2 分', 3: '5 分', 4: '10 分', 5: '無限（鳴らない）' }),
  },
  {
    key: 'DEMAG_COMPENSATION',
    label: '減磁補償',
    offset: 0x1f,
    format: enumOf({ 1: 'Off', 2: 'Low', 3: 'High' }),
  },
  {
    key: 'TEMPERATURE_PROTECTION',
    label: '温度保護',
    offset: 0x23,
    format: enumOf({
      0: '無効',
      1: '80 °C',
      2: '90 °C',
      3: '100 °C',
      4: '110 °C',
      5: '120 °C',
      6: '130 °C',
      7: '140 °C',
    }),
  },
  { key: 'LOW_RPM_POWER_PROTECTION', label: '低 RPM パワー保護', offset: 0x24, format: asBool },
  { key: 'BRAKE_ON_STOP', label: '停止時ブレーキ', offset: 0x27, format: asBool },
  { key: 'LED_CONTROL', label: 'LED 制御', offset: 0x28, format: rawNumber },
];

const OFFSET_STARTUP_MELODY = 0x70;
const STARTUP_MELODY_SIZE = 128;

/** Bluejay の設定レイアウト全体（0xFF バイト）を主要項目に解釈する。 */
export function parseBluejaySettings(bytes: Uint8Array): ParsedEscSetting[] {
  if (bytes.length < BLUEJAY_LAYOUT_SIZE) {
    throw new Error(
      `Bluejay 設定データが短すぎます: ${bytes.length} バイト（${BLUEJAY_LAYOUT_SIZE} バイト必要）`,
    );
  }
  const settings: ParsedEscSetting[] = BLUEJAY_SETTING_DEFS.map((def) => {
    const value = bytes[def.offset];
    return { key: def.key, label: def.label, raw: value, display: def.format(value) };
  });
  const melody = decodeLayoutString(bytes, OFFSET_STARTUP_MELODY, STARTUP_MELODY_SIZE);
  if (melody.length > 0) {
    settings.push({
      key: 'STARTUP_MELODY',
      label: '起動メロディ (RTTTL)',
      raw: null,
      display: melody,
    });
  }
  return settings;
}

export type EscFirmwareKind =
  | 'bluejay'
  | 'blheli_s'
  | 'silabs-unknown'
  | 'atmel'
  | 'arm'
  | 'unknown-mode';

export const FIRMWARE_KIND_LABELS: Record<EscFirmwareKind, string> = {
  bluejay: 'Bluejay',
  blheli_s: 'BLHeli_S',
  'silabs-unknown': 'SiLabs 系（ファームウェア種別は未特定）',
  atmel: 'Atmel 系 BLHeli（レイアウト未検証）',
  arm: 'ARM 系（AM32 / BLHeli_32 の可能性）',
  'unknown-mode': '不明なインターフェースモード',
};
