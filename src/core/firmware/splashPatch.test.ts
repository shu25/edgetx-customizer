import { describe, expect, it } from 'vitest';
import { STOCK_SPLASH_LBM } from './stockSplash';
import {
  SPLASH_DATA_BYTES,
  SPLASH_MARKER_PREFIX,
  SPLASH_MARKER_SUFFIX,
  SPLASH_PAYLOAD_BYTES,
  STOCK_SPLASH_FULL,
  bytesEqual,
  decodeSplashLbm,
  encodeSplashLbm,
  findAllOccurrences,
  locateSplash,
  patchSplash,
} from './splashPatch';

// 決定的な疑似乱数（テスト再現性のため）
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** マーカー文字 'S' を含まないフィラー（偶然のマーカー出現を排除する）。 */
function filler(length: number, seed: number): Uint8Array {
  const rand = mulberry32(seed);
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    let b = Math.floor(rand() * 256);
    if (b === 0x53) b = 0x54;
    out[i] = b;
  }
  return out;
}

function join(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function randomPixels(seed: number): Uint8Array {
  const rand = mulberry32(seed);
  const px = new Uint8Array(128 * 64);
  for (let i = 0; i < px.length; i++) px[i] = rand() < 0.5 ? 0 : 255;
  return px;
}

describe('STOCK_SPLASH_LBM（埋め込み公式ペイロード）', () => {
  it('長さ 1026・ヘッダ (128, 64)', () => {
    expect(STOCK_SPLASH_LBM.length).toBe(SPLASH_PAYLOAD_BYTES);
    expect(STOCK_SPLASH_LBM[0]).toBe(128);
    expect(STOCK_SPLASH_LBM[1]).toBe(64);
  });

  it('SHA-256 が生成時に記録した値と一致する', async () => {
    const copy = new Uint8Array(STOCK_SPLASH_LBM);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer);
    const hex = [...new Uint8Array(digest)]
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    // 生成元: EdgeTX radio/src/bitmaps/128x64/splash.png を encode-bitmap.py --format 1bit
    // と同一手順で変換（docs/PHASE7_SPLASH.md）。実ファームウェア v2.11.8 でも完全一致を確認。
    expect(hex).toBe('27d27fcf72f3da84cbdfcf8c93779b4463e543dc43fc75fbe6d93a8a00f01b31');
  });
});

describe('encodeSplashLbm / decodeSplashLbm', () => {
  it('全白 → データ全 0、全黒 → データ全 0xFF', () => {
    const white = encodeSplashLbm(new Uint8Array(128 * 64).fill(255));
    expect(white[0]).toBe(128);
    expect(white[1]).toBe(64);
    expect(white.slice(2).every((b) => b === 0)).toBe(true);
    const black = encodeSplashLbm(new Uint8Array(128 * 64).fill(0));
    expect(black.slice(2).every((b) => b === 0xff)).toBe(true);
  });

  it('ピクセル位置とビット対応（ページ配置・LSB が上）', () => {
    const one = (x: number, y: number): Uint8Array => {
      const px = new Uint8Array(128 * 64).fill(255);
      px[y * 128 + x] = 0;
      return encodeSplashLbm(px);
    };
    expect(one(0, 0)[2]).toBe(0x01); // ページ0・x=0・最上位ピクセル
    expect(one(0, 7)[2]).toBe(0x80); // ページ0・x=0・最下位ピクセル
    expect(one(0, 8)[2 + 128]).toBe(0x01); // ページ1の先頭
    expect(one(1, 0)[3]).toBe(0x01); // x=1
    expect(one(127, 63)[SPLASH_PAYLOAD_BYTES - 1]).toBe(0x80); // 最終バイト
  });

  it('encode → decode が恒等（ランダム画像）', () => {
    const px = randomPixels(42);
    expect(bytesEqual(decodeSplashLbm(encodeSplashLbm(px)), px)).toBe(true);
  });

  it('decode → encode が恒等（公式ペイロード）', () => {
    expect(bytesEqual(encodeSplashLbm(decodeSplashLbm(STOCK_SPLASH_LBM)), STOCK_SPLASH_LBM)).toBe(
      true,
    );
  });

  it('ピクセル数が違うと例外', () => {
    expect(() => encodeSplashLbm(new Uint8Array(100))).toThrow();
  });
});

