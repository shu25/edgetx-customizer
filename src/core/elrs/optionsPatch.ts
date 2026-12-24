// ExpressLRS (ESP 系 Unified 機) ファームウェア .bin 内の設定ブロックの
// 特定と、options JSON のインプレースパッチ（純粋関数）。
//
// 格納形式（一次資料と実物で実確認、詳細は docs/PHASE10_ELRS.md）:
// - ファームウェアは起動時に「アプリイメージの直後」のフラッシュ領域から
//   設定を読む（ExpressLRS 本体 `src/lib/OPTIONS/options.cpp` の options_init():
//   EspFlashStream の基点 = baseAddr + ESP.getSketchSize()）。
//   レイアウトは同 `options.h` の定数どおり:
//     product_name 128 バイト / device_name 16 バイト /
//     options JSON 512 バイト / hardware JSON 2048 バイト（合計 2704 バイト）
//   options JSON の読み取り位置は options.cpp の optionConfigOffset = 128 + 16。
// - 公式リリース .bin（artifactory 経由で配布）はこの 2704 バイトブロックを
//   既に末尾に持つ。実測 (2026-11-11、v4.1.0 の全 36 バイナリ): イメージ終端
//   （下記ウォークで算出）の直後から product="Unified"、options JSON、
//   hardware 領域（Unified では全 0）が並び、ファイル末尾までちょうど 2704 バイト。
// - イメージ終端の算出は公式 Web Flasher `src/js/configure.js` の
//   #findFirmwareEnd と同一手順:
//     ESP32 系: 24 バイトヘッダからセグメントを辿り、16 バイト整列 + 32
//               （イメージ末尾に付加された SHA-256 ハッシュ分）
//     ESP8285 : 0x1000 にアプリイメージがあり、8 バイトヘッダから辿り 16 バイト整列
// - ターゲット名は options.cpp の target_name[] = "\xBE\xEF\xCA\xFE" + TARGET_NAME
//   としてイメージ内に埋め込まれ、実測では全バイナリでちょうど 1 回だけ出現した。
//   末尾の _TX / _RX で種別、名前中の ESP32* / ESP8285 でプラットフォームを照合する。
//
// 特定は「両プラットフォーム解釈を試し、構造検証（名前領域の NUL パディング、
// options JSON のパース可否と後続ゼロ埋め、hardware 領域の形状、ターゲット名
// とのプラットフォーム整合）を通過した解釈がちょうど 1 つ」の場合のみ成立。
// 推測オフセットは使わない。決まらなければ理由つきで拒否する。
//
// ドメイン（FCC / LBT 等の規制領域）はファームファイルの選択自体で決まる
// （配布 zip の FCC/ / LBT/ ディレクトリ。公式 binary_configurator.py の
// --lbt もファイル選択である）。そのため options の "domain" は保持専用とし、
// このモジュールでは決して書き換えない（2.4GHz 帯ビルドでは両地域とも 0）。

import { findAllOccurrences, bytesEqual } from '../firmware/splashPatch';

export const ELRS_PRODUCT_NAME_SIZE = 128;
export const ELRS_DEVICE_NAME_SIZE = 16;
export const ELRS_OPTIONS_SIZE = 512;
export const ELRS_HARDWARE_SIZE = 2048;
/** 設定ブロック全体 = 128 + 16 + 512 + 2048。 */
export const ELRS_CONFIG_BLOCK_SIZE =
  ELRS_PRODUCT_NAME_SIZE + ELRS_DEVICE_NAME_SIZE + ELRS_OPTIONS_SIZE + ELRS_HARDWARE_SIZE;
/** options JSON のブロック内オフセット（= 128 + 16、options.cpp の optionConfigOffset）。 */
export const ELRS_OPTIONS_OFFSET_IN_BLOCK = ELRS_PRODUCT_NAME_SIZE + ELRS_DEVICE_NAME_SIZE;

