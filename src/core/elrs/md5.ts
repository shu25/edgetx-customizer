// MD5 (RFC 1321) の純粋 TypeScript 実装。
// WebCrypto には MD5 が無いため、ExpressLRS の UID 導出用に実装する。
// テストベクタは RFC 1321 の Test Suite と、公式実装（下記）で照合した既知 UID。

// ラウンド定数 K[i] = floor(abs(sin(i+1)) * 2^32) （RFC 1321 §3.4）
const K = new Uint32Array(64);
for (let i = 0; i < 64; i++) {
  K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296);
}

// ラウンドごとの左ローテート量（RFC 1321 §3.4）
const S = new Uint8Array([
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
]);

function rotl(x: number, n: number): number {
  return ((x << n) | (x >>> (32 - n))) >>> 0;
}

/** バイト列の MD5 ダイジェスト（16 バイト）を返す。入力は変更しない。 */
export function md5(input: Uint8Array): Uint8Array {
  // パディング: 0x80, 続いて 0、末尾 8 バイトにビット長 (little-endian 64bit)
  const bitLen = input.length * 8;
  const paddedLen = (((input.length + 8) >> 6) + 1) << 6;
  const buf = new Uint8Array(paddedLen);
  buf.set(input);
  buf[input.length] = 0x80;
  const tail = new DataView(buf.buffer);
  tail.setUint32(paddedLen - 8, bitLen >>> 0, true);
  tail.setUint32(paddedLen - 4, Math.floor(bitLen / 4294967296), true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  const m = new Uint32Array(16);
  for (let off = 0; off < paddedLen; off += 64) {
    for (let j = 0; j < 16; j++) {
      m[j] = tail.getUint32(off + j * 4, true);
    }
    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;
    for (let i = 0; i < 64; i++) {
      let f: number;
      let g: number;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) % 16;
      }
      const tmp = d;
      d = c;
      c = b;
      b = (b + rotl((a + f + K[i] + m[g]) >>> 0, S[i])) >>> 0;
      a = tmp;
    }
    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }

  const out = new Uint8Array(16);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, a0, true);
  dv.setUint32(4, b0, true);
  dv.setUint32(8, c0, true);
  dv.setUint32(12, d0, true);
  return out;
}

/**
 * ExpressLRS のバインディングフレーズ → UID (6 バイト) 導出。
 *
 * 導出式はフレーズそのものの MD5 ではなく、ビルド定義文字列まるごと:
 *   UID = MD5(UTF-8(`-DMY_BINDING_PHRASE="${phrase}"`)) の先頭 6 バイト
 * 一次資料:
 * - ExpressLRS 本体 `src/python/binary_configurator.py` の generateUID()
 *   (`hashlib.md5(("-DMY_BINDING_PHRASE=\""+phrase+"\"").encode()).digest()[0:6]`)
 * - 公式 Web Flasher `src/js/phrase.js` の uidBytesFromText()（同一式）
 * - ファームウェア `src/lib/CONFIG/config.cpp` の BIND_KEY も同じ接頭辞を使う
 *
 * 注意: デスクトップ版 binary_configurator.py には「カンマ区切りの数値列を
 * 生 UID として解釈する」分岐もあるが、Web Flasher には無く、本実装も
 * Web Flasher に合わせて常に MD5 導出とする。
 */
export function uidFromBindingPhrase(phrase: string): Uint8Array {
  const full = `-DMY_BINDING_PHRASE="${phrase}"`;
  return md5(new TextEncoder().encode(full)).slice(0, 6);
}
