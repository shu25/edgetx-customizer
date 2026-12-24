// MSP コマンド定義と応答ペイロードのパーサ（独立実装）。
//
// コマンド ID の出典: Betaflight ファームウェア `src/main/msp/msp_protocol.h`
// （2026-11-11 に raw 取得して確認）。
// ペイロードのバイトレイアウトの出典: 同プロトコルの応答を解釈する際の
// フィールド順（u16/u32 はリトルエンディアン）。各パーサのコメントに明記する。
// MCU タイプ ID → 芯名の対応表は一次資料で確認できなかったため、数値のまま扱う。
//
// 第 2 スライス（PID / Rates / OSD / VTX）で照合した一次資料
// （Betaflight ファームウェア、タグ 4.5.1 と 4.1.1 の msp.c を直接照合）:
//   - src/main/msp/msp.c … MSP_PID / MSP_RC_TUNING / MSP_OSD_CONFIG /
//     MSP_VTX_CONFIG / MSP_VTXTABLE_BAND / MSP_VTXTABLE_POWERLEVEL の
//     sbufWrite 順序と API 追加コメント
//   - src/main/osd/osd.h … OSD 要素/統計/警告の列挙順、位置エンコーディング
//     (OSD_X / OSD_Y / プロファイル可視ビット)、タイマのエンコーディング
//   - src/main/common/unit.h … OSD 単位系 (IMPERIAL=0 / METRIC=1 / BRITISH=2)
//   - src/main/drivers/vtx_common.h … VTX デバイスタイプ (vtxDevType_e)
//   - src/main/flight/pid.h … PID 項目の順序 (pidIndex_e)
// API 1.47 の追加フィールド（RC_TUNING の throttle_hover、OSD の RSSI dBm
// アラーム）はファームウェア 4.5.1 には無く、現行 Configurator の読み取り
// 実装で確認した範囲に限る（各所に明記）。
//
// 書き込み系コマンド（SET_*、EEPROM_WRITE 等）は意図的に定義しない。
// 唯一の例外が SET_PASSTHROUGH で、名前こそ SET だが FC の設定を書き換える
// コマンドではなく「ESC の 4way パススルーへ移行する」開始合図専用である
// （Betaflight msp.c の mspFcSetPassthroughCommand）。4way 側でも読み取り
// しか行わない（src/core/esc/ 参照）。送信し得るコマンドは下記の
// MspCommand の集合だけである（セッションのテストがこれを検証する）。

export const MspCommand = {
  API_VERSION: 1,
  FC_VARIANT: 2,
  FC_VERSION: 3,
  BOARD_INFO: 4,
  NAME: 10,
  OSD_CONFIG: 84,
  VTX_CONFIG: 88,
  STATUS: 101,
  RC_TUNING: 111,
  PID: 112,
  PIDNAMES: 117,
  VTXTABLE_BAND: 137,
  VTXTABLE_POWERLEVEL: 138,
  STATUS_EX: 150,
  SET_PASSTHROUGH: 245,
} as const;

/** ログ表示用に主要コマンドの名前を引く。未知の ID は `MSP_<id>`。 */
export function commandName(code: number): string {
  for (const [name, value] of Object.entries(MspCommand)) {
    if (value === code) return `MSP_${name}`;
  }
  return `MSP_${code}`;
}