/** target_name[] のマジック（options.cpp: "\xBE\xEF\xCA\xFE" + TARGET_NAME）。 */
export const ELRS_TARGET_MAGIC: Uint8Array = new Uint8Array([0xbe, 0xef, 0xca, 0xfe]);

export type ElrsPlatform = 'esp32' | 'esp8285';
export type ElrsDeviceType = 'TX' | 'RX';

export interface ElrsOptionsLocation {
  platform: ElrsPlatform;
  /** アプリイメージ終端 = 設定ブロック先頭のオフセット。 */
  firmwareEnd: number;
  /** options JSON 領域先頭のオフセット（firmwareEnd + 144）。 */
  optionsOffset: number;
  productName: string;
  deviceName: string;
  /** イメージ内の target_name（例: "UNIFIED_ESP32_2400_TX"）。 */
  targetName: string;
  deviceType: ElrsDeviceType;
  /** 現在の options JSON 文字列（NUL パディングを除いた部分）。 */
  optionsJson: string;
  /** パース済み options（未知キーもそのまま保持する）。 */
  options: Record<string, unknown>;
}

export type ElrsLocateFailureReason =
  | 'not-found'
  | 'ambiguous'
  | 'invalid-image'
  | 'invalid-payload';

export type ElrsLocateResult =
  | { ok: true; location: ElrsOptionsLocation }
  | { ok: false; reason: ElrsLocateFailureReason; detail: string };

// ---------------------------------------------------------------------------
// ESP イメージの終端算出（公式 Web Flasher #findFirmwareEnd と同一手順）
// ---------------------------------------------------------------------------

function readU32le(bin: Uint8Array, pos: number): number {
  return (
    (bin[pos] | (bin[pos + 1] << 8) | (bin[pos + 2] << 16) | (bin[pos + 3] << 24)) >>> 0
  );
}

/** セグメント列を辿る。辿り切れなければ null（= その解釈は不成立）。 */
function walkSegments(bin: Uint8Array, headerEnd: number, segments: number): number | null {
  if (segments < 1 || segments > 64) return null;
  let pos = headerEnd;
  for (let s = 0; s < segments; s++) {
    if (pos + 8 > bin.length) return null;
    const size = readU32le(bin, pos + 4);
    pos += 8 + size;
    if (pos > bin.length) return null;
  }
  return (pos + 16) & ~15;
}

/** ESP32 / ESP32-C3 / ESP32-S3 イメージの終端（+32 は付加 SHA-256 分）。 */
export function findFirmwareEndEsp32(bin: Uint8Array): number | null {
  if (bin.length < 24 || bin[0] !== 0xe9) return null;
  const end = walkSegments(bin, 24, bin[1]);
  if (end === null) return null;
  return end + 32;
}

/** ESP8285 イメージの終端（アプリは 0x1000 から、ヘッダ 8 バイト）。 */
export function findFirmwareEndEsp8285(bin: Uint8Array): number | null {
  if (bin.length < 0x1008 || bin[0x1000] !== 0xe9) return null;
  return walkSegments(bin, 0x1008, bin[0x1001]);
}

// ---------------------------------------------------------------------------
// 設定ブロックの構造検証
// ---------------------------------------------------------------------------

/** NUL パディングされた ASCII 文字列として読める場合にその文字列を返す。 */
function readPaddedAscii(bin: Uint8Array, offset: number, size: number): string | null {
  let end = offset;
  while (end < offset + size && bin[end] !== 0) end++;
  if (end === offset) return null; // 空文字列は不可
  for (let i = offset; i < end; i++) {
    if (bin[i] < 0x20 || bin[i] > 0x7e) return null;
  }
  for (let i = end; i < offset + size; i++) {
    if (bin[i] !== 0) return null;
  }
  let s = '';
  for (let i = offset; i < end; i++) s += String.fromCharCode(bin[i]);
  return s;
}

interface ValidatedBlock {
  productName: string;
  deviceName: string;
  optionsJson: string;
  options: Record<string, unknown>;
}

