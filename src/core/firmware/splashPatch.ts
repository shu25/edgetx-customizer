// モノクロ 128x64 機のファームウェア内蔵スプラッシュの特定とパッチ（純粋関数）。
//
// 格納形式（ファームウェアソースで実確認、出典は EdgeTX/edgetx リポジトリ）:
// - `radio/src/gui/128x64/splash.cpp`: スプラッシュは
//     const unsigned char splashdata[] = { 'S','P','S',0, #include "bitmaps/128x64/splash.lbm", 'S','P','E',0 };
//   としてコンパイルされ、'SPS\0' と 'SPE\0' のマーカーで挟まれて .bin に埋め込まれる。
// - `radio/src/bitmaps/128x64/CMakeLists.txt`: splash.png は
//   `encode-bitmap.py --format 1bit`（追加引数なし = 無圧縮・rows=1・size-format=1）で変換される。
// - `radio/util/encode-bitmap.py` の encode_1bit:
//     先頭に幅 1 バイト・高さ 1 バイト、続いて画像データ。
//     データは 8 行ごとのページ単位で、1 バイト = 縦 8 ピクセル（LSB が上のピクセル）、
//     黒ピクセルでビットが立つ。128x64 では 2 + 128*8 = 1026 バイト固定長。
// - 描画側 `radio/src/gui/128x64/lcd.cpp` の lcdDraw1bitBitmap も同じ解釈
//   （幅・高さを読んでバイト列をそのまま表示バッファのページ配置へコピーする）。
//
// 実物検証 (2026-11-11): 公式リリース v2.11.8 の pocket / zorro / t14 の .bin で
// 'SPS\0' + 公式ペイロード + 'SPE\0' がちょうど 1 回だけ完全一致した（docs/PHASE7_SPLASH.md）。
//
// 特定は 2 段構え:
//   1. stock 戦略: マーカー込みの公式パターン全体がちょうど 1 回だけ現れること。
//   2. markers 戦略: 'SPS\0' と 'SPE\0' が各 1 回だけ現れ、その間隔が 1026 バイトで
//      先頭 2 バイトが (128, 64) であること（公式スプラッシュ画像が将来差し替わった
//      リリースでも、形式が同じなら特定できる）。
// どちらでも一意に決まらなければパッチを拒否する。オフセットの推測は一切しない。

import { STOCK_SPLASH_LBM } from './stockSplash';

export const SPLASH_WIDTH = 128;
export const SPLASH_HEIGHT = 64;
/** 画像データ部分のバイト数（128 * 64 / 8）。 */
export const SPLASH_DATA_BYTES = 1024;
/** .lbm ペイロード全体（幅 1 + 高さ 1 + データ 1024）。 */
export const SPLASH_PAYLOAD_BYTES = 2 + SPLASH_DATA_BYTES;

/** 直前マーカー 'S','P','S',0 */
export const SPLASH_MARKER_PREFIX: Uint8Array = new Uint8Array([0x53, 0x50, 0x53, 0x00]);
/** 直後マーカー 'S','P','E',0 */
export const SPLASH_MARKER_SUFFIX: Uint8Array = new Uint8Array([0x53, 0x50, 0x45, 0x00]);

export type SplashLocateStrategy = 'stock' | 'markers';

export interface SplashLocation {
  /** ペイロード（幅バイトの位置）のファームウェア内オフセット。 */
  payloadOffset: number;
  strategy: SplashLocateStrategy;
  /** 現在埋め込まれているペイロードのコピー（1026 バイト）。 */
  lbm: Uint8Array;
}

export type SplashLocateFailureReason = 'not-found' | 'ambiguous' | 'invalid-payload';

export type SplashLocateResult =
  | { ok: true; location: SplashLocation }
  | { ok: false; reason: SplashLocateFailureReason; detail: string };

/** haystack 内の needle の出現位置をすべて返す（重なりも検出する）。 */
export function findAllOccurrences(haystack: Uint8Array, needle: Uint8Array): number[] {
  const hits: number[] = [];
  if (needle.length === 0 || haystack.length < needle.length) return hits;
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    hits.push(i);
  }
  return hits;
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

/** マーカー込みの公式スプラッシュ全体（1034 バイト）。 */
export const STOCK_SPLASH_FULL: Uint8Array = concatBytes(
  SPLASH_MARKER_PREFIX,
  STOCK_SPLASH_LBM,
  SPLASH_MARKER_SUFFIX,
);

