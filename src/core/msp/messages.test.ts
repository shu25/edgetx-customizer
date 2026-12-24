// 第 2 スライスのパーサ単体テスト。
// ペイロードは Betaflight ファームウェア msp.c（タグ 4.5.1 / 4.1.1）で
// 照合した sbufWrite 順序どおりに組み立てる。
import { describe, expect, it } from 'vitest';
import {
  apiAtLeast,
  decodeOsdPosition,
  decodeOsdTimer,
  enabledWarningNames,
  osdItemName,
  osdStatName,
  parseOsdConfig,
  parsePid,
  parsePidNames,
  parseRcTuning,
  parseVtxConfig,
  parseVtxTableBand,
  parseVtxTablePowerLevel,
  pidEntryName,
} from './messages';

class Builder {
  private readonly bytes: number[] = [];
  u8(v: number): this {
    this.bytes.push(v & 0xff);
    return this;
  }
  u16(v: number): this {
    return this.u8(v).u8((v >> 8) & 0xff);
  }
  u32(v: number): this {
    return this.u8(v).u8((v >> 8) & 0xff).u8((v >> 16) & 0xff).u8((v >> 24) & 0xff);
  }
  i16(v: number): this {
    return this.u16(v < 0 ? v + 0x10000 : v);
  }
  raw(bs: Iterable<number>): this {
    for (const b of bs) this.bytes.push(b & 0xff);
    return this;
  }
  text(s: string): this {
    for (let i = 0; i < s.length; i++) this.bytes.push(s.charCodeAt(i));
    return this;
  }
  build(): Uint8Array {
    return new Uint8Array(this.bytes);
  }
}

describe('apiAtLeast', () => {
  it('メジャー/マイナーの比較', () => {
    expect(apiAtLeast({ major: 1, minor: 42 }, 1, 42)).toBe(true);
    expect(apiAtLeast({ major: 1, minor: 41 }, 1, 42)).toBe(false);
    expect(apiAtLeast({ major: 1, minor: 47 }, 1, 43)).toBe(true);
    expect(apiAtLeast({ major: 2, minor: 0 }, 1, 47)).toBe(true);
  });
});

describe('parsePid / parsePidNames', () => {
  it('3 バイト組として読む', () => {
    const payload = new Builder().u8(45).u8(80).u8(40).u8(47).u8(84).u8(46).build();
    expect(parsePid(payload)).toEqual([
      { index: 0, p: 45, i: 80, d: 40 },
      { index: 1, p: 47, i: 84, d: 46 },
    ]);
  });

  it('長さが 3 の倍数でなければ例外', () => {
    expect(() => parsePid(new Uint8Array([1, 2]))).toThrow();
  });

  it('名前表は ; 区切り（末尾の空要素は落とす）', () => {
    const payload = new Builder().text('ROLL;PITCH;YAW;LEVEL;MAG;').build();
    expect(parsePidNames(payload)).toEqual(['ROLL', 'PITCH', 'YAW', 'LEVEL', 'MAG']);
  });

  it('表示名: 名前表優先、無ければ先頭 3 軸のみ既知名、それ以外は #n', () => {
    expect(pidEntryName(3, ['ROLL', 'PITCH', 'YAW', 'LEVEL', 'MAG'])).toBe('LEVEL');
    expect(pidEntryName(1, null)).toBe('PITCH');
    expect(pidEntryName(4, null)).toBe('#4');
  });
});

// RC_TUNING の世代別ペイロード（msp.c の書き出し順）
// 先頭部は全世代共通: rcRate[ROLL], rcExpo[ROLL], rates[3], dynThr スロット,
// thrMid, thrExpo, breakpoint スロット(u16), rcExpo[YAW], rcRate[YAW],
// rcRate[PITCH], rcExpo[PITCH]
function rcTuningHead(dynSlot: number, breakpointSlot: number): Builder {
  return new Builder()
    .u8(120) // rcRates[ROLL] = 1.20
    .u8(10) // rcExpo[ROLL] = 0.10
    .u8(80).u8(75).u8(65) // rates[R,P,Y]
    .u8(dynSlot)
    .u8(40) // thrMid = 0.40
    .u8(20) // thrExpo = 0.20
    .u16(breakpointSlot)
    .u8(15) // rcExpo[YAW] = 0.15
    .u8(110) // rcRates[YAW] = 1.10
    .u8(115) // rcRates[PITCH] = 1.15
    .u8(5); // rcExpo[PITCH] = 0.05
}

