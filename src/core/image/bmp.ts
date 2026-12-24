// BMP エンコーダ（純粋関数、Node でテスト可能）。
// BITMAPINFOHEADER（40 バイト）＋ BI_RGB 無圧縮、下から上（bottom-up）格納。
// 行は 4 バイト境界にゼロパディングされる。

function writeHeader(
  out: Uint8Array,
  view: DataView,
  width: number,
  height: number,
  bpp: number,
  paletteColors: number,
  imageSize: number,
): number {
  const dataOffset = 14 + 40 + paletteColors * 4;
  const fileSize = dataOffset + imageSize;
  out[0] = 0x42; // 'B'
  out[1] = 0x4d; // 'M'
  view.setUint32(2, fileSize, true);
  view.setUint32(10, dataOffset, true);
  view.setUint32(14, 40, true); // BITMAPINFOHEADER
  view.setInt32(18, width, true);
  view.setInt32(22, height, true); // 正 = bottom-up
  view.setUint16(26, 1, true); // planes
  view.setUint16(28, bpp, true);
  view.setUint32(30, 0, true); // BI_RGB
  view.setUint32(34, imageSize, true);
  view.setInt32(38, 2835, true); // 約 72 DPI
  view.setInt32(42, 2835, true);
  view.setUint32(46, paletteColors, true); // colors used
  view.setUint32(50, paletteColors, true);
  return dataOffset;
}

/**
 * 1-bit BMP を作る。pixels は 0（黒）/ 255（白）のグレースケール配列。
 * パレットは [黒, 白] で、白ピクセルをビット 1 にする。
 */
export function encodeBmp1bit(pixels: Uint8Array, width: number, height: number): Uint8Array {
  const rowBytesRaw = Math.ceil(width / 8);
  const rowBytes = Math.ceil(rowBytesRaw / 4) * 4;
  const imageSize = rowBytes * height;
  const out = new Uint8Array(14 + 40 + 2 * 4 + imageSize);
  const view = new DataView(out.buffer);
  const dataOffset = writeHeader(out, view, width, height, 1, 2, imageSize);
  // パレット: index 0 = 黒, index 1 = 白（B, G, R, 0 の順）
  out[dataOffset - 4] = 255;
  out[dataOffset - 3] = 255;
  out[dataOffset - 2] = 255;
  for (let row = 0; row < height; row++) {
    const srcY = height - 1 - row; // bottom-up
    const base = dataOffset + row * rowBytes;
    for (let x = 0; x < width; x++) {
      if (pixels[srcY * width + x] >= 128) {
        out[base + (x >> 3)] |= 0x80 >> (x & 7); // MSB first
      }
    }
  }
  return out;
}

/**
 * 4-bit グレースケール BMP を作る。levels は 0..15 の階調配列
 * （mono.ts の quantize4bit の出力）。パレットは 16 段グレースケール。
 */
export function encodeBmp4bit(levels: Uint8Array, width: number, height: number): Uint8Array {
  const rowBytesRaw = Math.ceil(width / 2);
  const rowBytes = Math.ceil(rowBytesRaw / 4) * 4;
  const imageSize = rowBytes * height;
  const out = new Uint8Array(14 + 40 + 16 * 4 + imageSize);
  const view = new DataView(out.buffer);
  const dataOffset = writeHeader(out, view, width, height, 4, 16, imageSize);
  for (let i = 0; i < 16; i++) {
    const v = i * 17;
    const p = 14 + 40 + i * 4;
    out[p] = v;
    out[p + 1] = v;
    out[p + 2] = v;
  }
  for (let row = 0; row < height; row++) {
    const srcY = height - 1 - row;
    const base = dataOffset + row * rowBytes;
    for (let x = 0; x < width; x += 2) {
      const hi = levels[srcY * width + x] & 0x0f;
      const lo = x + 1 < width ? levels[srcY * width + x + 1] & 0x0f : 0;
      out[base + x / 2] = (hi << 4) | lo;
    }
  }
  return out;
}
