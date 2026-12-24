import { describe, expect, it } from 'vitest';
import {
  applyFades,
  convertForEdgeTX,
  mixToMono,
  peakNormalize,
  peakOf,
  trimSilence,
} from './dsp';
import { decodeWav, encodeWav16, type DecodedAudio } from './wav';

function sine(rate: number, seconds: number, freq: number, amp: number): Float32Array {
  const n = Math.round(rate * seconds);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / rate);
  return out;
}

/** テスト用に任意ビット深度の PCM WAV を組み立てる。 */
function buildWav(opts: {
  format: 1 | 3;
  bits: number;
  channels: number;
  sampleRate: number;
  samples: number[]; // インターリーブ、-1..1
}): Uint8Array {
  const bytesPerSample = opts.bits / 8;
  const dataSize = opts.samples.length * bytesPerSample;
  const out = new Uint8Array(44 + dataSize);
  const view = new DataView(out.buffer);
  const cc = (off: number, s: string) => {
    for (let i = 0; i < 4; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  cc(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  cc(8, 'WAVE');
  cc(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, opts.format, true);
  view.setUint16(22, opts.channels, true);
  view.setUint32(24, opts.sampleRate, true);
  view.setUint32(28, opts.sampleRate * opts.channels * bytesPerSample, true);
  view.setUint16(32, opts.channels * bytesPerSample, true);
  view.setUint16(34, opts.bits, true);
  cc(36, 'data');
  view.setUint32(40, dataSize, true);
  let p = 44;
  for (const v of opts.samples) {
    if (opts.format === 3) {
      view.setFloat32(p, v, true);
    } else if (opts.bits === 8) {
      view.setUint8(p, Math.round(v * 127) + 128);
    } else if (opts.bits === 16) {
      view.setInt16(p, Math.round(v * 32767), true);
    } else if (opts.bits === 24) {
      let s = Math.round(v * 8388607);
      if (s < 0) s += 0x1000000;
      view.setUint8(p, s & 0xff);
      view.setUint8(p + 1, (s >> 8) & 0xff);
      view.setUint8(p + 2, (s >> 16) & 0xff);
    } else if (opts.bits === 32) {
      view.setInt32(p, Math.round(v * 2147483647), true);
    }
    p += bytesPerSample;
  }
  return out;
}

describe('decodeWav ビット深度', () => {
  const samples = [0, 0.5, -0.5, 0.25];
  it('8-bit PCM（符号なし）', () => {
    const wav = buildWav({ format: 1, bits: 8, channels: 1, sampleRate: 8000, samples });
    const decoded = decodeWav(wav);
    expect(decoded.sampleRate).toBe(8000);
    expect(decoded.channels).toHaveLength(1);
    expect(decoded.channels[0][1]).toBeCloseTo(0.5, 1);
    expect(decoded.channels[0][2]).toBeCloseTo(-0.5, 1);
  });
  it('24-bit PCM', () => {
    const wav = buildWav({ format: 1, bits: 24, channels: 1, sampleRate: 8000, samples });
    const decoded = decodeWav(wav);
    expect(decoded.channels[0][1]).toBeCloseTo(0.5, 3);
    expect(decoded.channels[0][2]).toBeCloseTo(-0.5, 3);
  });
  it('32-bit float', () => {
    const wav = buildWav({ format: 3, bits: 32, channels: 1, sampleRate: 8000, samples });
    const decoded = decodeWav(wav);
    expect(decoded.channels[0][1]).toBeCloseTo(0.5, 5);
    expect(decoded.channels[0][2]).toBeCloseTo(-0.5, 5);
  });
  it('WAV でない入力はエラー', () => {
    expect(() => decodeWav(new Uint8Array(64))).toThrow();
  });
});

describe('encodeWav16 → decodeWav ラウンドトリップ', () => {
  it('ステレオ 16-bit が往復でほぼ一致する', () => {
    const original: DecodedAudio = {
      sampleRate: 44100,
      channels: [sine(44100, 0.1, 440, 0.8), sine(44100, 0.1, 220, 0.4)],
    };
    const decoded = decodeWav(encodeWav16(original));
    expect(decoded.sampleRate).toBe(44100);
    expect(decoded.channels).toHaveLength(2);
    expect(decoded.channels[0].length).toBe(original.channels[0].length);
    for (let i = 0; i < original.channels[0].length; i += 97) {
      expect(decoded.channels[0][i]).toBeCloseTo(original.channels[0][i], 2);
      expect(decoded.channels[1][i]).toBeCloseTo(original.channels[1][i], 2);
    }
  });
});

describe('convertForEdgeTX', () => {
  it('44.1kHz ステレオ → 32kHz モノラル（長さ・ピーク）', () => {
    const input: DecodedAudio = {
      sampleRate: 44100,
      channels: [sine(44100, 0.5, 440, 0.8), sine(44100, 0.5, 440, 0.8)],
    };
    const out = convertForEdgeTX(input, { targetRate: 32000 });
    expect(out.sampleRate).toBe(32000);
    expect(out.channels).toHaveLength(1);
    // 0.5 秒 × 32000 = 16000 サンプル（±1% 許容）
    expect(Math.abs(out.channels[0].length - 16000)).toBeLessThanOrEqual(160);
    expect(peakOf(out.channels[0])).toBeGreaterThan(0.75);
    expect(peakOf(out.channels[0])).toBeLessThanOrEqual(0.81);
  });
  it('16kHz / 8kHz 変換も長さが合う', () => {
    const input: DecodedAudio = { sampleRate: 44100, channels: [sine(44100, 0.5, 440, 0.5)] };
    expect(convertForEdgeTX(input, { targetRate: 16000 }).channels[0].length).toBe(8000);
    expect(convertForEdgeTX(input, { targetRate: 8000 }).channels[0].length).toBe(4000);
  });
});

describe('peakNormalize', () => {
  it('目標ピークに到達する', () => {
    const samples = sine(8000, 0.1, 440, 0.25);
    const out = peakNormalize(samples, 0.99);
    expect(peakOf(out)).toBeCloseTo(0.99, 5);
  });
  it('無音はそのまま', () => {
    const out = peakNormalize(new Float32Array(100), 0.99);
    expect(peakOf(out)).toBe(0);
  });
});

describe('trimSilence', () => {
  it('前後の無音を取り除く', () => {
    const rate = 8000;
    const tone = sine(rate, 0.5, 440, 0.5);
    const silence = new Float32Array(rate / 4); // 0.25 秒
    const joined = new Float32Array(silence.length + tone.length + silence.length);
    joined.set(silence, 0);
    joined.set(tone, silence.length);
    joined.set(silence, silence.length + tone.length);
    const out = trimSilence({ sampleRate: rate, channels: [joined] });
    // 音声部は 0.5 秒 = 4000 フレーム前後になるはず
    expect(Math.abs(out.channels[0].length - 4000)).toBeLessThan(100);
  });
  it('ステレオでも同じ範囲で切り出す', () => {
    const rate = 8000;
    const tone = sine(rate, 0.25, 440, 0.5);
    const silence = new Float32Array(rate / 4);
    const ch = new Float32Array(silence.length + tone.length);
    ch.set(tone, silence.length);
    const out = trimSilence({ sampleRate: rate, channels: [ch, ch] });
    expect(out.channels[0].length).toBe(out.channels[1].length);
    expect(Math.abs(out.channels[0].length - 2000)).toBeLessThan(100);
  });
});

describe('applyFades / mixToMono', () => {
  it('フェードインで先頭が 0 になる', () => {
    const input: DecodedAudio = {
      sampleRate: 8000,
      channels: [new Float32Array(8000).fill(0.5)],
    };
    const out = applyFades(input, 0.1, 0.1);
    expect(out.channels[0][0]).toBe(0);
    expect(out.channels[0][7999]).toBe(0);
    expect(out.channels[0][4000]).toBeCloseTo(0.5, 5);
  });
  it('ミックスダウンは平均になる', () => {
    const input: DecodedAudio = {
      sampleRate: 8000,
      channels: [new Float32Array([1, -1]), new Float32Array([0.5, -0.5])],
    };
    const mono = mixToMono(input);
    expect(mono[0]).toBeCloseTo(0.75, 6);
    expect(mono[1]).toBeCloseTo(-0.75, 6);
  });
});