describe('parseRcTuning', () => {
  it('API 1.41: スロットル制限まで（rate_limit / rates_type は無い）', () => {
    const payload = rcTuningHead(25, 1200).u8(2).u8(85).build(); // CLIP / 85%
    const t = parseRcTuning(payload, { major: 1, minor: 41 });
    expect(t.supported).toBe(true);
    expect(t.rcRates).toEqual([1.2, 1.15, 1.1]);
    expect(t.rcExpos).toEqual([0.1, 0.05, 0.15]);
    expect(t.rates).toEqual([80, 75, 65]);
    expect(t.dynThrPid).toBeCloseTo(0.25);
    expect(t.dynThrBreakpoint).toBe(1200);
    expect(t.thrMid).toBeCloseTo(0.4);
    expect(t.throttleLimitType).toBe('CLIP');
    expect(t.throttleLimitPercent).toBe(85);
    expect(t.rateLimits).toBeUndefined();
    expect(t.ratesType).toBeUndefined();
  });

  it('API 1.42: rate_limit が付く（rates_type はまだ無い）', () => {
    const payload = rcTuningHead(25, 1200)
      .u8(0).u8(0) // throttle limit OFF
      .u16(500).u16(600).u16(700)
      .build();
    const t = parseRcTuning(payload, { major: 1, minor: 42 });
    expect(t.rateLimits).toEqual([500, 600, 700]);
    expect(t.ratesType).toBeUndefined();
    expect(t.dynThrPid).toBeCloseTo(0.25); // <1.45 なので実値
  });

  it('API 1.43: rates_type が付く', () => {
    const payload = rcTuningHead(25, 1200)
      .u8(1).u8(50)
      .u16(0).u16(0).u16(0)
      .u8(3) // ACTUAL
      .build();
    const t = parseRcTuning(payload, { major: 1, minor: 43 });
    expect(t.ratesType).toBe('ACTUAL');
    expect(t.throttleLimitType).toBe('SCALE');
    expect(t.throttleHover).toBeUndefined();
  });

  it('API 1.45+: dynThr / breakpoint スロットは 0 プレースホルダとして無視する', () => {
    const payload = rcTuningHead(0, 0)
      .u8(0).u8(0)
      .u16(0).u16(0).u16(0)
      .u8(0) // BETAFLIGHT
      .build();
    const t = parseRcTuning(payload, { major: 1, minor: 46 });
    expect(t.supported).toBe(true);
    expect(t.dynThrPid).toBeUndefined();
    expect(t.dynThrBreakpoint).toBeUndefined();
    expect(t.ratesType).toBe('BETAFLIGHT');
  });

  it('API 1.47: throttle_hover が末尾に付く', () => {
    const payload = rcTuningHead(0, 0)
      .u8(0).u8(0)
      .u16(0).u16(0).u16(0)
      .u8(4) // QUICKRATES
      .u8(55) // throttle_hover = 0.55
      .build();
    const t = parseRcTuning(payload, { major: 1, minor: 47 });
    expect(t.ratesType).toBe('QUICKRATES');
    expect(t.throttleHover).toBeCloseTo(0.55);
  });

  it('API 1.40 以前は未対応（生のまま返す）', () => {
    const payload = rcTuningHead(25, 1200).build();
    const t = parseRcTuning(payload, { major: 1, minor: 40 });
    expect(t.supported).toBe(false);
    expect(t.rawLength).toBe(payload.length);
    expect(t.rcRates).toBeUndefined();
  });
});