/** firmwareEnd 位置にある設定ブロックの構造を検証する。不正なら null。 */
function validateBlock(bin: Uint8Array, firmwareEnd: number): ValidatedBlock | null {
  if (firmwareEnd < 0 || firmwareEnd + ELRS_CONFIG_BLOCK_SIZE > bin.length) return null;
  const productName = readPaddedAscii(bin, firmwareEnd, ELRS_PRODUCT_NAME_SIZE);
  if (productName === null) return null;
  const deviceName = readPaddedAscii(
    bin,
    firmwareEnd + ELRS_PRODUCT_NAME_SIZE,
    ELRS_DEVICE_NAME_SIZE,
  );
  if (deviceName === null) return null;

  const optOff = firmwareEnd + ELRS_OPTIONS_OFFSET_IN_BLOCK;
  let jsonEnd = optOff;
  while (jsonEnd < optOff + ELRS_OPTIONS_SIZE && bin[jsonEnd] !== 0) jsonEnd++;
  if (jsonEnd === optOff) return null;
  for (let i = jsonEnd; i < optOff + ELRS_OPTIONS_SIZE; i++) {
    if (bin[i] !== 0) return null;
  }
  let optionsJson = '';
  for (let i = optOff; i < jsonEnd; i++) {
    if (bin[i] > 0x7f) return null; // JSON は ASCII 範囲のはず（公式生成物は ASCII）
    optionsJson += String.fromCharCode(bin[i]);
  }
  let options: unknown;
  try {
    options = JSON.parse(optionsJson);
  } catch {
    return null;
  }
  if (typeof options !== 'object' || options === null || Array.isArray(options)) return null;

  // hardware 領域: 全 0（Unified の出荷状態）か、'{' で始まる JSON（デバイス別
  // レイアウトが書き込み済み）のどちらかだけを妥当とする。
  const hwOff = optOff + ELRS_OPTIONS_SIZE;
  let allZero = true;
  for (let i = hwOff; i < hwOff + ELRS_HARDWARE_SIZE; i++) {
    if (bin[i] !== 0) {
      allZero = false;
      break;
    }
  }
  if (!allZero && bin[hwOff] !== 0x7b) return null;

  return { productName, deviceName, optionsJson, options: options as Record<string, unknown> };
}

// ---------------------------------------------------------------------------
// ターゲット名
// ---------------------------------------------------------------------------

function extractTargetName(
  bin: Uint8Array,
): { name: string } | { error: string; reason: ElrsLocateFailureReason } {
  const hits = findAllOccurrences(bin, ELRS_TARGET_MAGIC);
  if (hits.length === 0) {
    return { error: 'ターゲット名マーカー (BE EF CA FE) が見つかりません', reason: 'not-found' };
  }
  if (hits.length > 1) {
    return {
      error: `ターゲット名マーカーが ${hits.length} 回現れました（一意に特定できません）`,
      reason: 'ambiguous',
    };
  }
  const start = hits[0] + ELRS_TARGET_MAGIC.length;
  let end = start;
  while (end < bin.length && end - start < 64 && bin[end] !== 0) end++;
  if (end === start || end >= bin.length || bin[end] !== 0) {
    return { error: 'ターゲット名が NUL 終端の文字列として読めません', reason: 'invalid-payload' };
  }
  let name = '';
  for (let i = start; i < end; i++) {
    const c = bin[i];
    const okChar =
      (c >= 0x41 && c <= 0x5a) || (c >= 0x30 && c <= 0x39) || c === 0x5f; // A-Z 0-9 _
    if (!okChar) {
      return { error: 'ターゲット名に想定外の文字が含まれています', reason: 'invalid-payload' };
    }
    name += String.fromCharCode(c);
  }
  return { name };
}

function platformFromTargetName(name: string): ElrsPlatform | null {
  if (name.includes('ESP8285')) return 'esp8285';
  if (name.includes('ESP32')) return 'esp32';
  return null;
}

// ---------------------------------------------------------------------------
// 特定
// ---------------------------------------------------------------------------