function isValidPayloadHeader(fw: Uint8Array, payloadOffset: number): boolean {
  return fw[payloadOffset] === SPLASH_WIDTH && fw[payloadOffset + 1] === SPLASH_HEIGHT;
}

/** ファームウェア .bin 内のスプラッシュペイロードを一意に特定する。 */
export function locateSplash(fw: Uint8Array): SplashLocateResult {
  // 1. stock 戦略: 公式パターン全体の完全一致
  const fullHits = findAllOccurrences(fw, STOCK_SPLASH_FULL);
  if (fullHits.length === 1) {
    const payloadOffset = fullHits[0] + SPLASH_MARKER_PREFIX.length;
    return {
      ok: true,
      location: {
        payloadOffset,
        strategy: 'stock',
        lbm: fw.slice(payloadOffset, payloadOffset + SPLASH_PAYLOAD_BYTES),
      },
    };
  }
  if (fullHits.length > 1) {
    return {
      ok: false,
      reason: 'ambiguous',
      detail: `公式スプラッシュパターンが ${fullHits.length} 回現れました（一意に特定できません）`,
    };
  }

  // 2. markers 戦略: マーカーが各 1 回で、間隔とヘッダが形式どおり
  const spsHits = findAllOccurrences(fw, SPLASH_MARKER_PREFIX);
  const speHits = findAllOccurrences(fw, SPLASH_MARKER_SUFFIX);
  if (spsHits.length > 1 || speHits.length > 1) {
    return {
      ok: false,
      reason: 'ambiguous',
      detail: `スプラッシュマーカーが複数あります (SPS ${spsHits.length} 回 / SPE ${speHits.length} 回)`,
    };
  }
  if (spsHits.length === 1 && speHits.length === 1) {
    const payloadOffset = spsHits[0] + SPLASH_MARKER_PREFIX.length;
    const payloadLength = speHits[0] - payloadOffset;
    if (payloadLength < 0) {
      return {
        ok: false,
        reason: 'invalid-payload',
        detail: 'スプラッシュマーカーの順序が異常です (SPE が SPS より前)',
      };
    }
    if (payloadLength !== SPLASH_PAYLOAD_BYTES) {
      return {
        ok: false,
        reason: 'invalid-payload',
        detail: `マーカー間のペイロード長が ${payloadLength} バイトで、128x64 形式の ${SPLASH_PAYLOAD_BYTES} バイトと一致しません`,
      };
    }
    if (!isValidPayloadHeader(fw, payloadOffset)) {
      return {
        ok: false,
        reason: 'invalid-payload',
        detail: `ペイロード先頭が (${fw[payloadOffset]}, ${fw[payloadOffset + 1]}) で、(128, 64) ではありません`,
      };
    }
    return {
      ok: true,
      location: {
        payloadOffset,
        strategy: 'markers',
        lbm: fw.slice(payloadOffset, payloadOffset + SPLASH_PAYLOAD_BYTES),
      },
    };
  }

  return {
    ok: false,
    reason: 'not-found',
    detail: '公式スプラッシュパターンもスプラッシュマーカーも見つかりませんでした',
  };
}

/**
 * 0（黒）/255（白）のピクセル配列（row-major、左上原点、128x64 = 8192 要素）を
 * ファームウェア形式の .lbm ペイロード（1026 バイト）にエンコードする。
 * `radio/util/encode-bitmap.py` の encode_1bit と同一: 黒ピクセルでビットが立つ。
 * 入力は `src/core/image/mono.ts` の thresholdMono / floydSteinberg の出力形式。
 */
export function encodeSplashLbm(pixels: Uint8Array): Uint8Array {
  if (pixels.length !== SPLASH_WIDTH * SPLASH_HEIGHT) {
    throw new Error(
      `ピクセル数が ${pixels.length} で、128x64 = ${SPLASH_WIDTH * SPLASH_HEIGHT} と一致しません`,
    );
  }
  const out = new Uint8Array(SPLASH_PAYLOAD_BYTES);
  out[0] = SPLASH_WIDTH;
  out[1] = SPLASH_HEIGHT;
  let p = 2;
  for (let y = 0; y < SPLASH_HEIGHT; y += 8) {
    for (let x = 0; x < SPLASH_WIDTH; x++) {
      let v = 0;
      for (let z = 0; z < 8; z++) {
        if (pixels[(y + z) * SPLASH_WIDTH + x] < 128) v |= 1 << z;
      }
      out[p++] = v;
    }
  }
  return out;
}

