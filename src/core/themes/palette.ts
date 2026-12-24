// 画像からのカラーパレット抽出（メディアンカット量子化）と、
// パレットからテーマ色への割り当てヒューリスティクス。いずれも純粋関数で、
// 同じ入力には必ず同じ出力を返す（決定的）。
//
// パレット抽出: サンプリング → メディアンカットで box を分割 →
// 各 box の平均色を代表色とし、画素数の多い順に返す。

import { THEME_DEFAULTS } from './theme';

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export function rgbToColorValue(c: Rgb): number {
  return ((c.r & 0xff) << 16) | ((c.g & 0xff) << 8) | (c.b & 0xff);
}

export function colorValueToRgb(value: number): Rgb {
  return { r: (value >> 16) & 0xff, g: (value >> 8) & 0xff, b: value & 0xff };
}

/** 相対輝度（0..255 スケール） */
export function luminance(c: Rgb): number {
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
}

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return {
    r: Math.round(a.r + (b.r - a.r) * t),
    g: Math.round(a.g + (b.g - a.g) * t),
    b: Math.round(a.b + (b.b - a.b) * t),
  };
}

const MAX_SAMPLES = 8192;

interface Box {
  pixels: Rgb[];
}

/**
 * RGBA ピクセル配列から count 色のパレットを抽出する。
 * 半透明未満（alpha < 128）のピクセルは無視する。入力が空なら空配列を返す。
 */
export function extractPalette(
  rgba: Uint8ClampedArray | Uint8Array,
  count: number,
): Rgb[] {
  const totalPixels = Math.floor(rgba.length / 4);
  if (totalPixels === 0 || count <= 0) return [];

  // 決定的サンプリング: 等間隔に最大 MAX_SAMPLES 点まで間引く。
  const stride = Math.max(1, Math.ceil(totalPixels / MAX_SAMPLES));
  const samples: Rgb[] = [];
  for (let i = 0; i < totalPixels; i += stride) {
    const off = i * 4;
    if (rgba[off + 3] < 128) continue;
    samples.push({ r: rgba[off], g: rgba[off + 1], b: rgba[off + 2] });
  }
  if (samples.length === 0) return [];

  const channelRange = (pixels: Rgb[], ch: 'r' | 'g' | 'b'): number => {
    let min = 255;
    let max = 0;
    for (const p of pixels) {
      if (p[ch] < min) min = p[ch];
      if (p[ch] > max) max = p[ch];
    }
    return max - min;
  };

  const boxes: Box[] = [{ pixels: samples }];
  while (boxes.length < count) {
    // 分割対象: 最大チャンネルレンジが最大の box（同点なら画素数が多い方、
    // それも同点なら先に作られた方）で、レンジ > 0 のもの。
    let bestIdx = -1;
    let bestRange = 0;
    let bestCount = -1;
    for (let i = 0; i < boxes.length; i++) {
      const range = Math.max(
        channelRange(boxes[i].pixels, 'r'),
        channelRange(boxes[i].pixels, 'g'),
        channelRange(boxes[i].pixels, 'b'),
      );
      if (range <= 0) continue;
      if (range > bestRange || (range === bestRange && boxes[i].pixels.length > bestCount)) {
        bestIdx = i;
        bestRange = range;
        bestCount = boxes[i].pixels.length;
      }
    }
    if (bestIdx < 0) break; // これ以上分割できない
    const box = boxes[bestIdx];
    const ranges = {
      r: channelRange(box.pixels, 'r'),
      g: channelRange(box.pixels, 'g'),
      b: channelRange(box.pixels, 'b'),
    };
    const ch: 'r' | 'g' | 'b' =
      ranges.r >= ranges.g && ranges.r >= ranges.b ? 'r' : ranges.g >= ranges.b ? 'g' : 'b';
    const others: ('r' | 'g' | 'b')[] = (['r', 'g', 'b'] as const).filter((c) => c !== ch);
    const sorted = [...box.pixels].sort(
      (a, b) =>
        a[ch] - b[ch] || a[others[0]] - b[others[0]] || a[others[1]] - b[others[1]],
    );
    const mid = Math.floor(sorted.length / 2);
    if (mid === 0) break;
    boxes.splice(
      bestIdx,
      1,
      { pixels: sorted.slice(0, mid) },
      { pixels: sorted.slice(mid) },
    );
  }

  const averaged = boxes.map((box) => {
    const n = box.pixels.length;
    const sum = box.pixels.reduce(
      (acc, p) => ({ r: acc.r + p.r, g: acc.g + p.g, b: acc.b + p.b }),
      { r: 0, g: 0, b: 0 },
    );
    return {
      color: { r: Math.round(sum.r / n), g: Math.round(sum.g / n), b: Math.round(sum.b / n) },
      count: n,
    };
  });
  // 平均色が同一になった box は 1 色に統合する（離散色の画像で同色 box が
  // 重複するのを防ぐ）。
  const merged = new Map<string, { color: Rgb; count: number }>();
  for (const entry of averaged) {
    const key = `${entry.color.r},${entry.color.g},${entry.color.b}`;
    const prev = merged.get(key);
    if (prev) prev.count += entry.count;
    else merged.set(key, { ...entry });
  }
  const palette = [...merged.values()];
  // 画素数の多い順。同数なら色の辞書順で安定させる。
  palette.sort(
    (a, b) =>
      b.count - a.count ||
      a.color.r - b.color.r ||
      a.color.g - b.color.g ||
      a.color.b - b.color.b,
  );
  return palette.map((p) => p.color);
}