/** ファームウェア .bin 内の設定ブロックと options を一意に特定する。 */
export function locateElrsOptions(bin: Uint8Array): ElrsLocateResult {
  const target = extractTargetName(bin);
  if ('error' in target) {
    return { ok: false, reason: target.reason, detail: target.error };
  }
  const targetName = target.name;
  let deviceType: ElrsDeviceType;
  if (targetName.endsWith('_TX')) deviceType = 'TX';
  else if (targetName.endsWith('_RX')) deviceType = 'RX';
  else {
    return {
      ok: false,
      reason: 'invalid-payload',
      detail: `ターゲット名 "${targetName}" の末尾から TX/RX 種別を判定できません`,
    };
  }
  const namePlatform = platformFromTargetName(targetName);
  if (namePlatform === null) {
    return {
      ok: false,
      reason: 'invalid-payload',
      detail: `ターゲット名 "${targetName}" から ESP プラットフォームを判定できません`,
    };
  }

  const candidates: { platform: ElrsPlatform; end: number; block: ValidatedBlock }[] = [];
  const ends: [ElrsPlatform, number | null][] = [
    ['esp32', findFirmwareEndEsp32(bin)],
    ['esp8285', findFirmwareEndEsp8285(bin)],
  ];
  for (const [platform, end] of ends) {
    if (end === null) continue;
    const block = validateBlock(bin, end);
    if (block) candidates.push({ platform, end, block });
  }
  if (candidates.length === 0) {
    return {
      ok: false,
      reason: 'not-found',
      detail:
        '設定ブロックが見つかりません（公式リリース形式の Unified ESP .bin ではない、' +
        'イメージ終端が不正、または options 領域が破損している可能性があります）',
    };
  }
  if (candidates.length > 1) {
    return {
      ok: false,
      reason: 'ambiguous',
      detail: `設定ブロック候補が ${candidates.length} 件あります（一意に特定できません）`,
    };
  }
  const cand = candidates[0];
  if (cand.platform !== namePlatform) {
    return {
      ok: false,
      reason: 'invalid-payload',
      detail:
        `ターゲット名 "${targetName}" のプラットフォーム (${namePlatform}) と、` +
        `設定ブロックの位置から判定したプラットフォーム (${cand.platform}) が一致しません`,
    };
  }
  return {
    ok: true,
    location: {
      platform: cand.platform,
      firmwareEnd: cand.end,
      optionsOffset: cand.end + ELRS_OPTIONS_OFFSET_IN_BLOCK,
      productName: cand.block.productName,
      deviceName: cand.block.deviceName,
      targetName,
      deviceType,
      optionsJson: cand.block.optionsJson,
      options: cand.block.options,
    },
  };
}

// ---------------------------------------------------------------------------
// パッチ
// ---------------------------------------------------------------------------

/**
 * options JSON への編集（指定したキーだけを変更する）。
 * キーの意味と書き込み可否はファームウェア `src/lib/OPTIONS/options.cpp` の
 * saveOptions / options_LoadFromFlashOrFile で使われる名前に一致させる。
 * `domain` はファイル選択で決まるため編集対象に含めない（既存値を保持する）。
 */
export interface ElrsOptionEdits {
  /** バインド UID（6 バイト）。null を渡すと uid キーを削除する（バインド解除）。 */
  uid?: number[] | null;
  /** WiFi 自動起動までの秒数（-1 = 自動起動しない）。 */
  wifiOnInterval?: number;
  /** 自宅 WiFi の SSID（最大 32 バイト、UTF-8）。 */
  wifiSsid?: string;
  /** 自宅 WiFi のパスワード（最大 64 バイト、UTF-8）。空文字で wifi-ssid ごと削除。 */
  wifiPassword?: string;
  /** TX: テレメトリ送信間隔 (ms)。 */
  tlmInterval?: number;
  /** TX: ファン最小動作時間 (秒)。 */
  fanRuntime?: number;
  /** TX: 高出力アンロック。 */
  unlockHigherPower?: boolean;
  /** RX: FC 接続用 UART ボーレート。 */
  rcvrUartBaud?: number;
  /** RX: 初回接続時に RF モードを固定する。 */
  lockOnFirstConnection?: boolean;
}