/** .lbm ペイロードを 0/255 のピクセル配列（row-major）にデコードする（プレビュー用）。 */
export function decodeSplashLbm(lbm: Uint8Array): Uint8Array {
  assertValidLbm(lbm);
  const pixels = new Uint8Array(SPLASH_WIDTH * SPLASH_HEIGHT);
  let p = 2;
  for (let y = 0; y < SPLASH_HEIGHT; y += 8) {
    for (let x = 0; x < SPLASH_WIDTH; x++) {
      const v = lbm[p++];
      for (let z = 0; z < 8; z++) {
        pixels[(y + z) * SPLASH_WIDTH + x] = v & (1 << z) ? 0 : 255;
      }
    }
  }
  return pixels;
}

export function assertValidLbm(lbm: Uint8Array): void {
  if (lbm.length !== SPLASH_PAYLOAD_BYTES) {
    throw new Error(
      `ペイロード長が ${lbm.length} バイトで、${SPLASH_PAYLOAD_BYTES} バイトと一致しません`,
    );
  }
  if (lbm[0] !== SPLASH_WIDTH || lbm[1] !== SPLASH_HEIGHT) {
    throw new Error(`ペイロード先頭が (${lbm[0]}, ${lbm[1]}) で、(128, 64) ではありません`);
  }
}

export interface SplashPatchVerification {
  /** パッチ後もファイルサイズが同じ。 */
  sizeUnchanged: boolean;
  /** パッチ領域が新しいペイロードと一致する。 */
  regionEqualsNew: boolean;
  /** パッチ領域の外側が 1 バイトも変わっていない。 */
  outsideIdentical: boolean;
  /** 公式パターンが残っていない（= 実際に差し替わった）。新しい画像自体が公式画像の場合は true 扱い。 */
  stockPatternGone: boolean;
  /** 前後マーカーが元の位置にそのまま残っている。 */
  markersIntact: boolean;
}

export interface SplashPatchResult {
  /** パッチ済みファームウェア全体（入力のコピー。入力自体は変更しない）。 */
  bytes: Uint8Array;
  location: SplashLocation;
  verification: SplashPatchVerification;
}

/**
 * スプラッシュペイロードだけを差し替えた新しいファームウェアバイト列を返す。
 * 特定できない場合・検証に失敗した場合は例外を投げ、何も返さない。
 */
export function patchSplash(fw: Uint8Array, newLbm: Uint8Array): SplashPatchResult {
  assertValidLbm(newLbm);
  const located = locateSplash(fw);
  if (!located.ok) {
    throw new Error(`スプラッシュを特定できないためパッチを中止しました: ${located.detail}`);
  }
  const { payloadOffset } = located.location;

  const bytes = new Uint8Array(fw);
  bytes.set(newLbm, payloadOffset);

  const region = bytes.slice(payloadOffset, payloadOffset + SPLASH_PAYLOAD_BYTES);
  let outsideIdentical = bytes.length === fw.length;
  if (outsideIdentical) {
    for (let i = 0; i < fw.length; i++) {
      if (i >= payloadOffset && i < payloadOffset + SPLASH_PAYLOAD_BYTES) continue;
      if (bytes[i] !== fw[i]) {
        outsideIdentical = false;
        break;
      }
    }
  }
  const isStockImage = bytesEqual(newLbm, STOCK_SPLASH_LBM);
  // マーカーは既知の位置で直接確認する（ペイロード内に偶然マーカー様の
  // バイト列が含まれる画像でも誤判定しないため、全検索は使わない）。
  const prefixAt = payloadOffset - SPLASH_MARKER_PREFIX.length;
  const suffixAt = payloadOffset + SPLASH_PAYLOAD_BYTES;
  const markersIntact =
    prefixAt >= 0 &&
    bytesEqual(bytes.slice(prefixAt, payloadOffset), SPLASH_MARKER_PREFIX) &&
    bytesEqual(
      bytes.slice(suffixAt, suffixAt + SPLASH_MARKER_SUFFIX.length),
      SPLASH_MARKER_SUFFIX,
    );
  const verification: SplashPatchVerification = {
    sizeUnchanged: bytes.length === fw.length,
    regionEqualsNew: bytesEqual(region, newLbm),
    outsideIdentical,
    stockPatternGone: isStockImage || findAllOccurrences(bytes, STOCK_SPLASH_FULL).length === 0,
    markersIntact,
  };
  const failed = Object.entries(verification)
    .filter(([, v]) => !v)
    .map(([k]) => k);
  if (failed.length > 0) {
    throw new Error(`パッチ後の検証に失敗しました: ${failed.join(', ')}`);
  }
  return { bytes, location: located.location, verification };
}