describe('OSD 位置・タイマのデコード (osd.h)', () => {
  it('x は低 5bit + bit10 の HD 拡張、y は bit5-9', () => {
    const pos = decodeOsdPosition(0, 8 | (2 << 5) | (1 << 10) | (1 << 11));
    expect(pos.x).toBe(40);
    expect(pos.y).toBe(2);
    expect(pos.visibleInProfiles[0]).toBe(true);
    expect(pos.visibleInProfiles[1]).toBe(false);
  });

  it('variant は bit14-15', () => {
    const pos = decodeOsdPosition(0, (2 << 14) | (1 << 11));
    expect(pos.variant).toBe(2);
  });

  it('タイマ: source = bit0-3、precision = bit4-7、alarm = bit8-15（分）', () => {
    const t = decodeOsdTimer(2 | (2 << 4) | (7 << 8));
    expect(t).toEqual({
      source: 2,
      sourceName: 'LAST_ARMED',
      precision: 2,
      precisionName: 'TENTHS',
      alarm: 7,
    });
  });
});

describe('parseOsdConfig', () => {
  function osdPayload(withDbmAlarm: boolean): Uint8Array {
    const b = new Builder()
      .u8(0x71) // flags: OSD 機能 + MAX7456 + 検出 + MSP デバイス
      .u8(3) // video_system: HD
      .u8(2) // units: BRITISH
      .u8(25) // rssi_alarm
      .u16(1200) // cap_alarm
      .u8(0) // obsolete
      .u8(2) // item count
      .u16(200) // alt_alarm
      .u16(0 | (0 << 5) | (1 << 11) | (1 << 13)) // [0] (0,0) P1/P3 表示
      .u16(30 | (12 << 5) | (1 << 12)) // [1] (30,12) P2 表示（HD グリッド内）
      .u8(2) // stat count
      .u8(0).u8(1) // TIMER_1 のみ有効
      .u8(1) // timer count
      .u16(3 | (0 << 4) | (10 << 8)) // ON_OR_ARMED / SECOND / 10 分
      .u16(0x0009) // warnings low
      .u8(19) // warning count
      .u32((1 << 0) | (1 << 3)) // ARMING_DISABLE + BATTERY_CRITICAL
      .u8(3) // profiles
      .u8(2) // selected（1 起点）→ 1
      .u8(4) // overlay_radio_mode
      .u8(30).u8(16) // camera frame
      .u16(75); // link_quality_alarm
    if (withDbmAlarm) b.i16(-95); // rssi_dbm_alarm (API 1.47)
    return b.build();
  }

  it('自己記述レイアウト（個数内蔵）を最後まで読む', () => {
    const c = parseOsdConfig(osdPayload(false));
    expect(c.osdFeature).toBe(true);
    expect(c.max7456Hardware).toBe(true);
    expect(c.mspDevice).toBe(true);
    expect(c.videoSystemName).toBe('HD');
    expect(c.unitsName).toBe('BRITISH');
    expect(c.rssiAlarm).toBe(25);
    expect(c.capAlarm).toBe(1200);
    expect(c.altAlarm).toBe(200);
    expect(c.items).toHaveLength(2);
    expect(c.items[0].visibleInProfiles).toEqual([true, false, true]);
    expect(c.items[1]).toMatchObject({ x: 30, y: 12 });
    expect(c.items[1].visibleInProfiles).toEqual([false, true, false]);
    expect(c.statStates).toEqual([0, 1]);
    expect(c.timers[0]).toMatchObject({ sourceName: 'ON_OR_ARMED', alarm: 10 });
    expect(c.warningCount).toBe(19);
    expect(enabledWarningNames(c.enabledWarnings)).toEqual(['ARMING_DISABLE', 'BATTERY_CRITICAL']);
    expect(c.profileCount).toBe(3);
    expect(c.selectedProfile).toBe(1);
    expect(c.overlayRadioMode).toBe(4);
    expect(c.cameraFrameWidth).toBe(30);
    expect(c.cameraFrameHeight).toBe(16);
    expect(c.linkQualityAlarm).toBe(75);
    expect(c.rssiDbmAlarm).toBeUndefined();
  });

  it('末尾に i16 が残れば RSSI dBm アラームとして読む (API 1.47)', () => {
    const c = parseOsdConfig(osdPayload(true));
    expect(c.rssiDbmAlarm).toBe(-95);
  });

  it('flags のみのペイロード（OSD 無しビルド）でも例外にならない', () => {
    const c = parseOsdConfig(new Builder().u8(0).build());
    expect(c.osdFeature).toBe(false);
    expect(c.videoSystem).toBeUndefined();
    expect(c.items).toEqual([]);
  });

  it('OSD 機能が無ければ video_system で止まる', () => {
    const c = parseOsdConfig(new Builder().u8(0x10).u8(2).build());
    expect(c.max7456Hardware).toBe(true);
    expect(c.videoSystemName).toBe('NTSC');
    expect(c.units).toBeUndefined();
  });

  it('名前テーブル: 範囲外は #n', () => {
    expect(osdItemName(0)).toBe('RSSI_VALUE');
    expect(osdItemName(10)).toBe('VTX_CHANNEL');
    expect(osdItemName(79)).toBe('GPS_LAP_TIME_BEST3');
    expect(osdItemName(80)).toBe('#80');
    expect(osdStatName(0)).toBe('RTC_DATE_TIME');
    expect(osdStatName(99)).toBe('#99');
  });
});

