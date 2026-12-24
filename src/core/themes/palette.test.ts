import { describe, expect, test } from 'vitest';
import { THEME_COLOR_KEYS, THEME_DEFAULTS } from './theme';
import {
  extractPalette,
  paletteToThemeColors,
  rgbToColorValue,
  type Rgb,
} from './palette';

/** 横グラデーション（多色）の RGBA データを作る。 */
function gradientRgba(w: number, h: number): Uint8ClampedArray {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const off = (y * w + x) * 4;
      data[off] = Math.round((x / (w - 1)) * 255);
      data[off + 1] = Math.round((y / (h - 1)) * 255);
      data[off + 2] = 128;
      data[off + 3] = 255;
    }
  }
  return data;
}

/** 2 色だけの RGBA データ（左 3/4 が赤系、右 1/4 が青系）。 */
function twoColorRgba(w: number, h: number): Uint8ClampedArray {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const off = (y * w + x) * 4;
      const red = x < (w * 3) / 4;
      data[off] = red ? 200 : 30;
      data[off + 1] = red ? 40 : 60;
      data[off + 2] = red ? 30 : 190;
      data[off + 3] = 255;
    }
  }
  return data;
}

describe('extractPalette', () => {
  test('is deterministic and returns the requested number of colors', () => {
    const data = gradientRgba(64, 64);
    const a = extractPalette(data, 5);
    const b = extractPalette(data, 5);
    expect(a).toEqual(b);
    expect(a).toHaveLength(5);
    for (const c of a) {
      for (const v of [c.r, c.g, c.b]) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(255);
      }
    }
  });

  test('cannot split a two-color image beyond two boxes; dominant color first', () => {
    const palette = extractPalette(twoColorRgba(32, 32), 6);
    expect(palette).toHaveLength(2);
    // 画素数が多い赤系が先頭（= 背景候補）
    expect(palette[0].r).toBeGreaterThan(150);
    expect(palette[1].b).toBeGreaterThan(150);
  });

  test('ignores transparent pixels and handles empty input', () => {
    const data = twoColorRgba(16, 16);
    for (let i = 3; i < data.length; i += 8) data[i] = 0; // 半分を透明に
    const palette = extractPalette(data, 4);
    expect(palette.length).toBeGreaterThan(0);
    expect(palette.length).toBeLessThanOrEqual(2);
    expect(extractPalette(new Uint8ClampedArray(0), 4)).toEqual([]);
  });
});

describe('paletteToThemeColors', () => {
  test('always returns all 13 keys with in-range values', () => {
    const palette: Rgb[] = [
      { r: 30, g: 30, b: 46 },
      { r: 205, g: 214, b: 244 },
      { r: 243, g: 139, b: 168 },
      { r: 116, g: 199, b: 236 },
    ];
    const colors = paletteToThemeColors(palette);
    expect(Object.keys(colors).sort()).toEqual([...THEME_COLOR_KEYS].sort());
    for (const v of Object.values(colors)) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(0xffffff);
    }
    // 背景は最多色、テキストは最も輝度が離れた色、警告は赤が支配的な色
    expect(colors.SECONDARY3).toBe(rgbToColorValue(palette[0]));
    expect(colors.QM_BG).toBe(rgbToColorValue(palette[0]));
    expect(colors.PRIMARY1).toBe(rgbToColorValue(palette[1]));
    expect(colors.WARNING).toBe(rgbToColorValue(palette[2]));
  });

  test('empty palette falls back to the defaults', () => {
    expect(paletteToThemeColors([])).toEqual({ ...THEME_DEFAULTS });
  });
});