export interface ElrsPatchRequest {
  edits: ElrsOptionEdits;
  /**
   * flash-discriminator の新しい値（1 〜 2^31-1）。
   * 公式ツール（Web Flasher）と同様に毎回新しい値へ更新し、「再書き込みした」
   * ことをデバイス側が検出して旧設定 (LittleFS の options.json) より
   * フラッシュ埋め込み設定を優先させる。呼び出し側が乱数で生成する
   * （テストでは固定値を注入できるよう引数化してある）。
   */
  flashDiscriminator: number;
}

export interface ElrsOptionChange {
  key: string;
  before: unknown;
  after: unknown;
}

export interface ElrsPatchVerification {
  /** パッチ後もファイルサイズが同じ。 */
  sizeUnchanged: boolean;
  /** options 領域の外側が 1 バイトも変わっていない。 */
  outsideIdentical: boolean;
  /** パッチ後に再特定でき、options が意図どおりになっている。 */
  relocateOk: boolean;
}

export interface ElrsPatchResult {
  /** パッチ済みファームウェア全体（入力のコピー。入力自体は変更しない）。 */
  bytes: Uint8Array;
  location: ElrsOptionsLocation;
  /** 変更された options キーの一覧（flash-discriminator を含む）。 */
  changes: ElrsOptionChange[];
  verification: ElrsPatchVerification;
}

