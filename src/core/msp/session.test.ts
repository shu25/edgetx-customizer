import { describe, expect, it } from 'vitest';
import { encodeResponse } from './codec';
import { MspCommand } from './messages';
import { MspSession, MspTimeoutError, cleanCliOutput } from './session';
import type { ChunkListener, Transport } from './transport';

// ---- バイト列ビルダ（疑似 FC の応答ペイロード構築用） ----
class Builder {
  private readonly bytes: number[] = [];
  u8(v: number): this {
    this.bytes.push(v & 0xff);
    return this;
  }
  u16(v: number): this {
    return this.u8(v).u8(v >> 8);
  }
  u32(v: number): this {
    return this.u8(v).u8(v >> 8).u8(v >> 16).u8(v >> 24);
  }
  raw(bs: Iterable<number>): this {
    for (const b of bs) this.bytes.push(b);
    return this;
  }
  text(s: string): this {
    for (let i = 0; i < s.length; i++) this.bytes.push(s.charCodeAt(i));
    return this;
  }
  lengthText(s: string): this {
    return this.u8(s.length).text(s);
  }
  build(): Uint8Array {
    return new Uint8Array(this.bytes);
  }
}

const DIFF_LINES = [
  '# Betaflight / STM32F405 (S405) 4.5.1',
  '',
  '# resource',
  'resource BEEPER 1 A14',
  '',
  '# set',
  'set gyro_lpf1_static_hz = 250',
  'set dterm_lpf1_static_hz = 0',
];

const EXPECTED_BACKUP =
  '# Betaflight / STM32F405 (S405) 4.5.1\n' +
  '\n' +
  '# resource\n' +
  'resource BEEPER 1 A14\n' +
  '\n' +
  '# set\n' +
  'set gyro_lpf1_static_hz = 250\n' +
  'set dterm_lpf1_static_hz = 0\n';

interface FakeOptions {
  /** true なら一切応答しない（タイムアウト試験用）。 */
  silent?: boolean;
  /** true なら MSP_STATUS_EX に $M! エラー応答を返す（フォールバック試験用）。 */
  statusExError?: boolean;
  /** MSP API のマイナーバージョン（既定 46）。RC_TUNING / OSD / VTX の世代切替用。 */
  apiMinor?: number;
  /** true なら MSP_PIDNAMES に $M! エラー応答を返す（フォールバック試験用）。 */
  pidNamesError?: boolean;
}

/**
 * スクリプト化された疑似 Betaflight FC。
 * MSP 要求には正しいフレームで応答し、'#' で CLI に入り、
 * 'diff all' にはエコー＋分割された出力＋プロンプトを返す。
 */
class FakeFcTransport implements Transport {
  readonly requestLog: number[] = [];
  private readonly listeners = new Set<ChunkListener>();
  private cli = false;
  private cliText = '';

  constructor(private readonly options: FakeOptions = {}) {}