describe('locateSplash', () => {
  it('stock 戦略: ランダムなオフセットに埋まった公式パターンを特定する', () => {
    const fw = join(filler(1234, 1), STOCK_SPLASH_FULL, filler(4321, 2));
    const res = locateSplash(fw);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.location.strategy).toBe('stock');
    expect(res.location.payloadOffset).toBe(1234 + SPLASH_MARKER_PREFIX.length);
    expect(bytesEqual(res.location.lbm, STOCK_SPLASH_LBM)).toBe(true);
  });

  it('stock 戦略: 部分一致や単独マーカーのデコイに惑わされない', () => {
    const decoys = join(
      SPLASH_MARKER_PREFIX,
      STOCK_SPLASH_LBM.slice(0, 200), // 途中までの部分一致
      filler(64, 3),
      SPLASH_MARKER_SUFFIX,
      filler(64, 4),
      SPLASH_MARKER_PREFIX, // 単独の開始マーカー（ただし後続が続かない）
      filler(64, 5),
    );
    const fw = join(decoys, filler(100, 6), STOCK_SPLASH_FULL, filler(100, 7));
    const res = locateSplash(fw);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.location.strategy).toBe('stock');
    expect(res.location.payloadOffset).toBe(
      decoys.length + 100 + SPLASH_MARKER_PREFIX.length,
    );
  });

  it('公式パターンが 2 回あると ambiguous で拒否する', () => {
    const fw = join(filler(10, 1), STOCK_SPLASH_FULL, filler(10, 2), STOCK_SPLASH_FULL);
    const res = locateSplash(fw);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe('ambiguous');
  });

  it('マーカーもパターンも無ければ not-found', () => {
    const res = locateSplash(filler(4096, 9));
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe('not-found');
  });

  it('markers 戦略: 公式画像でないペイロードでも形式が合えば特定する', () => {
    const custom = join(
      new Uint8Array([128, 64]),
      filler(SPLASH_DATA_BYTES, 11),
    ) as Uint8Array;
    const fw = join(
      filler(777, 12),
      SPLASH_MARKER_PREFIX,
      custom,
      SPLASH_MARKER_SUFFIX,
      filler(333, 13),
    );
    const res = locateSplash(fw);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.location.strategy).toBe('markers');
    expect(res.location.payloadOffset).toBe(777 + SPLASH_MARKER_PREFIX.length);
    expect(bytesEqual(res.location.lbm, custom)).toBe(true);
  });

  it('markers 戦略: ペイロード長が違うと invalid-payload', () => {
    const short = join(new Uint8Array([128, 64]), filler(1000, 14));
    const fw = join(SPLASH_MARKER_PREFIX, short, SPLASH_MARKER_SUFFIX, filler(10, 15));
    const res = locateSplash(fw);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe('invalid-payload');
  });

  it('markers 戦略: ヘッダが (128, 64) でないと invalid-payload', () => {
    const wrong = join(new Uint8Array([64, 128]), filler(SPLASH_DATA_BYTES, 16));
    const fw = join(SPLASH_MARKER_PREFIX, wrong, SPLASH_MARKER_SUFFIX, filler(10, 17));
    const res = locateSplash(fw);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe('invalid-payload');
  });

  it('markers 戦略: マーカーが複数あると ambiguous', () => {
    const payload = join(new Uint8Array([128, 64]), filler(SPLASH_DATA_BYTES, 18));
    const fw = join(
      SPLASH_MARKER_PREFIX,
      payload,
      SPLASH_MARKER_SUFFIX,
      filler(50, 19),
      SPLASH_MARKER_PREFIX,
      payload,
      SPLASH_MARKER_SUFFIX,
    );
    const res = locateSplash(fw);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe('ambiguous');
  });
});