describe('parseVtxConfig', () => {
  it('API 1.42 未満の短い形式（テーブル情報なし）', () => {
    const payload = new Builder()
      .u8(3) // SMARTAUDIO
      .u8(0).u8(0).u8(2) // band / channel / power
      .u8(1) // pitMode ON
      .u16(5865)
      .u8(0) // deviceReady = false
      .u8(1) // lowPowerDisarm
      .build();
    const v = parseVtxConfig(payload);
    expect(v.deviceTypeName).toBe('SMARTAUDIO');
    expect(v.pitMode).toBe(true);
    expect(v.frequency).toBe(5865);
    expect(v.deviceReady).toBe(false);
    expect(v.tableAvailable).toBeUndefined();
  });

  it('API 1.42+ の末尾（ピット周波数 + テーブル情報）を読む', () => {
    const payload = new Builder()
      .u8(5) // MSP
      .u8(4).u8(7).u8(3)
      .u8(0)
      .u16(5880)
      .u8(1)
      .u8(0)
      .u16(5740)
      .u8(1)
      .u8(6).u8(8).u8(4)
      .build();
    const v = parseVtxConfig(payload);
    expect(v.deviceTypeName).toBe('MSP');
    expect(v.pitModeFrequency).toBe(5740);
    expect(v.tableAvailable).toBe(true);
    expect(v.tableBands).toBe(6);
    expect(v.tableChannels).toBe(8);
    expect(v.tablePowerLevels).toBe(4);
  });
});

describe('VTX テーブル', () => {
  it('バンド: 固定長名のパディングを除去し、周波数列を読む', () => {
    const payload = new Builder()
      .u8(5)
      .u8(16)
      .text('RACEBAND')
      .raw([0, 0, 0, 0, 0, 0, 0, 0])
      .text('R')
      .u8(1)
      .u8(2)
      .u16(5658).u16(5695)
      .build();
    expect(parseVtxTableBand(payload)).toEqual({
      band: 5,
      name: 'RACEBAND',
      letter: 'R',
      isFactoryBand: true,
      frequencies: [5658, 5695],
    });
  });

  it('パワーレベル: 値 (mW) とラベル', () => {
    const payload = new Builder().u8(3).u16(500).u8(3).text('500').build();
    expect(parseVtxTablePowerLevel(payload)).toEqual({ level: 3, valueMw: 500, label: '500' });
  });
});
