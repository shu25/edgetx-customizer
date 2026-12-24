// WAV ファイルのデコード / エンコード（純粋関数、Node でもテスト可能）。
// 対応入力: PCM 8/16/24/32-bit（符号付き、8-bit のみ符号なし）と IEEE float 32-bit。
// 出力は 16-bit PCM のみ（EdgeTX の配布形式が 16-bit PCM WAV のため）。

/** デコード済み音声。チャンネルごとの planar 配列、サンプル値は -1.0 〜 +1.0。 */
export interface DecodedAudio {
  sampleRate: number;
  channels: Float32Array[];
}

function fourCc(view: DataView, offset: number): string {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3),
  );
}

/** WAV バイト列をデコードする。WAV でない、または未対応形式の場合は Error を投げる。 */
export function decodeWav(bytes: Uint8Array): DecodedAudio {
  if (bytes.length < 44) throw new Error('WAV ヘッダが短すぎます');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (fourCc(view, 0) !== 'RIFF' || fourCc(view, 8) !== 'WAVE') {
    throw new Error('RIFF/WAVE 形式ではありません');
  }

  let fmt: {
    audioFormat: number;
    channels: number;
    sampleRate: number;
    bitsPerSample: number;
  } | null = null;
  let dataOffset = -1;
  let dataLength = 0;

  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const id = fourCc(view, offset);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === 'fmt ') {
      const audioFormat = view.getUint16(body, true);
      const channels = view.getUint16(body + 2, true);
      const sampleRate = view.getUint32(body + 4, true);
      const bitsPerSample = view.getUint16(body + 14, true);
      let effectiveFormat = audioFormat;
      // WAVE_FORMAT_EXTENSIBLE(0xFFFE): SubFormat GUID の先頭 2 バイトが実フォーマット。
      if (audioFormat === 0xfffe && size >= 40) {
        effectiveFormat = view.getUint16(body + 24, true);
      }
      fmt = { audioFormat: effectiveFormat, channels, sampleRate, bitsPerSample };
    } else if (id === 'data') {
      dataOffset = body;
      dataLength = Math.min(size, bytes.length - body);
    }
    offset = body + size + (size % 2); // チャンクは偶数境界にパディングされる
  }

  if (!fmt) throw new Error('fmt チャンクがありません');
  if (dataOffset < 0) throw new Error('data チャンクがありません');
  const { audioFormat, channels, sampleRate, bitsPerSample } = fmt;
  if (channels < 1) throw new Error('チャンネル数が不正です');
  if (audioFormat !== 1 && audioFormat !== 3) {
    throw new Error(`未対応の WAV フォーマットです (format=${audioFormat})`);
  }
  const bytesPerSample = bitsPerSample / 8;
  if (!Number.isInteger(bytesPerSample) || bytesPerSample < 1 || bytesPerSample > 4) {
    throw new Error(`未対応のビット深度です (${bitsPerSample} bit)`);
  }
  if (audioFormat === 3 && bitsPerSample !== 32) {
    throw new Error('float WAV は 32-bit のみ対応します');
  }
  if (audioFormat === 1 && ![8, 16, 24, 32].includes(bitsPerSample)) {
    throw new Error(`未対応のビット深度です (${bitsPerSample} bit)`);
  }

  const frameCount = Math.floor(dataLength / (bytesPerSample * channels));
  const out: Float32Array[] = Array.from({ length: channels }, () => new Float32Array(frameCount));
  for (let frame = 0; frame < frameCount; frame++) {
    for (let ch = 0; ch < channels; ch++) {
      const p = dataOffset + (frame * channels + ch) * bytesPerSample;
      let v: number;
      if (audioFormat === 3) {
        v = view.getFloat32(p, true);
      } else if (bitsPerSample === 8) {
        v = (view.getUint8(p) - 128) / 128; // 8-bit PCM は符号なし
      } else if (bitsPerSample === 16) {
        v = view.getInt16(p, true) / 32768;
      } else if (bitsPerSample === 24) {
        let s = view.getUint8(p) | (view.getUint8(p + 1) << 8) | (view.getUint8(p + 2) << 16);
        if (s & 0x800000) s -= 0x1000000; // 符号拡張
        v = s / 8388608;
      } else {
        v = view.getInt32(p, true) / 2147483648;
      }
      out[ch][frame] = v;
    }
  }
  return { sampleRate, channels: out };
}

/** 16-bit PCM WAV にエンコードする。サンプルは [-1, 1] にクランプされる。 */
export function encodeWav16(audio: DecodedAudio): Uint8Array {
  const numCh = audio.channels.length;
  const frames = numCh > 0 ? audio.channels[0].length : 0;
  const dataSize = frames * numCh * 2;
  const out = new Uint8Array(44 + dataSize);
  const view = new DataView(out.buffer);
  const writeCc = (off: number, s: string) => {
    for (let i = 0; i < 4; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeCc(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeCc(8, 'WAVE');
  writeCc(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numCh, true);
  view.setUint32(24, audio.sampleRate, true);
  view.setUint32(28, audio.sampleRate * numCh * 2, true);
  view.setUint16(32, numCh * 2, true);
  view.setUint16(34, 16, true);
  writeCc(36, 'data');
  view.setUint32(40, dataSize, true);
  let p = 44;
  for (let frame = 0; frame < frames; frame++) {
    for (let ch = 0; ch < numCh; ch++) {
      const v = Math.max(-1, Math.min(1, audio.channels[ch][frame]));
      view.setInt16(p, Math.round(v * 32767), true);
      p += 2;
    }
  }
  return out;
}