describe('patchSplash', () => {
  function stockFirmware(): { fw: Uint8Array; payloadOffset: number } {
    const fw = join(filler(2048, 21), STOCK_SPLASH_FULL, filler(2048, 22));
    return { fw, payloadOffset: 2048 + SPLASH_MARKER_PREFIX.length };
  }

  it('ペイロードだけが差し替わり、入力は変更されず、検証が全て通る', () => {
    const { fw, payloadOffset } = stockFirmware();
    const original = new Uint8Array(fw);
    const newLbm = encodeSplashLbm(randomPixels(7));
    const { bytes, verification } = patchSplash(fw, newLbm);

    expect(bytesEqual(fw, original)).toBe(true); // 入力不変
    expect(bytes.length).toBe(fw.length);
    expect(verification).toEqual({
      sizeUnchanged: true,
      regionEqualsNew: true,
      outsideIdentical: true,
      stockPatternGone: true,
      markersIntact: true,
    });
    expect(bytesEqual(bytes.slice(payloadOffset, payloadOffset + SPLASH_PAYLOAD_BYTES), newLbm)).toBe(
      true,
    );
    // パッチ後は markers 戦略で再特定できる（= 形式が保たれている）
    const relocated = locateSplash(bytes);
    expect(relocated.ok).toBe(true);
    if (relocated.ok) {
      expect(relocated.location.payloadOffset).toBe(payloadOffset);
      expect(bytesEqual(relocated.location.lbm, newLbm)).toBe(true);
    }
    // 公式パターンは残っていない
    expect(findAllOccurrences(bytes, STOCK_SPLASH_FULL).length).toBe(0);
  });

  it('領域外のバイトは 1 バイトも変わらない', () => {
    const { fw, payloadOffset } = stockFirmware();
    const { bytes } = patchSplash(fw, encodeSplashLbm(randomPixels(8)));
    for (let i = 0; i < fw.length; i++) {
      if (i >= payloadOffset && i < payloadOffset + SPLASH_PAYLOAD_BYTES) continue;
      expect(bytes[i]).toBe(fw[i]);
    }
  });

  it('特定できないファームウェアは例外で拒否する', () => {
    expect(() => patchSplash(filler(4096, 23), encodeSplashLbm(randomPixels(1)))).toThrow();
  });

  it('曖昧なファームウェアは例外で拒否する', () => {
    const fw = join(STOCK_SPLASH_FULL, filler(10, 24), STOCK_SPLASH_FULL);
    expect(() => patchSplash(fw, encodeSplashLbm(randomPixels(1)))).toThrow();
  });

  it('不正な新ペイロードは例外で拒否する', () => {
    const { fw } = stockFirmware();
    expect(() => patchSplash(fw, new Uint8Array(100))).toThrow();
    const wrongHeader = join(new Uint8Array([64, 128]), filler(SPLASH_DATA_BYTES, 25));
    expect(() => patchSplash(fw, wrongHeader)).toThrow();
  });

  it('markers 戦略で特定したファームウェアにもパッチできる', () => {
    const custom = join(new Uint8Array([128, 64]), filler(SPLASH_DATA_BYTES, 26));
    const fw = join(
      filler(100, 27),
      SPLASH_MARKER_PREFIX,
      custom,
      SPLASH_MARKER_SUFFIX,
      filler(100, 28),
    );
    const newLbm = encodeSplashLbm(randomPixels(3));
    const { bytes, location } = patchSplash(fw, newLbm);
    expect(location.strategy).toBe('markers');
    expect(bytes.length).toBe(fw.length);
    expect(
      bytesEqual(
        bytes.slice(location.payloadOffset, location.payloadOffset + SPLASH_PAYLOAD_BYTES),
        newLbm,
      ),
    ).toBe(true);
  });
});
