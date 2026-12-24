// 画像のフィット計算（cover / contain）と単色プレビュー描画用ユーティリティ（純粋関数）。

export type FitMode = 'cover' | 'contain';

export interface FitResult {
  /** 描画先キャンバス上での描画幅・高さ（px、切り捨て方向に丸め） */
  drawWidth: number;
  drawHeight: number;
  /** 描画左上座標。cover では負（はみ出し）になり得る。offset の割合 (-1..1) で寄せを調整する。 */
  dx: number;
  dy: number;
}

/**
 * ソース画像をターゲット矩形にどう描くか計算する。
 * offsetX / offsetY は -1..1 の割合で、cover のはみ出し・contain の余白の
 * 範囲内で描画位置を寄せる（0 = 中央）。
 */
export function computeFit(
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
  mode: FitMode,
  offsetX = 0,
  offsetY = 0,
): FitResult {
  const scale =
    mode === 'cover' ? Math.max(dstW / srcW, dstH / srcH) : Math.min(dstW / srcW, dstH / srcH);
  const drawWidth = Math.max(1, Math.round(srcW * scale));
  const drawHeight = Math.max(1, Math.round(srcH * scale));
  const rangeX = dstW - drawWidth;
  const rangeY = dstH - drawHeight;
  const dx = Math.round(rangeX / 2 + (rangeX / 2) * offsetX);
  const dy = Math.round(rangeY / 2 + (rangeY / 2) * offsetY);
  return { drawWidth, drawHeight, dx, dy };
}

/** 0/255 の 2 値配列を RGBA（プレビュー表示用）に展開する。 */
export function monoToRgba(mono: Uint8Array): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(mono.length * 4);
  for (let i = 0; i < mono.length; i++) {
    const v = mono[i];
    out[i * 4] = v;
    out[i * 4 + 1] = v;
    out[i * 4 + 2] = v;
    out[i * 4 + 3] = 255;
  }
  return out;
}

/** 0..15 の階調配列を RGBA（プレビュー表示用）に展開する。 */
export function levelsToRgba(levels: Uint8Array): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(levels.length * 4);
  for (let i = 0; i < levels.length; i++) {
    const v = levels[i] * 17;
    out[i * 4] = v;
    out[i * 4 + 1] = v;
    out[i * 4 + 2] = v;
    out[i * 4 + 3] = 255;
  }
  return out;
}
