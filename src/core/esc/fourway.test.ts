import { describe, expect, it } from 'vitest';
import {
  FourWayAck,
  FourWayAckError,
  FourWayClient,
  FourWayCommand,
  FourWayFrameParser,
  type FourWayFrame,
  crc16Xmodem,
  encodeFourWayRequest,
  type RawChannel,
} from './fourway';

// テスト側の独立した CRC-16/XMODEM 実装（検証用）。
// 外部既知ベクタ "123456789" → 0x31C3 で正しさを確認してから使う。
function crc16(bytes: readonly number[]): number {
  let crc = 0;
  for (const b of bytes) {
    crc ^= (b & 0xff) << 8;
    for (let i = 0; i < 8; i++) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc & 0xffff;
}

/** 応答フレーム（0x2E 始まり）を組み立てる。 */
function responseFrame(
  command: number,
  params: readonly number[],
  ack = 0,
  address = 0,
): Uint8Array {
  const body = [
    0x2e,
    command,
    (address >> 8) & 0xff,
    address & 0xff,
    params.length === 256 ? 0 : params.length,
    ...params,
    ack,
  ];
  const crc = crc16(body);
  return new Uint8Array([...body, (crc >> 8) & 0xff, crc & 0xff]);
}

describe('crc16Xmodem', () => {
  it('外部既知ベクタ "123456789" → 0x31C3 と一致する', () => {
    const bytes = new TextEncoder().encode('123456789');
    expect(crc16Xmodem(bytes)).toBe(0x31c3);
    expect(crc16([...bytes])).toBe(0x31c3);
  });

  it('空入力は 0', () => {
    expect(crc16Xmodem(new Uint8Array(0))).toBe(0);
  });
});

describe('encodeFourWayRequest', () => {
  it('パラメータなしコマンドは [0] の 1 バイトを送る形になる', () => {
    const frame = encodeFourWayRequest(FourWayCommand.INTERFACE_TEST_ALIVE);
    expect(frame[0]).toBe(0x2f);
    expect(frame[1]).toBe(0x30);
    expect(frame[2]).toBe(0);
    expect(frame[3]).toBe(0);
    expect(frame[4]).toBe(1); // PARAM_LEN
    expect(frame[5]).toBe(0); // ダミーパラメータ
    expect(frame.length).toBe(8);
    const crc = crc16([...frame.subarray(0, 6)]);
    expect(frame[6]).toBe((crc >> 8) & 0xff);
    expect(frame[7]).toBe(crc & 0xff);
  });

  it('アドレスとパラメータが正しい位置に入る', () => {
    const frame = encodeFourWayRequest(
      FourWayCommand.DEVICE_READ,
      new Uint8Array([0x70]),
      0x1a00,
    );
    expect([...frame.subarray(0, 6)]).toEqual([0x2f, 0x3a, 0x1a, 0x00, 0x01, 0x70]);
  });
});

describe('FourWayFrameParser', () => {
  it('バイト分割されてもフレームを復元できる', () => {
    const parser = new FourWayFrameParser();
    const wire = responseFrame(0x32, [...new TextEncoder().encode('m4wFCIntf')]);
    let frames: FourWayFrame[] = [];
    for (const b of wire) frames = frames.concat(parser.push(new Uint8Array([b])));
    expect(frames).toHaveLength(1);
    expect(frames[0].command).toBe(0x32);
    expect(frames[0].ack).toBe(0);
    expect(new TextDecoder().decode(frames[0].params)).toBe('m4wFCIntf');
  });

  it('ゴミバイトから再同期する', () => {
    const parser = new FourWayFrameParser();
    const wire = responseFrame(0x31, [108]);
    const frames = parser.push(new Uint8Array([0x00, 0x99, 0x13, ...wire]));
    expect(frames).toHaveLength(1);
    expect(frames[0].params[0]).toBe(108);
  });

  it('0x2E を含むゴミの後ろの正常フレームも、CRC 不一致を経て再同期できる', () => {
    // ゴミの 0x2E から始まる「偽フレーム」は長さが短く CRC が合わないため
    // 破棄され、その後ろの本物のフレームが受理される
    const parser = new FourWayFrameParser();
    const good = responseFrame(0x31, [108]);
    const junk = new Uint8Array([0x2e, 0x77, 0x00, 0x00, 0x01, 0x55, 0x00, 0x12, 0x34]);
    const frames = parser.push(new Uint8Array([...junk, ...good]));
    expect(frames).toHaveLength(1);
    expect(frames[0].params[0]).toBe(108);
  });

  it('CRC 不一致フレームは破棄し、次の正常フレームを受理する', () => {
    const parser = new FourWayFrameParser();
    const good = responseFrame(0x31, [108]);
    const bad = new Uint8Array(good);
    bad[bad.length - 1] ^= 0xff; // CRC を壊す
    const frames = parser.push(new Uint8Array([...bad, ...good]));
    expect(parser.droppedFrames).toBe(1);
    expect(frames).toHaveLength(1);
    expect(frames[0].params[0]).toBe(108);
  });

  it('PARAM_LEN 0 は 256 バイトとして扱う', () => {
    const parser = new FourWayFrameParser();
    const params = new Array(256).fill(0x5a);
    const frames = parser.push(responseFrame(0x3a, params, 0, 0x1a00));
    expect(frames).toHaveLength(1);
    expect(frames[0].params).toHaveLength(256);
    expect(frames[0].address).toBe(0x1a00);
  });
});

/** スクリプト応答するインメモリ RawChannel。 */
class ScriptedChannel implements RawChannel {
  readonly sent: number[] = [];
  private readonly listeners = new Set<(chunk: Uint8Array) => void>();

  constructor(
    private readonly responder: (request: Uint8Array) => Uint8Array | null,
  ) {}

  subscribe(listener: (chunk: Uint8Array) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async write(data: Uint8Array): Promise<void> {
    this.sent.push(data[1]);
    const response = this.responder(data);
    if (!response) return;
    // 3 バイトずつ分割して届ける
    void (async () => {
      for (let i = 0; i < response.length; i += 3) {
        for (const l of this.listeners) l(response.subarray(i, i + 3));
        await new Promise((r) => setTimeout(r, 0));
      }
    })();
  }
}

describe('FourWayClient', () => {
  it('インターフェース名とプロトコルバージョンを取得できる', async () => {
    const channel = new ScriptedChannel((req) => {
      if (req[1] === 0x32) {
        return responseFrame(0x32, [...new TextEncoder().encode('m4wFCIntf')]);
      }
      if (req[1] === 0x31) return responseFrame(0x31, [108]);
      return null;
    });
    const client = new FourWayClient(channel);
    expect(await client.getInterfaceName(1000)).toBe('m4wFCIntf');
    expect(await client.getProtocolVersion(1000)).toBe(108);
    client.close();
  });

  it('initFlash の DeviceInfo を解釈できる（署名はリトルエンディアン）', async () => {
    const channel = new ScriptedChannel((req) => {
      if (req[1] === 0x37) return responseFrame(0x37, [0xb2, 0xe8, 0x1c, 0x01]);
      return null;
    });
    const client = new FourWayClient(channel);
    const info = await client.initFlash(0, 1000);
    expect(info.signature).toBe(0xe8b2);
    expect(info.input).toBe(0x1c);
    expect(info.interfaceMode).toBe(1);
    client.close();
  });

  it('ACK エラーは FourWayAckError として伝播する', async () => {
    const channel = new ScriptedChannel((req) => {
      if (req[1] === 0x37) {
        return responseFrame(0x37, [0, 0, 0, 0], FourWayAck.I_INVALID_CHANNEL);
      }
      return null;
    });
    const client = new FourWayClient(channel);
    const err = await client.initFlash(9, 1000).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FourWayAckError);
    expect((err as FourWayAckError).ack).toBe(FourWayAck.I_INVALID_CHANNEL);
    client.close();
  });

  it('readFlash は 255 バイトごとに分割し、アドレスを進める', async () => {
    const reads: { address: number; length: number }[] = [];
    const channel = new ScriptedChannel((req) => {
      if (req[1] !== 0x3a) return null;
      const address = (req[2] << 8) | req[3];
      const length = req[5];
      reads.push({ address, length });
      const params = Array.from({ length }, (_, i) => (address + i) & 0xff);
      return responseFrame(0x3a, params, 0, address);
    });
    const client = new FourWayClient(channel);
    const data = await client.readFlash(0x1000, 300, 1000);
    expect(data).toHaveLength(300);
    expect(reads).toEqual([
      { address: 0x1000, length: 255 },
      { address: 0x10ff, length: 45 },
    ]);
    expect(data[0]).toBe(0x00);
    expect(data[255]).toBe(0xff);
    expect(data[299]).toBe((0x1000 + 299) & 0xff);
    client.close();
  });

  it('exit は応答が無くても例外にせず false を返す', async () => {
    const channel = new ScriptedChannel(() => null);
    const client = new FourWayClient(channel);
    await expect(client.exit(50)).resolves.toBe(false);
    client.close();
  });

  it('exit は応答があれば true を返す', async () => {
    const channel = new ScriptedChannel((req) => {
      if (req[1] === 0x34) return responseFrame(0x34, [0]);
      return null;
    });
    const client = new FourWayClient(channel);
    await expect(client.exit(1000)).resolves.toBe(true);
    client.close();
  });
});

describe('読み取り専用の担保（4way コマンド定義）', () => {
  it('FourWayCommand には読み取り系コマンドしか存在しない', () => {
    // 0x30 TestAlive / 0x31 GetVersion / 0x32 GetName / 0x33 GetVersion /
    // 0x34 Exit / 0x37 InitFlash / 0x3A DeviceRead のみ。
    // 書き込み系（0x38 EraseAll / 0x39 PageErase / 0x3B Write /
    // 0x3E WriteEEprom / 0x40 Verify）と状態変更系（0x35 Reset /
    // 0x3C C2CK_LOW / 0x3F SetMode）は定義自体に含めない。
    expect(Object.values(FourWayCommand).sort((a, b) => a - b)).toEqual([
      0x30, 0x31, 0x32, 0x33, 0x34, 0x37, 0x3a,
    ]);
  });
});
