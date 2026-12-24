// グレースケール画像の 2 値化（純粋関数、Node でテスト可能）。
// 入力は 0..255 のグレースケール配列（行優先、長さ = width * height）。
// 出力は 0（黒）/ 255（白）の配列。

/** しきい値で 2 値化する。threshold 以上を白にする。 */
export function thresholdMono(
  gray: Uint8Array,
  threshold: number,
): Uint8Array {
  const out = new Uint8Array(gray.length);
  for (let i = 0; i < gray.length; i++) {
    out[i] = gray[i] >= threshold ? 255 : 0;
  }
  return out;
}

/**
 * Floyd–Steinberg ディザリングで 2 値化する。
 * 誤差を右・左下・下・右下へ 7/16, 3/16, 5/16, 1/16 で拡散する古典方式。
 * 階調の面積平均が元画像の平均輝度に近づくのが特徴。
 */
export function floydSteinberg(
  gray: Uint8Array,
  width: number,
  height: number,
): Uint8Array {
  const work = new Float32Array(gray.length);
  for (let i = 0; i < gray.length; i++) work[i] = gray[i];
  const out = new Uint8Array(gray.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const old = work[idx];
      const quantized = old >= 128 ? 255 : 0;
      out[idx] = quantized;
      const err = old - quantized;
      if (x + 1 < width) work[idx + 1] += (err * 7) / 16;
      if (y + 1 < height) {
        if (x > 0) work[idx + width - 1] += (err * 3) / 16;
        work[idx + width] += (err * 5) / 16;
        if (x + 1 < width) work[idx + width + 1] += err / 16;
      }
    }
  }
  return out;
}

/** グレースケールを 16 階調（0..15）に量子化する（4-bit BMP 用）。 */
export function quantize4bit(gray: Uint8Array): Uint8Array {
  const out = new Uint8Array(gray.length);
  for (let i = 0; i < gray.length; i++) {
    out[i] = Math.round((gray[i] / 255) * 15);
  }
  return out;
}

/** RGBA ピクセル（ImageData 相当）から輝度グレースケールを作る。 */
export function rgbaToGray(rgba: Uint8ClampedArray, width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const r = rgba[i * 4];
    const g = rgba[i * 4 + 1];
    const b = rgba[i * 4 + 2];
    out[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
  }
  return out;
}