/** ペイロード読み取り用の小さなカーソル。範囲外は例外。 */
export class PayloadReader {
  private pos = 0;
  constructor(private readonly data: Uint8Array) {}
  get remaining(): number {
    return this.data.length - this.pos;
  }
  u8(): number {
    if (this.remaining < 1) throw new Error('MSP ペイロードが短すぎます (u8)');
    return this.data[this.pos++];
  }
  u16(): number {
    if (this.remaining < 2) throw new Error('MSP ペイロードが短すぎます (u16)');
    const v = this.data[this.pos] | (this.data[this.pos + 1] << 8);
    this.pos += 2;
    return v;
  }
  u32(): number {
    if (this.remaining < 4) throw new Error('MSP ペイロードが短すぎます (u32)');
    const v =
      (this.data[this.pos] |
        (this.data[this.pos + 1] << 8) |
        (this.data[this.pos + 2] << 16) |
        (this.data[this.pos + 3] << 24)) >>>
      0;
    this.pos += 4;
    return v;
  }
  /** 符号付き 16bit。OSD の RSSI dBm アラーム (API 1.47) 用。 */
  i16(): number {
    const v = this.u16();
    return v >= 0x8000 ? v - 0x10000 : v;
  }
  bytes(n: number): Uint8Array {
    if (this.remaining < n) throw new Error('MSP ペイロードが短すぎます (bytes)');
    const out = this.data.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
  /** 固定長 ASCII（NUL 終端ではない）。 */
  fixedText(n: number): string {
    return ascii(this.bytes(n));
  }
  /** u8 長さ接頭辞つき文字列（BOARD_INFO の getText 形式）。 */
  lengthText(): string {
    const len = this.u8();
    return ascii(this.bytes(len));
  }
  restText(): string {
    return ascii(this.bytes(this.remaining));
  }
}

function ascii(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += String.fromCharCode(b);
  return out;
}

// ---- MSP_API_VERSION (1) ----
// レイアウト: protocolVersion:u8, apiVersionMajor:u8, apiVersionMinor:u8
export interface ApiVersion {
  protocolVersion: number;
  major: number;
  minor: number;
  /** "1.46.0" 形式（3 番目は常に 0 — 公式ツールの表記に合わせる）。 */
  text: string;
}

export function parseApiVersion(payload: Uint8Array): ApiVersion {
  const r = new PayloadReader(payload);
  const protocolVersion = r.u8();
  const major = r.u8();
  const minor = r.u8();
  return { protocolVersion, major, minor, text: `${major}.${minor}.0` };
}

// ---- MSP_FC_VARIANT (2) ----
// レイアウト: 4 バイト ASCII（Betaflight は "BTFL"）
export function parseFcVariant(payload: Uint8Array): string {
  return new PayloadReader(payload).fixedText(4);
}

// ---- MSP_FC_VERSION (3) ----
// レイアウト: major:u8。major < 10 なら minor:u8, patch:u8 が続く。
// major >= 10（クラウドビルド表記）の場合は u16 を読み捨て、
// 続く長さ接頭辞テキストがバージョン文字列。
export function parseFcVersion(payload: Uint8Array): string {
  const r = new PayloadReader(payload);
  const major = r.u8();
  if (major < 10) {
    return `${major}.${r.u8()}.${r.u8()}`;
  }
  r.u16();
  return r.lengthText();
}

// ---- MSP_BOARD_INFO (4) ----
// レイアウト: boardIdentifier:char[4], boardVersion:u16,
// boardType:u8 (0 = FC、2 = MAX7456 OSD 内蔵 FC。ファームウェア msp.c で確認),
// targetCapabilities:u8, targetName/boardName/manufacturerId: 長さ接頭辞テキスト,
// signature:u8[32], mcuTypeId:u8,
// 以降は API バージョンで追加された任意フィールド（残バイト数で判定する）:
// configurationState:u8 (API 1.42+), sampleRateHz:u16 + configurationProblems:u32 (API 1.43+)
export interface BoardInfo {
  boardIdentifier: string;
  boardVersion: number;
  boardType: number;
  targetCapabilities: number;
  targetName: string;
  boardName: string;
  manufacturerId: string;
  signature: Uint8Array;
  mcuTypeId: number;
  configurationState?: number;
  sampleRateHz?: number;
  configurationProblems?: number;
}

/** BOARD_INFO の targetCapabilities ビットの意味（ファームウェア msp.c で確認）。 */
export function describeTargetCapabilities(bits: number): string[] {
  const out: string[] = [];
  if (bits & (1 << 0)) out.push('VCP');
  if (bits & (1 << 1)) out.push('SoftSerial');
  if (bits & (1 << 3)) out.push('Flash ブートローダ');
  if (bits & (1 << 6)) out.push('RX バインド対応');
  return out;
}

export function parseBoardInfo(payload: Uint8Array): BoardInfo {
  const r = new PayloadReader(payload);
  const info: BoardInfo = {
    boardIdentifier: r.fixedText(4),
    boardVersion: r.u16(),
    boardType: r.u8(),
    targetCapabilities: r.u8(),
    targetName: r.lengthText(),
    boardName: r.lengthText(),
    manufacturerId: r.lengthText(),
    signature: new Uint8Array(r.bytes(32)),
    mcuTypeId: r.u8(),
  };
  if (r.remaining >= 1) info.configurationState = r.u8();
  if (r.remaining >= 6) {
    info.sampleRateHz = r.u16();
    info.configurationProblems = r.u32();
  }
  return info;
}

// ---- MSP_NAME (10) ----
// レイアウト: ペイロード全体がそのまま ASCII 文字列（接頭辞・終端なし）。未設定なら空。
export function parseCraftName(payload: Uint8Array): string {
  return new PayloadReader(payload).restText();
}

// ---- MSP_STATUS (101) / MSP_STATUS_EX (150) ----
// 共通部: cycleTime:u16, i2cError:u16, activeSensors:u16, mode:u32, profile:u8
// 続いて両コマンド共通で cpuLoad（平均システム負荷 %）:u16 が来る。
// EX では numProfiles:u8 + rateProfile:u8、非 EX では gyroCycleTime:u16(ダミー)。
// 以降も両コマンド共通: flightModeFlags: u8 個数 + そのバイト列,
// armingDisableCount:u8, armingDisableFlags:u32, configStateFlag:u8,
// cpuTemp:u16 (API 1.46+、単位は °C 整数 — ファームウェア msp.c の
// getCoreTemperatureCelsius() を直接書いていることを確認),
// numberOfRateProfiles:u8 (API 1.47+),
// numberOfBatteryProfiles:u8 + batteryProfile:u8 (API 1.48+)
// parseStatus は共通部のみを読む（残りは表示に使わない）。
export interface FcStatus {
  cycleTime: number;
  i2cError: number;
  activeSensors: number;
  mode: number;
  profile: number;
  cpuLoad?: number;
  numProfiles?: number;
  rateProfile?: number;
  armingDisableFlags?: number;
  cpuTemp?: number;
}

function parseStatusCommon(r: PayloadReader): FcStatus {
  return {
    cycleTime: r.u16(),
    i2cError: r.u16(),
    activeSensors: r.u16(),
    mode: r.u32(),
    profile: r.u8(),
  };
}

export function parseStatus(payload: Uint8Array): FcStatus {
  return parseStatusCommon(new PayloadReader(payload));
}

export function parseStatusEx(payload: Uint8Array): FcStatus {
  const r = new PayloadReader(payload);
  const status = parseStatusCommon(r);
  status.cpuLoad = r.u16();
  status.numProfiles = r.u8();
  status.rateProfile = r.u8();
  const flagBytes = r.u8();
  r.bytes(flagBytes);
  r.u8(); // armingDisableCount（個数自体は表示に使わない）
  status.armingDisableFlags = r.u32();
  r.u8(); // configStateFlag
  if (r.remaining >= 2) status.cpuTemp = r.u16();
  // API 1.47/1.48 の末尾フィールドは表示に使わないため読み捨てのみ
  return status;
}

// ============================================================
// 第 2 スライス: PID / Rates / OSD / VTX（すべて読み取り専用）
// ============================================================

/** API バージョンが major.minor 以上かどうか。 */
export function apiAtLeast(api: { major: number; minor: number }, major: number, minor: number): boolean {
  return api.major > major || (api.major === major && api.minor >= minor);
}

// ---- MSP_PID (112) / MSP_PIDNAMES (117) ----
// レイアウト（ファームウェア msp.c、4.1.1 / 4.5.1 とも同一）:
//   PID_ITEM_COUNT × { P:u8, I:u8, D:u8 }
// 項目数はファームウェア世代で変わる（現行 4.5.1 の flight/pid.h pidIndex_e:
// ROLL, PITCH, YAW, LEVEL, MAG の 5 項目）。ペイロード長 / 3 で項目数を決める。
// 項目名は MSP_PIDNAMES が ';' 区切りで同じ順序に返すのでそれを正とする。
// PIDNAMES が取れない場合のフォールバック名（pidIndex_e の先頭 3 軸は
// 全世代で ROLL / PITCH / YAW の順で安定している）。
export interface PidEntry {
  index: number;
  p: number;
  i: number;
  d: number;
}

export function parsePid(payload: Uint8Array): PidEntry[] {
  if (payload.length % 3 !== 0) {
    throw new Error(`MSP_PID のペイロード長が 3 の倍数ではありません: ${payload.length}`);
  }
  const r = new PayloadReader(payload);
  const entries: PidEntry[] = [];
  while (r.remaining >= 3) {
    entries.push({ index: entries.length, p: r.u8(), i: r.u8(), d: r.u8() });
  }
  return entries;
}

export function parsePidNames(payload: Uint8Array): string[] {
  return new PayloadReader(payload)
    .restText()
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

const PID_FALLBACK_NAMES = ['ROLL', 'PITCH', 'YAW'];

/** PID 項目の表示名。名前表があればそれ、無ければ先頭 3 軸のみ既知名。 */
export function pidEntryName(index: number, names: string[] | null): string {
  if (names && names[index]) return names[index];
  return PID_FALLBACK_NAMES[index] ?? `#${index}`;
}

// ---- MSP_RC_TUNING (111) ----
// レイアウト（ファームウェア msp.c を 4.1.1 = API 1.42 と 4.5.1 = API 1.46 で照合。
// 両世代で先頭部の書き出し順は同一）:
//   rcRates[ROLL]:u8, rcExpo[ROLL]:u8,
//   rates[ROLL]:u8, rates[PITCH]:u8, rates[YAW]:u8,
//   dynThrSlot:u8  … API < 1.45 では dynThrPID の実値。API >= 1.45 では
//                      ファームウェアが 0 を書くプレースホルダ（元 tpa_rate。
//                      TPA は PID プロファイル側へ移動した）
//   thrMid8:u8, thrExpo8:u8,
//   tpaBreakpointSlot:u16 … 同上（API < 1.45 では実値、>= 1.45 では 0）
//   rcExpo[YAW]:u8, rcRates[YAW]:u8, rcRates[PITCH]:u8, rcExpo[PITCH]:u8,
//   -- API >= 1.41: throttleLimitType:u8, throttleLimitPercent:u8
//   -- API >= 1.42: rateLimit[ROLL]:u16, rateLimit[PITCH]:u16, rateLimit[YAW]:u16
//   -- API >= 1.43: ratesType:u8
//   -- API >= 1.47: throttleHover:u8（ファームウェア 4.5.1 には無い。
//                      現行 Configurator の読み取り実装でのみ確認）
// rcRates / rcExpo / thrMid8 / thrExpo8 / dynThrPID / throttleHover は
// /100 スケール。rates[] はレートタイプ依存の生値。
// API < 1.41 は先頭部自体が異なる（旧世代は Roll/Pitch 共通レート）ため
// 未対応とし、生ペイロードのまま返す（supported: false）。
export type RatesType = 'BETAFLIGHT' | 'RACEFLIGHT' | 'KISS' | 'ACTUAL' | 'QUICKRATES';
const RATES_TYPES: RatesType[] = ['BETAFLIGHT', 'RACEFLIGHT', 'KISS', 'ACTUAL', 'QUICKRATES'];

export type ThrottleLimitType = 'OFF' | 'SCALE' | 'CLIP';
const THROTTLE_LIMIT_TYPES: ThrottleLimitType[] = ['OFF', 'SCALE', 'CLIP'];

export interface RcTuning {
  supported: boolean;
  /** 未対応世代のときの生ペイロード長（内容は解釈しない）。 */
  rawLength?: number;
  /** [ROLL, PITCH, YAW]。/100 スケール済み。 */
  rcRates?: [number, number, number];
  rcExpos?: [number, number, number];
  /** [ROLL, PITCH, YAW] の生値（レートタイプ依存）。 */
  rates?: [number, number, number];
  /** API < 1.45 のみ実値（/100 スケール済み）。>= 1.45 では undefined。 */
  dynThrPid?: number;
  dynThrBreakpoint?: number;
  thrMid?: number;
  thrExpo?: number;
  throttleLimitType?: ThrottleLimitType;
  throttleLimitPercent?: number;
  /** API 1.42+。[ROLL, PITCH, YAW]、0 = 無効。 */
  rateLimits?: [number, number, number];
  /** API 1.43+。 */
  ratesType?: RatesType;
  /** API 1.47+（Configurator でのみ確認）。/100 スケール済み。 */
  throttleHover?: number;
}

export function parseRcTuning(payload: Uint8Array, api: { major: number; minor: number }): RcTuning {
  if (!apiAtLeast(api, 1, 41)) {
    return { supported: false, rawLength: payload.length };
  }
  const r = new PayloadReader(payload);
  const rcRateRoll = r.u8() / 100;
  const rcExpoRoll = r.u8() / 100;
  const rates: [number, number, number] = [r.u8(), r.u8(), r.u8()];
  const dynThrSlot = r.u8();
  const thrMid = r.u8() / 100;
  const thrExpo = r.u8() / 100;
  const tpaBreakpointSlot = r.u16();
  const rcExpoYaw = r.u8() / 100;
  const rcRateYaw = r.u8() / 100;
  const rcRatePitch = r.u8() / 100;
  const rcExpoPitch = r.u8() / 100;

  const tuning: RcTuning = {
    supported: true,
    rcRates: [rcRateRoll, rcRatePitch, rcRateYaw],
    rcExpos: [rcExpoRoll, rcExpoPitch, rcExpoYaw],
    rates,
    thrMid,
    thrExpo,
  };
  // API < 1.45 ではこの 2 スロットが実値（dynThrPID / tpa_breakpoint）。
  // >= 1.45 ではファームウェアが 0 を書くため値として採用しない。
  if (!apiAtLeast(api, 1, 45)) {
    tuning.dynThrPid = dynThrSlot / 100;
    tuning.dynThrBreakpoint = tpaBreakpointSlot;
  }

  if (apiAtLeast(api, 1, 41) && r.remaining >= 2) {
    const type = r.u8();
    tuning.throttleLimitType = THROTTLE_LIMIT_TYPES[type];
    tuning.throttleLimitPercent = r.u8();
  }
  if (apiAtLeast(api, 1, 42) && r.remaining >= 6) {
    tuning.rateLimits = [r.u16(), r.u16(), r.u16()];
  }
  if (apiAtLeast(api, 1, 43) && r.remaining >= 1) {
    tuning.ratesType = RATES_TYPES[r.u8()];
  }
  if (apiAtLeast(api, 1, 47) && r.remaining >= 1) {
    tuning.throttleHover = r.u8() / 100;
  }
  return tuning;
}

// ---- MSP_OSD_CONFIG (84) ----
// レイアウト（ファームウェア msp.c を 4.1.1 / 4.5.1 で照合。要素数・統計数・
// 警告数はペイロード内に個数として埋め込まれるため自己記述的）:
//   flags:u8 (bit0 OSD 機能, bit3 FrSkyOSD ハードウェア [4.5.1],
//             bit4 MAX7456 ハードウェア, bit5 デバイス検出, bit6 MSP デバイス [4.5.1])
//   flags の bit0 が無い / ペイロードがここで終わる場合は残りは存在しない。
//   videoSystem:u8 (0 AUTO, 1 PAL, 2 NTSC, 3 HD)
//   units:u8 (0 IMPERIAL, 1 METRIC, 2 BRITISH — common/unit.h)
//   rssiAlarm:u8, capAlarm:u16, obsolete:u8(0固定),
//   itemCount:u8, altAlarm:u16,
//   itemCount × itemPos:u16,
//   statCount:u8, statCount × statState:u8,
//   timerCount:u8, timerCount × timer:u16,
//   enabledWarningsLow:u16（旧互換用。内容は後の u32 と重複する）,
//   warningCount:u8, enabledWarnings:u32,
//   以降は残バイト数で判定する任意部:
//   profileCount:u8, selectedProfileRaw:u8（ワイヤ上は 1 起点）,
//   overlayRadioMode:u8,
//   cameraFrameWidth:u8, cameraFrameHeight:u8（API >= 1.43、msp.c コメント）,
//   linkQualityAlarm:u16（API >= 1.46、msp.c コメント）,
//   rssiDbmAlarm:i16（API >= 1.47。Configurator でのみ確認）
// 位置エンコーディング（osd/osd.h）:
//   x = (pos & 0x1F) | ((pos & 0x0400) >> 5)   … bit10 は HD 用 X 拡張
//   y = (pos >> 5) & 0x1F
//   プロファイル p（0 起点）の可視ビット = bit (11 + p)
//   variant = bits 14-15
export interface OsdPosition {
  index: number;
  raw: number;
  x: number;
  y: number;
  /** プロファイル 0 起点での可視フラグ（プロファイル数分）。 */
  visibleInProfiles: boolean[];
  variant: number;
}

export function decodeOsdPosition(index: number, raw: number, profileCount = 3): OsdPosition {
  const x = (raw & 0x1f) | ((raw & 0x0400) >> 5);
  const y = (raw >> 5) & 0x1f;
  const visibleInProfiles: boolean[] = [];
  for (let p = 0; p < profileCount; p++) {
    visibleInProfiles.push((raw & (1 << (11 + p))) !== 0);
  }
  return { index, raw, x, y, visibleInProfiles, variant: (raw >> 14) & 0x3 };
}

export interface OsdTimer {
  source: number;
  sourceName: string;
  precision: number;
  precisionName: string;
  /** アラーム（分）。 */
  alarm: number;
}

const OSD_TIMER_SOURCES = ['ON', 'TOTAL_ARMED', 'LAST_ARMED', 'ON_OR_ARMED'];
const OSD_TIMER_PRECISIONS = ['SECOND', 'HUNDREDTHS', 'TENTHS'];

export function decodeOsdTimer(raw: number): OsdTimer {
  const source = raw & 0xf;
  const precision = (raw >> 4) & 0xf;
  return {
    source,
    sourceName: OSD_TIMER_SOURCES[source] ?? `#${source}`,
    precision,
    precisionName: OSD_TIMER_PRECISIONS[precision] ?? `#${precision}`,
    alarm: (raw >> 8) & 0xff,
  };
}

export interface OsdConfig {
  flags: number;
  osdFeature: boolean;
  frskyOsdHardware: boolean;
  max7456Hardware: boolean;
  deviceDetected: boolean;
  mspDevice: boolean;
  videoSystem?: number;
  videoSystemName?: string;
  units?: number;
  unitsName?: string;
  rssiAlarm?: number;
  capAlarm?: number;
  altAlarm?: number;
  items: OsdPosition[];
  /** 統計項目の表示状態（index → 0/1）。 */
  statStates: number[];
  timers: OsdTimer[];
  enabledWarnings: number;
  warningCount: number;
  profileCount?: number;
  /** 0 起点に直した選択中プロファイル。 */
  selectedProfile?: number;
  overlayRadioMode?: number;
  cameraFrameWidth?: number;
  cameraFrameHeight?: number;
  linkQualityAlarm?: number;
  rssiDbmAlarm?: number;
}

const VIDEO_SYSTEMS = ['AUTO', 'PAL', 'NTSC', 'HD'];
const OSD_UNITS = ['IMPERIAL', 'METRIC', 'BRITISH'];

/** グリッド寸法（列×行）。PAL/NTSC は SD、HD は osd.h の OSD_HD_COLS/ROWS。 */
export const OSD_GRID_SIZES: Record<number, { cols: number; rows: number }> = {
  1: { cols: 30, rows: 16 }, // PAL
  2: { cols: 30, rows: 13 }, // NTSC
  3: { cols: 53, rows: 20 }, // HD
};

export function parseOsdConfig(payload: Uint8Array): OsdConfig {
  const r = new PayloadReader(payload);
  const flags = r.u8();
  const config: OsdConfig = {
    flags,
    osdFeature: (flags & (1 << 0)) !== 0,
    frskyOsdHardware: (flags & (1 << 3)) !== 0,
    max7456Hardware: (flags & (1 << 4)) !== 0,
    deviceDetected: (flags & (1 << 5)) !== 0,
    mspDevice: (flags & (1 << 6)) !== 0,
    items: [],
    statStates: [],
    timers: [],
    enabledWarnings: 0,
    warningCount: 0,
  };
  if (r.remaining < 1) return config;
  const videoSystem = r.u8();
  config.videoSystem = videoSystem;
  config.videoSystemName = VIDEO_SYSTEMS[videoSystem] ?? `#${videoSystem}`;
  // OSD 機能が無いビルドではここまでしか送られない（msp.c の分岐）。
  if (!config.osdFeature || r.remaining < 1) return config;

  config.units = r.u8();
  config.unitsName = OSD_UNITS[config.units] ?? `#${config.units}`;
  config.rssiAlarm = r.u8();
  config.capAlarm = r.u16();
  r.u8(); // 旧タイマアラーム枠（0 固定、OSD_ITEM_COUNT の置き場として再利用された）
  const itemCount = r.u8();
  config.altAlarm = r.u16();
  for (let i = 0; i < itemCount; i++) {
    config.items.push(decodeOsdPosition(i, r.u16()));
  }
  const statCount = r.u8();
  for (let i = 0; i < statCount; i++) config.statStates.push(r.u8());
  const timerCount = r.u8();
  for (let i = 0; i < timerCount; i++) config.timers.push(decodeOsdTimer(r.u16()));
  r.u16(); // enabledWarnings の下位 16bit（旧互換）。正は次の u32。
  config.warningCount = r.u8();
  config.enabledWarnings = r.u32();

  if (r.remaining >= 3) {
    config.profileCount = r.u8();
    // ワイヤ上は 1 起点（プロファイル無しビルドでも 1 が送られる）。
    config.selectedProfile = Math.max(0, r.u8() - 1);
    config.overlayRadioMode = r.u8();
  }
  if (r.remaining >= 2) {
    config.cameraFrameWidth = r.u8();
    config.cameraFrameHeight = r.u8();
  }
  if (r.remaining >= 2) {
    config.linkQualityAlarm = r.u16();
  }
  if (r.remaining >= 2) {
    config.rssiDbmAlarm = r.i16();
  }
  return config;
}

// OSD 要素名テーブル。出典: ファームウェア src/main/osd/osd.h の
// osd_items_e の宣言順（Betaflight 4.5.1、OSD_ITEM_COUNT = 80）。
// 古い/新しいファームウェアでは項目数・並びが変わり得るため、
// テーブルの範囲外のインデックスは `#n` と表示する。
export const OSD_ITEM_NAMES: string[] = [
  'RSSI_VALUE', 'MAIN_BATT_VOLTAGE', 'CROSSHAIRS', 'ARTIFICIAL_HORIZON',
  'HORIZON_SIDEBARS', 'ITEM_TIMER_1', 'ITEM_TIMER_2', 'FLYMODE',
  'CRAFT_NAME', 'THROTTLE_POS', 'VTX_CHANNEL', 'CURRENT_DRAW',
  'MAH_DRAWN', 'GPS_SPEED', 'GPS_SATS', 'ALTITUDE',
  'ROLL_PIDS', 'PITCH_PIDS', 'YAW_PIDS', 'POWER',
  'PIDRATE_PROFILE', 'WARNINGS', 'AVG_CELL_VOLTAGE', 'GPS_LON',
  'GPS_LAT', 'DEBUG', 'PITCH_ANGLE', 'ROLL_ANGLE',
  'MAIN_BATT_USAGE', 'DISARMED', 'HOME_DIR', 'HOME_DIST',
  'NUMERICAL_HEADING', 'NUMERICAL_VARIO', 'COMPASS_BAR', 'ESC_TMP',
  'ESC_RPM', 'REMAINING_TIME_ESTIMATE', 'RTC_DATETIME', 'ADJUSTMENT_RANGE',
  'CORE_TEMPERATURE', 'ANTI_GRAVITY', 'G_FORCE', 'MOTOR_DIAG',
  'LOG_STATUS', 'FLIP_ARROW', 'LINK_QUALITY', 'FLIGHT_DIST',
  'STICK_OVERLAY_LEFT', 'STICK_OVERLAY_RIGHT', 'PILOT_NAME', 'ESC_RPM_FREQ',
  'RATE_PROFILE_NAME', 'PID_PROFILE_NAME', 'PROFILE_NAME', 'RSSI_DBM_VALUE',
  'RC_CHANNELS', 'CAMERA_FRAME', 'EFFICIENCY', 'TOTAL_FLIGHTS',
  'UP_DOWN_REFERENCE', 'TX_UPLINK_POWER', 'WATT_HOURS_DRAWN', 'AUX_VALUE',
  'READY_MODE', 'RSNR_VALUE', 'SYS_GOGGLE_VOLTAGE', 'SYS_VTX_VOLTAGE',
  'SYS_BITRATE', 'SYS_DELAY', 'SYS_DISTANCE', 'SYS_LQ',
  'SYS_GOGGLE_DVR', 'SYS_VTX_DVR', 'SYS_WARNINGS', 'SYS_VTX_TEMP',
  'SYS_FAN_SPEED', 'GPS_LAP_TIME_CURRENT', 'GPS_LAP_TIME_PREVIOUS', 'GPS_LAP_TIME_BEST3',
];

export function osdItemName(index: number): string {
  return OSD_ITEM_NAMES[index] ?? `#${index}`;
}

// OSD 統計項目名。出典: osd.h の osd_stats_e の宣言順（4.5.1、31 項目）。
export const OSD_STAT_NAMES: string[] = [
  'RTC_DATE_TIME', 'TIMER_1', 'TIMER_2', 'MAX_SPEED',
  'MAX_DISTANCE', 'MIN_BATTERY', 'END_BATTERY', 'BATTERY',
  'MIN_RSSI', 'MAX_CURRENT', 'USED_MAH', 'MAX_ALTITUDE',
  'BLACKBOX', 'BLACKBOX_NUMBER', 'MAX_G_FORCE', 'MAX_ESC_TEMP',
  'MAX_ESC_RPM', 'MIN_LINK_QUALITY', 'FLIGHT_DISTANCE', 'MAX_FFT',
  'TOTAL_FLIGHTS', 'TOTAL_TIME', 'TOTAL_DIST', 'MIN_RSSI_DBM',
  'WATT_HOURS_DRAWN', 'MIN_RSNR', 'BEST_3_CONSEC_LAPS', 'BEST_LAP',
  'FULL_THROTTLE_TIME', 'FULL_THROTTLE_COUNTER', 'AVG_THROTTLE',
];

export function osdStatName(index: number): string {
  return OSD_STAT_NAMES[index] ?? `#${index}`;
}

// OSD 警告名。出典: osd.h の osdWarningsFlags_e のビット順（4.5.1、19 項目）。
export const OSD_WARNING_NAMES: string[] = [
  'ARMING_DISABLE', 'BATTERY_NOT_FULL', 'BATTERY_WARNING', 'BATTERY_CRITICAL',
  'VISUAL_BEEPER', 'CRASH_FLIP', 'ESC_FAIL', 'CORE_TEMPERATURE',
  'RC_SMOOTHING', 'FAIL_SAFE', 'LAUNCH_CONTROL', 'GPS_RESCUE_UNAVAILABLE',
  'GPS_RESCUE_DISABLED', 'RSSI', 'LINK_QUALITY', 'RSSI_DBM',
  'OVER_CAP', 'RSNR', 'LOAD',
];

export function osdWarningName(bit: number): string {
  return OSD_WARNING_NAMES[bit] ?? `#${bit}`;
}

/** enabledWarnings のビット列から有効な警告名を列挙する。 */
export function enabledWarningNames(enabledWarnings: number): string[] {
  const out: string[] = [];
  for (let bit = 0; bit < 32; bit++) {
    if (enabledWarnings & (1 << bit)) out.push(osdWarningName(bit));
  }
  return out;
}

// ---- MSP_VTX_CONFIG (88) ----
// レイアウト（ファームウェア msp.c、4.5.1 で照合）:
//   vtxType:u8（drivers/vtx_common.h の vtxDevType_e:
//     0 UNSUPPORTED, 1 RTC6705, 3 SMARTAUDIO, 4 TRAMP, 5 MSP, 0xFF UNKNOWN）
//   band:u8, channel:u8（保存値は 0 起点。VTXTABLE 要求時は +1 する）
//   power:u8（パワーレベルの 0 起点インデックス）, pitMode:u8 (0/1),
//   frequency:u16 (MHz), deviceReady:u8, lowPowerDisarm:u8,
//   -- API >= 1.42（msp.c コメント）:
//   pitModeFrequency:u16, tableAvailable:u8 (0/1),
//   tableBands:u8, tableChannels:u8, tablePowerLevels:u8
export interface VtxConfig {
  deviceType: number;
  deviceTypeName: string;
  band: number;
  channel: number;
  power: number;
  pitMode: boolean;
  frequency: number;
  deviceReady: boolean;
  lowPowerDisarm: number;
  pitModeFrequency?: number;
  tableAvailable?: boolean;
  tableBands?: number;
  tableChannels?: number;
  tablePowerLevels?: number;
}

const VTX_DEVICE_TYPES: Record<number, string> = {
  0: 'UNSUPPORTED',
  1: 'RTC6705',
  3: 'SMARTAUDIO',
  4: 'TRAMP',
  5: 'MSP',
  0xff: 'UNKNOWN',
};

export function parseVtxConfig(payload: Uint8Array): VtxConfig {
  const r = new PayloadReader(payload);
  const deviceType = r.u8();
  const config: VtxConfig = {
    deviceType,
    deviceTypeName: VTX_DEVICE_TYPES[deviceType] ?? `#${deviceType}`,
    band: r.u8(),
    channel: r.u8(),
    power: r.u8(),
    pitMode: r.u8() !== 0,
    frequency: r.u16(),
    deviceReady: r.u8() !== 0,
    lowPowerDisarm: r.u8(),
  };
  if (r.remaining >= 6) {
    config.pitModeFrequency = r.u16();
    config.tableAvailable = r.u8() !== 0;
    config.tableBands = r.u8();
    config.tableChannels = r.u8();
    config.tablePowerLevels = r.u8();
  }
  return config;
}

// ---- MSP_VTXTABLE_BAND (137) ----
// 要求ペイロード: band:u8（1 起点）。
// 応答（ファームウェア msp.c、4.5.1 で照合）:
//   band:u8, nameLength:u8, name:char[nameLength]（NUL/空白パディングあり得る）,
//   letter:u8 (ASCII), isFactoryBand:u8,
//   channelCount:u8, channelCount × frequency:u16 (MHz)
export interface VtxTableBand {
  band: number;
  name: string;
  letter: string;
  isFactoryBand: boolean;
  frequencies: number[];
}

function trimTableText(text: string): string {
  return text.replace(/[\0 ]+$/u, '').trim();
}

export function parseVtxTableBand(payload: Uint8Array): VtxTableBand {
  const r = new PayloadReader(payload);
  const band = r.u8();
  const nameLength = r.u8();
  const name = trimTableText(r.fixedText(nameLength));
  const letter = String.fromCharCode(r.u8());
  const isFactoryBand = r.u8() !== 0;
  const channelCount = r.u8();
  const frequencies: number[] = [];
  for (let i = 0; i < channelCount; i++) frequencies.push(r.u16());
  return { band, name, letter, isFactoryBand, frequencies };
}

// ---- MSP_VTXTABLE_POWERLEVEL (138) ----
// 要求ペイロード: level:u8（1 起点）。
// 応答（ファームウェア msp.c、4.5.1 で照合）:
//   level:u8, value:u16 (mW), labelLength:u8, label:char[labelLength]
export interface VtxTablePowerLevel {
  level: number;
  valueMw: number;
  label: string;
}

export function parseVtxTablePowerLevel(payload: Uint8Array): VtxTablePowerLevel {
  const r = new PayloadReader(payload);
  const level = r.u8();
  const valueMw = r.u16();
  const labelLength = r.u8();
  const label = trimTableText(r.fixedText(labelLength));
  return { level, valueMw, label };
}
