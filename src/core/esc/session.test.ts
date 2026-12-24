import { describe, expect, it } from 'vitest';
import { encodeResponse } from '../msp/codec';
import { MspCommand } from '../msp/messages';
import { MspSession } from '../msp/session';
import type { ChunkListener, Transport } from '../msp/transport';
import { blheliSFixture, bluejayFixture } from './fixtures';
import { EscInspector } from './session';

// テスト側の独立した CRC-16/XMODEM 実装（フェイク FC のフレーム検証・生成用）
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

const ESC_COUNT = 4;
// ESC 構成: 0=Bluejay (BB2), 1=未接続, 2=署名不明の SiLabs, 3=BLHeli_S (BB1)
const DEVICE_INFOS: Record<number, { info: number[]; ack: number }> = {
  0: { info: [0xb2, 0xe8, 0x1c, 0x01], ack: 0x00 },
  1: { info: [0x00, 0x00, 0x00, 0x00], ack: 0x0f }, // Betaflight は未接続時に ACK_D_GENERAL_ERROR
  2: { info: [0x34, 0x12, 0x00, 0x01], ack: 0x00 },
  3: { info: [0xb1, 0xe8, 0x00, 0x01], ack: 0x00 },
};
const EEPROM_BASE = 0x1a00;

/**
 * バイトレベルで Betaflight FC + ESC 群を再現する疑似トランスポート。
 * MSP では API_VERSION / SET_PASSTHROUGH に応答し、パススルー後は
 * 4way フレームを解釈して serial_4way.c と同じ形式で応答する。
 */
class FakeEscFcTransport implements Transport {
  readonly mspLog: number[] = [];
  readonly fourWayLog: number[] = [];
  private readonly listeners = new Set<ChunkListener>();
  private fourWay = false;

  constructor(private readonly escCount = ESC_COUNT) {}
  private rawBuffer: number[] = [];
  private selectedEsc = -1;
  private readonly eeproms = new Map<number, Uint8Array>([
    [0, bluejayFixture()],
    [3, blheliSFixture()],
  ]);