  subscribe(listener: ChunkListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async close(): Promise<void> {
    this.listeners.clear();
  }

  private emit(bytes: Uint8Array, chunkSize = 3): void {
    void (async () => {
      for (let i = 0; i < bytes.length; i += chunkSize) {
        for (const l of this.listeners) l(bytes.subarray(i, i + chunkSize));
        await new Promise((r) => setTimeout(r, 0));
      }
    })();
  }

  private emitText(text: string): void {
    // 行単位のチャンクで送る（行の途中で "# " だけが残る分割はしない）
    const chunks = text.split(/(?<=\n)/).filter((s) => s.length > 0);
    void (async () => {
      for (const chunk of chunks) {
        const bytes = new TextEncoder().encode(chunk);
        for (const l of this.listeners) l(bytes);
        await new Promise((r) => setTimeout(r, 0));
      }
    })();
  }

  async write(data: Uint8Array): Promise<void> {
    if (this.options.silent) return;
    if (this.cli) {
      this.cliText += new TextDecoder().decode(data);
      if (!this.cliText.includes('\n')) return;
      const line = this.cliText.trim();
      this.cliText = '';
      if (line === 'diff all') {
        this.emitText(`diff all\r\n${DIFF_LINES.join('\r\n')}\r\n# `);
      } else if (line === 'exit') {
        this.cli = false;
      }
      return;
    }
    if (data.length === 1 && data[0] === 0x23) {
      // '#' → CLI モード
      this.cli = true;
      this.emitText("\r\nEntering CLI Mode, type 'exit' to return, or 'help'\r\n\r\n# ");
      return;
    }
    // MSP 要求フレーム: '$' 'M' '<' size code ...
    if (data[0] !== 0x24 || data[1] !== 0x4d || data[2] !== 0x3c) return;
    const code = data[4];
    this.requestLog.push(code);
    const reqPayload = data.subarray(5, 5 + data[3]);
    const payload = this.payloadFor(code, reqPayload);
    if (payload === null) {
      this.emit(encodeResponse(code, new Uint8Array(0), true));
    } else {
      this.emit(encodeResponse(code, payload));
    }
  }

  private payloadFor(code: number, reqPayload: Uint8Array): Uint8Array | null {
    const minor = this.options.apiMinor ?? 46;
    switch (code) {
      case MspCommand.API_VERSION:
        return new Builder().u8(0).u8(1).u8(minor).build();
      case MspCommand.FC_VARIANT:
        return new Builder().text('BTFL').build();
      case MspCommand.FC_VERSION:
        return new Builder().u8(4).u8(5).u8(1).build();
      case MspCommand.BOARD_INFO:
        return new Builder()
          .text('S405')
          .u16(0)
          .u8(0)
          .u8(0)
          .lengthText('STM32F405')
          .lengthText('MAMBA F405')
          .lengthText('DIAT')
          .raw(new Uint8Array(32).fill(0xab))
          .u8(3) // mcuTypeId
          .u8(1) // configurationState (API 1.42+)
          .u16(8000) // sampleRateHz (API 1.43+)
          .u32(0) // configurationProblems
          .build();
      case MspCommand.NAME:
        return new Builder().text('TinyWhoop65').build();
      case MspCommand.STATUS_EX: {
        if (this.options.statusExError) return null;
        return new Builder()
          .u16(125)
          .u16(0)
          .u16(45)
          .u32(0)
          .u8(0)
          .u16(12) // cpuLoad
          .u8(3)
          .u8(0)
          .u8(4)
          .raw([0, 0, 0, 0]) // flight mode flags
          .u8(5)
          .u32(0) // armingDisableFlags
          .u8(0) // configStateFlag
          .u16(48) // cpuTemp (API 1.46+、単位は °C)
          .build();
      }
      case MspCommand.STATUS:
        return new Builder().u16(125).u16(0).u16(45).u32(0).u8(0).build();
      case MspCommand.PID:
        // PID_ITEM_COUNT(5) × {P,I,D}: ROLL / PITCH / YAW / LEVEL / MAG
        return new Builder()
          .u8(45).u8(80).u8(40)
          .u8(47).u8(84).u8(46)
          .u8(45).u8(80).u8(0)
          .u8(40).u8(90).u8(0)
          .u8(12).u8(0).u8(0)
          .build();
      case MspCommand.PIDNAMES:
        if (this.options.pidNamesError) return null;
        return new Builder().text('ROLL;PITCH;YAW;LEVEL;MAG;').build();
      case MspCommand.RC_TUNING: {
        const b = new Builder()
          .u8(100) // rcRates[ROLL]
          .u8(0) // rcExpo[ROLL]
          .u8(70).u8(70).u8(60) // rates[R,P,Y]
          .u8(minor >= 45 ? 0 : 30) // dynThrPID (<1.45) / 0 プレースホルダ (>=1.45)
          .u8(50) // thrMid8
          .u8(0) // thrExpo8
          .u16(minor >= 45 ? 0 : 1050) // tpa_breakpoint / プレースホルダ
          .u8(0) // rcExpo[YAW]
          .u8(100) // rcRates[YAW]
          .u8(100) // rcRates[PITCH]
          .u8(0); // rcExpo[PITCH]
        if (minor >= 41) b.u8(1).u8(90); // throttle_limit: SCALE / 90%
        if (minor >= 42) b.u16(0).u16(800).u16(0); // rate_limit[R,P,Y]
        if (minor >= 43) b.u8(3); // rates_type: ACTUAL
        if (minor >= 47) b.u8(55); // throttle_hover
        return b.build();
      }
      case MspCommand.OSD_CONFIG: {
        const b = new Builder()
          .u8(0x31) // flags: OSD 機能 + MAX7456 + デバイス検出
          .u8(1) // video_system: PAL
          .u8(1) // units: METRIC
          .u8(30) // rssi_alarm
          .u16(0) // cap_alarm
          .u8(0) // obsolete
          .u8(4) // OSD_ITEM_COUNT（フェイクでは 4 項目だけ返す）
          .u16(100) // alt_alarm
          // item_pos: x = pos&0x1F | (pos&0x400)>>5, y = (pos>>5)&0x1F,
          // プロファイル可視 = bit11+p
          .u16(2 | (1 << 5) | (1 << 11)) // [0] RSSI_VALUE: (2,1) P1 表示
          .u16(20 | (1 << 5) | (1 << 11) | (1 << 12)) // [1] MAIN_BATT_VOLTAGE: (20,1) P1/P2 表示
          .u16(15 | (8 << 5)) // [2] CROSSHAIRS: (15,8) 非表示
          .u16(8 | (2 << 5) | (1 << 10) | (1 << 11)) // [3] ARTIFICIAL_HORIZON: HD 拡張で x=40, (40,2) P1 表示
          .u8(3) // OSD_STAT_COUNT
          .u8(1).u8(0).u8(1) // stat states: RTC_DATE_TIME と TIMER_2 が有効
          .u8(2) // OSD_TIMER_COUNT
          .u16(1 | (1 << 4) | (5 << 8)) // timer1: TOTAL_ARMED / HUNDREDTHS / 5 分
          .u16(0) // timer2: ON / SECOND / 0 分
          .u16(0x2024) // enabledWarnings 下位（旧互換）
          .u8(19) // OSD_WARNING_COUNT
          .u32((1 << 2) | (1 << 5) | (1 << 13)) // enabledWarnings: BATTERY_WARNING, CRASH_FLIP, RSSI
          .u8(3) // profile count
          .u8(1) // selected profile（ワイヤは 1 起点）
          .u8(0); // overlay_radio_mode
        if (minor >= 43) b.u8(24).u8(11); // camera frame (API 1.43+)
        if (minor >= 46) b.u16(50); // link_quality_alarm (API 1.46+)
        return b.build();
      }
      case MspCommand.VTX_CONFIG: {
        const b = new Builder()
          .u8(4) // type: TRAMP
          .u8(1) // band（0 起点）= テーブルの RACEBAND
          .u8(2) // channel（0 起点）
          .u8(1) // power（0 起点）= レベル 2
          .u8(0) // pitMode OFF
          .u16(5732) // frequency MHz
          .u8(1) // deviceReady
          .u8(0); // lowPowerDisarm
        if (minor >= 42) {
          b.u16(5740) // pitModeFrequency
            .u8(1) // tableAvailable
            .u8(2) // tableBands
            .u8(3) // tableChannels
            .u8(2); // tablePowerLevels
        }
        return b.build();
      }
      case MspCommand.VTXTABLE_BAND: {
        const band = reqPayload[0];
        if (band === 1) {
          return new Builder()
            .u8(1)
            .u8(16) // nameLength（固定長 + NUL パディングを再現）
            .text('BOSCAM A')
            .raw(new Uint8Array(8))
            .text('A')
            .u8(1) // factory
            .u8(3) // channelCount
            .u16(5865).u16(5845).u16(5825)
            .build();
        }
        if (band === 2) {
          return new Builder()
            .u8(2)
            .u8(16)
            .text('RACEBAND')
            .raw(new Uint8Array(8))
            .text('R')
            .u8(1)
            .u8(3)
            .u16(5658).u16(5695).u16(5732)
            .build();
        }
        return null;
      }
      case MspCommand.VTXTABLE_POWERLEVEL: {
        const level = reqPayload[0];
        if (level === 1) return new Builder().u8(1).u16(25).u8(2).text('25').build();
        if (level === 2) return new Builder().u8(2).u16(200).u8(3).text('200').build();
        return null;
      }
      default:
        return null;
    }
  }
}

describe('MspSession.readInfo', () => {
  it('疑似 FC から識別情報一式を読み取れる', async () => {
    const fake = new FakeFcTransport();
    const session = new MspSession(fake);
    const info = await session.readInfo(1000);
    expect(info.apiVersion.text).toBe('1.46.0');
    expect(info.apiVersion.protocolVersion).toBe(0);
    expect(info.variant).toBe('BTFL');
    expect(info.fcVersion).toBe('4.5.1');
    expect(info.board.boardIdentifier).toBe('S405');
    expect(info.board.targetName).toBe('STM32F405');
    expect(info.board.boardName).toBe('MAMBA F405');
    expect(info.board.manufacturerId).toBe('DIAT');
    expect(info.board.signature).toHaveLength(32);
    expect(info.board.mcuTypeId).toBe(3);
    expect(info.board.configurationState).toBe(1);
    expect(info.board.sampleRateHz).toBe(8000);
    expect(info.craftName).toBe('TinyWhoop65');
    expect(info.status.cycleTime).toBe(125);
    expect(info.status.cpuLoad).toBe(12);
    expect(info.status.cpuTemp).toBe(48);
    // 読み取りコマンドしか送っていないこと
    expect(fake.requestLog).toEqual([1, 2, 3, 4, 10, 150]);
    await session.close();
  });

  it('STATUS_EX がエラー応答なら STATUS にフォールバックする', async () => {
    const fake = new FakeFcTransport({ statusExError: true });
    const session = new MspSession(fake);
    const info = await session.readInfo(1000);
    expect(info.status.cycleTime).toBe(125);
    expect(info.status.cpuLoad).toBeUndefined();
    expect(fake.requestLog).toEqual([1, 2, 3, 4, 10, 150, 101]);
    await session.close();
  });

  it('応答が無い場合はタイムアウトする', async () => {
    const fake = new FakeFcTransport({ silent: true });
    const session = new MspSession(fake);
    await expect(session.request(MspCommand.API_VERSION, undefined, 60)).rejects.toBeInstanceOf(
      MspTimeoutError,
    );
    await session.close();
  });
});

describe('MspSession.readSetup', () => {
  it('PID / Rates / OSD / VTX と VTX テーブルを読み取れる (API 1.46)', async () => {
    const fake = new FakeFcTransport();
    const session = new MspSession(fake);
    const info = await session.readInfo(1000);
    const setup = await session.readSetup(info.apiVersion, 1000);

    expect(setup.errors).toEqual({});
    // PID: 5 項目 + 名前表
    expect(setup.pid).toHaveLength(5);
    expect(setup.pid![0]).toEqual({ index: 0, p: 45, i: 80, d: 40 });
    expect(setup.pid![2]).toEqual({ index: 2, p: 45, i: 80, d: 0 });
    expect(setup.pidNames).toEqual(['ROLL', 'PITCH', 'YAW', 'LEVEL', 'MAG']);
    // Rates (API 1.46): rates_type あり、dynThr スロットはプレースホルダなので採用しない
    expect(setup.rcTuning?.supported).toBe(true);
    expect(setup.rcTuning?.rcRates).toEqual([1, 1, 1]);
    expect(setup.rcTuning?.rcExpos).toEqual([0, 0, 0]);
    expect(setup.rcTuning?.rates).toEqual([70, 70, 60]);
    expect(setup.rcTuning?.thrMid).toBe(0.5);
    expect(setup.rcTuning?.dynThrPid).toBeUndefined();
    expect(setup.rcTuning?.dynThrBreakpoint).toBeUndefined();
    expect(setup.rcTuning?.throttleLimitType).toBe('SCALE');
    expect(setup.rcTuning?.throttleLimitPercent).toBe(90);
    expect(setup.rcTuning?.rateLimits).toEqual([0, 800, 0]);
    expect(setup.rcTuning?.ratesType).toBe('ACTUAL');
    expect(setup.rcTuning?.throttleHover).toBeUndefined();
    // OSD
    expect(setup.osd?.videoSystemName).toBe('PAL');
    expect(setup.osd?.unitsName).toBe('METRIC');
    expect(setup.osd?.max7456Hardware).toBe(true);
    expect(setup.osd?.items).toHaveLength(4);
    expect(setup.osd?.items[0]).toMatchObject({ x: 2, y: 1 });
    expect(setup.osd?.items[0].visibleInProfiles[0]).toBe(true);
    expect(setup.osd?.items[1].visibleInProfiles[1]).toBe(true);
    expect(setup.osd?.items[2].visibleInProfiles[0]).toBe(false);
    expect(setup.osd?.items[3].x).toBe(40); // HD の X 拡張ビット
    expect(setup.osd?.statStates).toEqual([1, 0, 1]);
    expect(setup.osd?.timers[0]).toMatchObject({
      sourceName: 'TOTAL_ARMED',
      precisionName: 'HUNDREDTHS',
      alarm: 5,
    });
    expect(setup.osd?.enabledWarnings).toBe((1 << 2) | (1 << 5) | (1 << 13));
    expect(setup.osd?.profileCount).toBe(3);
    expect(setup.osd?.selectedProfile).toBe(0); // ワイヤ 1 起点 → 0 起点
    expect(setup.osd?.cameraFrameWidth).toBe(24);
    expect(setup.osd?.cameraFrameHeight).toBe(11);
    expect(setup.osd?.linkQualityAlarm).toBe(50);
    // VTX + テーブル
    expect(setup.vtx?.deviceTypeName).toBe('TRAMP');
    expect(setup.vtx?.band).toBe(1);
    expect(setup.vtx?.channel).toBe(2);
    expect(setup.vtx?.frequency).toBe(5732);
    expect(setup.vtx?.tableAvailable).toBe(true);
    expect(setup.vtxBands).toHaveLength(2);
    expect(setup.vtxBands[0]).toMatchObject({ letter: 'A', name: 'BOSCAM A', isFactoryBand: true });
    expect(setup.vtxBands[1]).toMatchObject({ letter: 'R', name: 'RACEBAND' });
    expect(setup.vtxBands[1].frequencies).toEqual([5658, 5695, 5732]);
    expect(setup.vtxPowerLevels).toEqual([
      { level: 1, valueMw: 25, label: '25' },
      { level: 2, valueMw: 200, label: '200' },
    ]);
    // 送信したのは読み取りコマンドだけ（完全な列で照合）
    expect(fake.requestLog).toEqual([1, 2, 3, 4, 10, 150, 112, 117, 111, 84, 88, 137, 137, 138, 138]);
    await session.close();
  });

  it('API 1.42 世代: rates_type は無く、dynThrPID / TPA ブレークポイントは実値として読む', async () => {
    const fake = new FakeFcTransport({ apiMinor: 42 });
    const session = new MspSession(fake);
    const info = await session.readInfo(1000);
    expect(info.apiVersion.text).toBe('1.42.0');
    const setup = await session.readSetup(info.apiVersion, 1000);

    expect(setup.errors).toEqual({});
    expect(setup.rcTuning?.supported).toBe(true);
    expect(setup.rcTuning?.ratesType).toBeUndefined(); // 1.43 で追加
    expect(setup.rcTuning?.rateLimits).toEqual([0, 800, 0]); // 1.42 で追加
    expect(setup.rcTuning?.dynThrPid).toBeCloseTo(0.3); // <1.45 では実値
    expect(setup.rcTuning?.dynThrBreakpoint).toBe(1050);
    expect(setup.rcTuning?.throttleHover).toBeUndefined();
    // OSD の末尾（カメラフレーム / リンク品質アラーム）はこの世代には無い
    expect(setup.osd?.profileCount).toBe(3);
    expect(setup.osd?.cameraFrameWidth).toBeUndefined();
    expect(setup.osd?.linkQualityAlarm).toBeUndefined();
    // VTX テーブルは 1.42 から利用可能
    expect(setup.vtx?.tableAvailable).toBe(true);
    expect(setup.vtxBands).toHaveLength(2);
    expect(setup.vtxPowerLevels).toHaveLength(2);
    await session.close();
  });

  it('PIDNAMES がエラー応答でも PID 値は取得でき、名前は null になる', async () => {
    const fake = new FakeFcTransport({ pidNamesError: true });
    const session = new MspSession(fake);
    const info = await session.readInfo(1000);
    const setup = await session.readSetup(info.apiVersion, 1000);
    expect(setup.pid).toHaveLength(5);
    expect(setup.pidNames).toBeNull();
    expect(setup.errors.pid).toBeUndefined();
    await session.close();
  });
});

describe('MspSession CLI バックアップ', () => {
  it('diff all の出力をエコー・プロンプトなしで取得できる', async () => {
    const fake = new FakeFcTransport();
    const session = new MspSession(fake);
    const backup = await session.backupDiffAll(5000);
    expect(backup).toBe(EXPECTED_BACKUP);
    expect(session.inCliMode).toBe(false);
    // CLI を抜けた後は MSP が再び使える
    const info = await session.readInfo(1000);
    expect(info.variant).toBe('BTFL');
    await session.close();
  });
});

describe('cleanCliOutput', () => {
  it('エコーが無い入力でも末尾プロンプトと空行を整える', () => {
    expect(cleanCliOutput('set a = 1\r\n\r\n# ', 'diff all')).toBe('set a = 1\n');
  });

  it('空出力は空文字列', () => {
    expect(cleanCliOutput('\r\n# ', 'diff all')).toBe('');
  });
});