function assertUint(name: string, value: number, min: number, max: number): void {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} は ${min}〜${max} の整数でなければなりません（実際: ${value}）`);
  }
}

function assertUtf8MaxBytes(name: string, value: string, maxBytes: number): void {
  const len = new TextEncoder().encode(value).length;
  if (len > maxBytes) {
    throw new Error(`${name} は UTF-8 で ${maxBytes} バイト以内です（実際: ${len} バイト）`);
  }
}

function jsonValueEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * options JSON だけを書き換えた新しいファームウェアバイト列を返す。
 * 特定できない場合・検証に失敗した場合は例外を投げ、何も返さない。
 * product_name / device_name / hardware 領域と "domain" キーは決して変更しない。
 */
export function patchElrsOptions(bin: Uint8Array, request: ElrsPatchRequest): ElrsPatchResult {
  const located = locateElrsOptions(bin);
  if (!located.ok) {
    throw new Error(`設定ブロックを特定できないためパッチを中止しました: ${located.detail}`);
  }
  const { location } = located;
  const { edits, flashDiscriminator } = request;
  assertUint('flash-discriminator', flashDiscriminator, 1, 2 ** 31 - 1);

  // 種別に合わないキーは黙って無視せず拒否する（誤った対象への書き込み防止）。
  if (location.deviceType === 'RX') {
    if (
      edits.tlmInterval !== undefined ||
      edits.fanRuntime !== undefined ||
      edits.unlockHigherPower !== undefined
    ) {
      throw new Error('RX ファームウェアに TX 専用オプションを指定しています');
    }
  } else {
    if (edits.rcvrUartBaud !== undefined || edits.lockOnFirstConnection !== undefined) {
      throw new Error('TX ファームウェアに RX 専用オプションを指定しています');
    }
  }

  const merged: Record<string, unknown> = { ...location.options };

  if (edits.uid !== undefined) {
    if (edits.uid === null) {
      delete merged['uid'];
    } else {
      if (
        !Array.isArray(edits.uid) ||
        edits.uid.length !== 6 ||
        edits.uid.some((v) => !Number.isInteger(v) || v < 0 || v > 255)
      ) {
        throw new Error('uid は 0〜255 の整数 6 個でなければなりません');
      }
      merged['uid'] = [...edits.uid];
    }
  }
  if (edits.wifiOnInterval !== undefined) {
    assertUint('wifi-on-interval', edits.wifiOnInterval, -1, 86400);
    merged['wifi-on-interval'] = edits.wifiOnInterval;
  }
  if (edits.wifiSsid !== undefined) {
    assertUtf8MaxBytes('wifi-ssid', edits.wifiSsid, 32);
    if (edits.wifiSsid === '') {
      delete merged['wifi-ssid'];
      delete merged['wifi-password'];
    } else {
      merged['wifi-ssid'] = edits.wifiSsid;
    }
  }
  if (edits.wifiPassword !== undefined && edits.wifiSsid !== '') {
    assertUtf8MaxBytes('wifi-password', edits.wifiPassword, 64);
    if (merged['wifi-ssid'] !== undefined) merged['wifi-password'] = edits.wifiPassword;
  }
  if (edits.tlmInterval !== undefined) {
    assertUint('tlm-interval', edits.tlmInterval, 50, 60000);
    merged['tlm-interval'] = edits.tlmInterval;
  }
  if (edits.fanRuntime !== undefined) {
    assertUint('fan-runtime', edits.fanRuntime, 0, 3600);
    merged['fan-runtime'] = edits.fanRuntime;
  }
  if (edits.unlockHigherPower !== undefined) {
    merged['unlock-higher-power'] = edits.unlockHigherPower;
  }
  if (edits.rcvrUartBaud !== undefined) {
    assertUint('rcvr-uart-baud', edits.rcvrUartBaud, 1200, 4000000);
    merged['rcvr-uart-baud'] = edits.rcvrUartBaud;
  }
  if (edits.lockOnFirstConnection !== undefined) {
    merged['lock-on-first-connection'] = edits.lockOnFirstConnection;
  }
  merged['flash-discriminator'] = flashDiscriminator;

  const newJson = JSON.stringify(merged);
  const newJsonBytes = new TextEncoder().encode(newJson);
  if (newJsonBytes.length > ELRS_OPTIONS_SIZE) {
    throw new Error(
      `options JSON が ${newJsonBytes.length} バイトになり、領域の ${ELRS_OPTIONS_SIZE} バイトに収まりません`,
    );
  }

  const changes: ElrsOptionChange[] = [];
  const allKeys = new Set([...Object.keys(location.options), ...Object.keys(merged)]);
  for (const key of allKeys) {
    const before = location.options[key];
    const after = merged[key];
    if (!jsonValueEqual(before, after)) changes.push({ key, before, after });
  }

  const bytes = new Uint8Array(bin);
  bytes.set(newJsonBytes, location.optionsOffset);
  bytes.fill(0, location.optionsOffset + newJsonBytes.length, location.optionsOffset + ELRS_OPTIONS_SIZE);

  let outsideIdentical = bytes.length === bin.length;
  if (outsideIdentical) {
    for (let i = 0; i < bin.length; i++) {
      if (i >= location.optionsOffset && i < location.optionsOffset + ELRS_OPTIONS_SIZE) continue;
      if (bytes[i] !== bin[i]) {
        outsideIdentical = false;
        break;
      }
    }
  }
  const relocated = locateElrsOptions(bytes);
  const relocateOk =
    relocated.ok &&
    relocated.location.optionsOffset === location.optionsOffset &&
    jsonValueEqual(relocated.location.options, merged);
  const verification: ElrsPatchVerification = {
    sizeUnchanged: bytes.length === bin.length,
    outsideIdentical,
    relocateOk,
  };
  const failed = Object.entries(verification)
    .filter(([, v]) => !v)
    .map(([k]) => k);
  if (failed.length > 0) {
    throw new Error(`パッチ後の検証に失敗しました: ${failed.join(', ')}`);
  }
  // 変更後の location を返す（options は意図した内容で再パースされたもの）
  return {
    bytes,
    location: relocated.ok ? relocated.location : location,
    changes,
    verification,
  };
}

/** bytesEqual の再エクスポート（呼び出し側の利便用）。 */
export { bytesEqual };