  subscribe(listener: ChunkListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async close(): Promise<void> {
    this.listeners.clear();
  }

  private emit(bytes: Uint8Array): void {
    void (async () => {
      for (let i = 0; i < bytes.length; i += 3) {
        for (const l of this.listeners) l(bytes.subarray(i, i + 3));
        await new Promise((r) => setTimeout(r, 0));
      }
    })();
  }

  async write(data: Uint8Array): Promise<void> {
    if (data[0] === 0x24 && data[1] === 0x4d) {
      // MSP フレーム ('$M<')
      this.handleMsp(data);
      return;
    }
    if (this.fourWay) {
      this.rawBuffer.push(...data);
      this.drainFourWay();
    }
  }

  private handleMsp(data: Uint8Array): void {
    const code = data[4];
    this.mspLog.push(code);
    if (code === MspCommand.API_VERSION) {
      this.emit(encodeResponse(code, new Uint8Array([0, 1, 46])));
    } else if (code === MspCommand.SET_PASSTHROUGH) {
      this.fourWay = true;
      this.rawBuffer = [];
      this.emit(encodeResponse(code, new Uint8Array([this.escCount])));
    } else {
      this.emit(encodeResponse(code, new Uint8Array(0), true));
    }
  }

  private drainFourWay(): void {
    for (;;) {
      const start = this.rawBuffer.indexOf(0x2f);
      if (start < 0) {
        this.rawBuffer = [];
        return;
      }
      if (start > 0) this.rawBuffer.splice(0, start);
      if (this.rawBuffer.length < 5) return;
      const paramLen = this.rawBuffer[4] === 0 ? 256 : this.rawBuffer[4];
      const total = 5 + paramLen + 2;
      if (this.rawBuffer.length < total) return;
      const frame = this.rawBuffer.slice(0, total);
      this.rawBuffer.splice(0, total);
      const expected = (frame[total - 2] << 8) | frame[total - 1];
      if (crc16(frame.slice(0, total - 2)) !== expected) continue; // CRC 不一致は無視
      this.handleFourWay(frame[1], (frame[2] << 8) | frame[3], frame.slice(5, 5 + paramLen));
    }
  }

  private respondFourWay(command: number, address: number, params: number[], ack: number): void {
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
    this.emit(new Uint8Array([...body, (crc >> 8) & 0xff, crc & 0xff]));
  }

  private handleFourWay(command: number, address: number, params: number[]): void {
    this.fourWayLog.push(command);
    switch (command) {
      case 0x32: // InterfaceGetName
        this.respondFourWay(command, address, [...new TextEncoder().encode('m4wFCIntf')], 0);
        break;
      case 0x31: // ProtocolGetVersion
        this.respondFourWay(command, address, [108], 0);
        break;
      case 0x33: // InterfaceGetVersion
        this.respondFourWay(command, address, [20, 7], 0);
        break;
      case 0x30: // InterfaceTestAlive
        this.respondFourWay(command, address, [0], 0);
        break;
      case 0x37: {
        // DeviceInitFlash
        const entry = DEVICE_INFOS[params[0]];
        if (!entry) {
          this.respondFourWay(command, address, [0, 0, 0, 0], 0x08);
          break;
        }
        this.selectedEsc = params[0];
        this.respondFourWay(command, address, entry.info, entry.ack);
        break;
      }
      case 0x3a: {
        // DeviceRead: 現在選択中の ESC の EEPROM から返す
        const eeprom = this.eeproms.get(this.selectedEsc);
        const length = params[0] === 0 ? 256 : params[0];
        if (!eeprom) {
          this.respondFourWay(command, address, [0], 0x0f);
          break;
        }
        const offset = address - EEPROM_BASE;
        const data = Array.from(eeprom.subarray(offset, offset + length));
        this.respondFourWay(command, address, data, 0);
        break;
      }
      case 0x34: // InterfaceExit: 応答して MSP モードへ戻る
        this.respondFourWay(command, address, [0], 0);
        this.fourWay = false;
        break;
      default:
        this.respondFourWay(command, address, [0], 0x02);
    }
  }
}

describe('EscInspector.inspect', () => {
  it('4 台の ESC を識別し、Bluejay の設定をパースして MSP へ復帰する', async () => {
    const fake = new FakeEscFcTransport();
    const session = new MspSession(fake);
    const inspector = new EscInspector(session);
    const outcome = await inspector.inspect(2000);

    expect(outcome.error).toBeNull();
    expect(outcome.escCount).toBe(4);
    expect(outcome.interfaceName).toBe('m4wFCIntf');
    expect(outcome.protocolVersion).toBe(108);
    expect(outcome.interfaceVersion).toEqual({ hi: 20, lo: 7 });

    // ESC 1: Bluejay (EFM8BB21x)
    const bluejay = outcome.escs[0];
    expect(bluejay.connected).toBe(true);
    expect(bluejay.signature).toBe(0xe8b2);
    expect(bluejay.input).toBe(0x1c);
    expect(bluejay.interfaceMode).toBe(1);
    expect(bluejay.mcu?.name).toBe('EFM8BB21x');
    expect(bluejay.firmwareKind).toBe('bluejay');
    expect(bluejay.header?.version).toBe('0.19');
    expect(bluejay.header?.name).toBe('Bluejay');
    expect(bluejay.settingsAddress).toBe(0x1a00);
    expect(bluejay.settingsRaw).toHaveLength(0xff);
    const dir = bluejay.settings?.find((s) => s.key === 'MOTOR_DIRECTION');
    expect(dir?.display).toBe('Reversed（逆転）');

    // ESC 2: 未接続（Betaflight は InitFlash に ACK_D_GENERAL_ERROR を返す）
    const absent = outcome.escs[1];
    expect(absent.connected).toBe(false);
    expect(absent.error).toContain('ACK_D_GENERAL_ERROR');

    // ESC 3: 署名不明の SiLabs → 識別のみ、設定は読まない
    const unknown = outcome.escs[2];
    expect(unknown.connected).toBe(true);
    expect(unknown.signature).toBe(0x1234);
    expect(unknown.mcu).toBeNull();
    expect(unknown.firmwareKind).toBe('silabs-unknown');
    expect(unknown.settingsRaw).toBeNull();
    expect(unknown.note).toContain('未確認');

    // ESC 4: BLHeli_S (EFM8BB10x) → ヘッダのみ、詳細パースなし
    const blheliS = outcome.escs[3];
    expect(blheliS.firmwareKind).toBe('blheli_s');
    expect(blheliS.header?.version).toBe('16.7');
    expect(blheliS.header?.name).toBe('BLHeli_S');
    expect(blheliS.settings).toBeNull();
    expect(blheliS.settingsRaw).toHaveLength(0x70);

    // 終了手続き: Exit に応答があり、MSP が復帰している
    expect(outcome.exitAcknowledged).toBe(true);
    expect(outcome.mspRestored).toBe(true);
    expect(session.inPassthrough).toBe(false);

    // inspect 後も MSP リクエストが使える
    const api = await session.request(MspCommand.API_VERSION, undefined, 1000);
    expect(api[1]).toBe(1);
    expect(api[2]).toBe(46);

    // 送信した MSP コマンド: パススルー開始と API_VERSION（復帰確認＋本テスト）だけ
    expect(fake.mspLog).toEqual([245, 1, 1]);
    // 送信した 4way コマンドは読み取り系のみ（完全な集合で照合）
    expect(new Set(fake.fourWayLog)).toEqual(new Set([0x30, 0x31, 0x32, 0x33, 0x34, 0x37, 0x3a]));
    // DeviceRead の回数: Bluejay 2 回（0x70 + 0xFF）+ BLHeli_S 1 回 = 3 回
    expect(fake.fourWayLog.filter((c) => c === 0x3a)).toHaveLength(3);

    await session.close();
  });

  it('ESC が 0 台でもパススルーを終了して MSP へ復帰する', async () => {
    const fake = new FakeEscFcTransport(0);
    const session = new MspSession(fake);
    const inspector = new EscInspector(session);
    const outcome = await inspector.inspect(2000);
    expect(outcome.error).toBeNull();
    expect(outcome.escCount).toBe(0);
    expect(outcome.escs).toEqual([]);
    expect(outcome.exitAcknowledged).toBe(true);
    expect(outcome.mspRestored).toBe(true);
    await session.close();
  });
});
