// 音声 DSP の純粋関数群（Float32Array ベース、Node でテスト可能）。
// いずれも入力を変更せず新しい配列を返す。

import type { DecodedAudio } from './wav';

/** 全チャンネルを平均してモノラル化する。すでにモノラルならコピーを返す。 */
export function mixToMono(audio: DecodedAudio): Float32Array {
  if (audio.channels.length === 0) return new Float32Array(0);
  if (audio.channels.length === 1) return new Float32Array(audio.channels[0]);
  const frames = audio.channels[0].length;
  const out = new Float32Array(frames);
  for (const ch of audio.channels) {
    for (let i = 0; i < frames; i++) out[i] += ch[i];
  }
  const gain = 1 / audio.channels.length;
  for (let i = 0; i < frames; i++) out[i] *= gain;
  return out;
}

/** 絶対値の最大（ピーク）。空配列は 0。 */
export function peakOf(samples: Float32Array): number {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
  }
  return peak;
}

/**
 * 線形補間でリサンプルする。
 * 方式の選択理由: 実装が決定論的でテストしやすく、音声アナウンス用途（EdgeTX の
 * システム音声）では帯域制限リサンプラとの差が実用上問題にならないため。
 * 高域成分の多い音楽素材では折り返しノイズが出得る点は割り切りとする。
 */
export function resampleLinear(
  samples: Float32Array,
  srcRate: number,
  dstRate: number,
): Float32Array {
  if (srcRate === dstRate) return new Float32Array(samples);
  if (samples.length === 0) return new Float32Array(0);
  const outLength = Math.max(1, Math.round((samples.length * dstRate) / srcRate));
  const out = new Float32Array(outLength);
  const ratio = srcRate / dstRate;
  for (let i = 0; i < outLength; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = samples[Math.min(idx, samples.length - 1)];
    const b = samples[Math.min(idx + 1, samples.length - 1)];
    out[i] = a + (b - a) * frac;
  }
  return out;
}

/** ピークを targetPeak（線形、1.0 = 0dBFS）に合わせて正規化する。無音はそのまま。 */
export function peakNormalize(samples: Float32Array, targetPeak = 0.99): Float32Array {
  const peak = peakOf(samples);
  const out = new Float32Array(samples);
  if (peak === 0) return out;
  const gain = targetPeak / peak;
  for (let i = 0; i < out.length; i++) out[i] *= gain;
  return out;
}

export interface TrimOptions {
  /** 無音とみなすしきい値（dBFS）。これ以下の区間を前後から取り除く。 */
  thresholdDb?: number;
  /** トリミング後も前後に残す余白（ミリ秒）。 */
  padMs?: number;
}

/**
 * 先頭と末尾の無音区間を取り除く（マルチチャンネルは全チャンネル同時判定し、
 * 同じフレーム範囲で切り出す）。全体が無音の場合は空の音声を返す。
 */
export function trimSilence(audio: DecodedAudio, opts: TrimOptions = {}): DecodedAudio {
  const thresholdDb = opts.thresholdDb ?? -50;
  const threshold = Math.pow(10, thresholdDb / 20);
  const padFrames = Math.round(((opts.padMs ?? 0) / 1000) * audio.sampleRate);
  const frames = audio.channels.length > 0 ? audio.channels[0].length : 0;

  let first = -1;
  let last = -1;
  for (let frame = 0; frame < frames; frame++) {
    let loud = false;
    for (const ch of audio.channels) {
      if (Math.abs(ch[frame]) > threshold) {
        loud = true;
        break;
      }
    }
    if (loud) {
      if (first < 0) first = frame;
      last = frame;
    }
  }
  if (first < 0) {
    return { sampleRate: audio.sampleRate, channels: audio.channels.map(() => new Float32Array(0)) };
  }
  const from = Math.max(0, first - padFrames);
  const to = Math.min(frames, last + 1 + padFrames);
  return {
    sampleRate: audio.sampleRate,
    channels: audio.channels.map((ch) => ch.slice(from, to)),
  };
}

/** 線形フェードイン/アウト（秒指定）。両方 0 ならコピーを返す。 */
export function applyFades(
  audio: DecodedAudio,
  fadeInSec: number,
  fadeOutSec: number,
): DecodedAudio {
  const inFrames = Math.round(fadeInSec * audio.sampleRate);
  const outFrames = Math.round(fadeOutSec * audio.sampleRate);
  return {
    sampleRate: audio.sampleRate,
    channels: audio.channels.map((ch) => {
      const out = new Float32Array(ch);
      const n = out.length;
      for (let i = 0; i < Math.min(inFrames, n); i++) out[i] *= i / inFrames;
      for (let i = 0; i < Math.min(outFrames, n); i++) {
        out[n - 1 - i] *= i / outFrames;
      }
      return out;
    }),
  };
}

/** EdgeTX が正しく再生できるサンプリングレート（32000 を割り切るものだけ）。 */
export const EDGETX_SAMPLE_RATES = [32000, 16000, 8000] as const;
export type EdgeTxSampleRate = (typeof EDGETX_SAMPLE_RATES)[number];

export interface ConvertOptions {
  targetRate: EdgeTxSampleRate;
  /** 先に無音トリミングを行う */
  trim?: boolean;
  /** ピークノーマライズを行う（目標ピークは 0.99） */
  normalize?: boolean;
}

/**
 * EdgeTX 変換パイプライン: モノラル化 →（任意で無音トリミング）→ リサンプル
 * →（任意でノーマライズ）。出力はモノラル。
 * ファームウェアは 32000 Hz 固定再生で、32000 を割り切るレートしか正しく
 * 再生できないため、変換先は EDGETX_SAMPLE_RATES のいずれかに限る。
 */
export function convertForEdgeTX(input: DecodedAudio, opts: ConvertOptions): DecodedAudio {
  let mono: DecodedAudio = { sampleRate: input.sampleRate, channels: [mixToMono(input)] };
  if (opts.trim) mono = trimSilence(mono);
  let samples = resampleLinear(mono.channels[0], mono.sampleRate, opts.targetRate);
  if (opts.normalize) samples = peakNormalize(samples);
  return { sampleRate: opts.targetRate, channels: [samples] };
}
