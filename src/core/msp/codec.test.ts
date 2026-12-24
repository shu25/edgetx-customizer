import { describe, expect, it } from 'vitest';
import { MspFrameParser, encodeRequest, encodeResponse } from './codec';

describe('encodeRequest', () => {
  it('ペイロードなしフレームを正しく組み立てる (MSP_API_VERSION)', () => {
    // '$' 'M' '<' size=0 cmd=1 checksum=0^1=1
    expect([...encodeRequest(1)]).toEqual([0x24, 0x4d, 0x3c, 0x00, 0x01, 0x01]);
  });

  it('ペイロード付きフレームのチェックサムは XOR', () => {
    const frame = encodeRequest(10, new Uint8Array([0x41, 0x42]));
    // checksum = 2 ^ 10 ^ 0x41 ^ 0x42 = 0x0B
    expect(frame[frame.length - 1]).toBe(0x0b);
    expect([...frame.subarray(0, 5)]).toEqual([0x24, 0x4d, 0x3c, 0x02, 0x0a]);
  });

  it('コマンド範囲外とペイロード過大を拒否する', () => {
    expect(() => encodeRequest(256)).toThrow();
    expect(() => encodeRequest(1, new Uint8Array(256))).toThrow();
  });
});

describe('MspFrameParser', () => {
  it('応答フレームを往復できる', () => {
    const parser = new MspFrameParser();
    const frames = parser.push(encodeResponse(2, new TextEncoder().encode('BTFL')));
    expect(frames).toHaveLength(1);
    expect(frames[0].direction).toBe('response');
    expect(frames[0].code).toBe(2);
    expect(new TextDecoder().decode(frames[0].payload)).toBe('BTFL');
  });

  it('1 バイトずつの分割到着でもフレームが完成する', () => {
    const parser = new MspFrameParser();
    const bytes = encodeResponse(3, new Uint8Array([4, 5, 1]));
    let frames: ReturnType<MspFrameParser['push']> = [];
    for (let i = 0; i < bytes.length; i++) {
      frames = parser.push(bytes.subarray(i, i + 1));
      if (i < bytes.length - 1) expect(frames).toHaveLength(0);
    }
    expect(frames).toHaveLength(1);
    expect(frames[0].code).toBe(3);
    expect([...frames[0].payload]).toEqual([4, 5, 1]);
  });

  it('ゴミバイトの後でも再同期する', () => {
    const parser = new MspFrameParser();
    const junk = new Uint8Array([0x00, 0xff, 0x24, 0x58, 0x24, 0x4d, 0x58]); // "$X" や壊れた "$M" 含む
    expect(parser.push(junk)).toHaveLength(0);
    const frames = parser.push(encodeResponse(1, new Uint8Array([0, 1, 46])));
    expect(frames).toHaveLength(1);
    expect(frames[0].code).toBe(1);
  });

  it('エラーフレーム ($M!) を error として返す', () => {
    const parser = new MspFrameParser();
    const frames = parser.push(encodeResponse(150, new Uint8Array(0), true));
    expect(frames).toHaveLength(1);
    expect(frames[0].direction).toBe('error');
    expect(frames[0].code).toBe(150);
  });

  it('チェックサム不一致フレームを捨て、次の正常フレームを読む', () => {
    const parser = new MspFrameParser();
    const bad = encodeResponse(1, new Uint8Array([0, 1, 46]));
    bad[bad.length - 1] ^= 0xff;
    expect(parser.push(bad)).toHaveLength(0);
    expect(parser.droppedFrames).toBe(1);
    const frames = parser.push(encodeResponse(1, new Uint8Array([0, 1, 45])));
    expect(frames).toHaveLength(1);
    expect([...frames[0].payload]).toEqual([0, 1, 45]);
  });

  it('1 チャンクに複数フレームが入っていても全部返す', () => {
    const parser = new MspFrameParser();
    const a = encodeResponse(1, new Uint8Array([0, 1, 46]));
    const b = encodeResponse(2, new TextEncoder().encode('BTFL'));
    const joined = new Uint8Array(a.length + b.length);
    joined.set(a, 0);
    joined.set(b, a.length);
    const frames = parser.push(joined);
    expect(frames.map((f) => f.code)).toEqual([1, 2]);
  });

  it('ペイロード長 0 のフレームも扱える', () => {
    const parser = new MspFrameParser();
    const frames = parser.push(encodeResponse(10));
    expect(frames).toHaveLength(1);
    expect(frames[0].payload).toHaveLength(0);
  });
});