// ---------- パレット → テーマ色 ----------

function saturation(c: Rgb): number {
  const max = Math.max(c.r, c.g, c.b);
  if (max === 0) return 0;
  return (max - Math.min(c.r, c.g, c.b)) / max;
}

/**
 * パレット（画素数の多い順）から 13 色のテーマ色を割り当てる。
 * あくまで編集の出発点としてのヒューリスティクス:
 *  - 画面背景 = 最多色、テキスト = 背景と最も輝度が離れた色
 *  - フォーカス = 最も彩度の高い色
 *  - 警告 = 最も赤が支配的な色（無ければ既定の赤）
 *  - 残りは背景とテキストの混色で補う
 */
export function paletteToThemeColors(palette: Rgb[]): Record<string, number> {
  if (palette.length === 0) return { ...THEME_DEFAULTS };
  const bg = palette[0];
  const bgLum = luminance(bg);

  // テキスト: 背景との輝度差が最大の色。差が乏しければ白/黒で補う。
  let text = bg;
  let bestDiff = -1;
  for (const c of palette) {
    const diff = Math.abs(luminance(c) - bgLum);
    if (diff > bestDiff) {
      bestDiff = diff;
      text = c;
    }
  }
  if (bestDiff < 40) {
    text = bgLum > 128 ? { r: 0, g: 0, b: 0 } : { r: 255, g: 255, b: 255 };
  }

  // アクセント: 背景以外で最も彩度が高い色（無ければテキスト寄りの混色）。
  let accent: Rgb | null = null;
  let bestSat = -1;
  for (const c of palette) {
    if (c === bg) continue;
    const s = saturation(c);
    if (s > bestSat) {
      bestSat = s;
      accent = c;
    }
  }
  if (!accent || bestSat < 0.08) accent = mix(bg, text, 0.65);

  // 最も赤が支配的な色（警告色候補）。
  let reddest: Rgb | null = null;
  let bestRed = 40; // r - max(g,b) がこの値未満なら赤とみなさない
  for (const c of palette) {
    const score = c.r - Math.max(c.g, c.b);
    if (c.r >= 100 && score > bestRed) {
      bestRed = score;
      reddest = c;
    }
  }

  const disabledMix = mix(bg, text, 0.5);
  const disabled: Rgb = (() => {
    const gray = Math.round(luminance(disabledMix));
    return { r: gray, g: gray, b: gray };
  })();

  return {
    PRIMARY1: rgbToColorValue(text),
    PRIMARY2: rgbToColorValue(mix(bg, text, 0.88)),
    PRIMARY3: rgbToColorValue(mix(bg, text, 0.22)),
    SECONDARY1: rgbToColorValue(mix(bg, text, 0.45)),
    SECONDARY2: rgbToColorValue(accent),
    SECONDARY3: rgbToColorValue(bg),
    FOCUS: rgbToColorValue(accent),
    EDIT: THEME_DEFAULTS.EDIT,
    ACTIVE: rgbToColorValue(mix(accent, text, 0.25)),
    WARNING: reddest ? rgbToColorValue(reddest) : THEME_DEFAULTS.WARNING,
    DISABLED: rgbToColorValue(disabled),
    QM_BG: rgbToColorValue(bg),
    QM_FG: rgbToColorValue(text),
  };
}
