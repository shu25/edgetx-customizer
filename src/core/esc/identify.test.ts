import { describe, expect, it } from 'vitest';
import { bluejayFixture } from './fixtures';
import {
  SILABS_MCUS,
  decodeLayoutString,
  interfaceModeName,
  isSilabsMode,
  looksLikeBluejayName,
  parseBluejaySettings,
  parseEscHeader,
} from './identify';

/** 0xFF 埋めのバッファに文字列を書き込む（BLHeli 系の実物の埋め方）。 */
function putString(buf: Uint8Array, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) buf[offset + i] = text.charCodeAt(i);
}

describe('SILABS_MCUS（署名表）', () => {
  it('確認済み 3 件の MCU と EEPROM アドレスを持つ', () => {
    expect(SILABS_MCUS.get(0xe8b1)).toMatchObject({
      name: 'EFM8BB10x',
      eepromAddress: 0x1a00,
      bootloaderAddress: 0x1c00,
    });
    expect(SILABS_MCUS.get(0xe8b2)).toMatchObject({
      name: 'EFM8BB21x',
      eepromAddress: 0x1a00,
    });
    expect(SILABS_MCUS.get(0xe8b5)).toMatchObject({
      name: 'EFM8BB51x',
      eepromAddress: 0x3000,
      pageSize: 2048,
    });
    expect(SILABS_MCUS.get(0x1234)).toBeUndefined();
  });
});

describe('interfaceModeName / isSilabsMode', () => {
  it('モード名と SiLabs 判定', () => {
    expect(interfaceModeName(1)).toBe('SiLBLB');
    expect(interfaceModeName(4)).toBe('ARMBLB');
    expect(interfaceModeName(9)).toContain('9');
    expect(isSilabsMode(0)).toBe(true);
    expect(isSilabsMode(1)).toBe(true);
    expect(isSilabsMode(2)).toBe(false);
    expect(isSilabsMode(4)).toBe(false);
  });
});

describe('decodeLayoutString', () => {
  it('0xFF 埋め・NUL 終端・空白を処理する', () => {
    const ff = new Uint8Array(16).fill(0xff);
    putString(ff, 0, 'Bluejay');
    expect(decodeLayoutString(ff, 0, 16)).toBe('Bluejay');

    const nul = new Uint8Array(16).fill(0xff);
    putString(nul, 0, 'Bj');
    nul[2] = 0;
    putString(nul, 3, 'XXXX');
    expect(decodeLayoutString(nul, 0, 16)).toBe('Bj');

    const empty = new Uint8Array(16).fill(0xff);
    expect(decodeLayoutString(empty, 0, 16)).toBe('');
  });
});

describe('looksLikeBluejayName', () => {
  it('Bluejay の名前表記に一致する', () => {
    expect(looksLikeBluejayName('Bluejay')).toBe(true);
    expect(looksLikeBluejayName('Bluejay (A)')).toBe(true);
    expect(looksLikeBluejayName('BLHeli_S')).toBe(false);
    expect(looksLikeBluejayName('')).toBe(false);
  });
});

describe('parseEscHeader', () => {
  it('バージョンと文字列フィールドを解釈する', () => {
    const header = parseEscHeader(bluejayFixture());
    expect(header.version).toBe('0.19');
    expect(header.layoutRevision).toBe(210);
    expect(header.layoutName).toBe('A');
    expect(header.mcuString).toBe('EFM8BB21');
    expect(header.name).toBe('Bluejay');
  });

  it('短すぎるデータは例外', () => {
    expect(() => parseEscHeader(new Uint8Array(0x40))).toThrow();
  });
});

describe('parseBluejaySettings', () => {
  it('主要項目が既知バイト列どおりに解釈される', () => {
    const settings = parseBluejaySettings(bluejayFixture());
    const byKey = new Map(settings.map((s) => [s.key, s]));
    expect(byKey.get('MOTOR_DIRECTION')).toMatchObject({
      raw: 2,
      display: 'Reversed（逆転）',
    });
    expect(byKey.get('PWM_FREQUENCY')?.display).toBe('48 kHz');
    expect(byKey.get('COMMUTATION_TIMING')?.display).toBe('22.5° (MediumHigh)');
    expect(byKey.get('TEMPERATURE_PROTECTION')?.display).toBe('100 °C');
    expect(byKey.get('DEMAG_COMPENSATION')?.display).toBe('High');
    expect(byKey.get('BEACON_DELAY')?.display).toBe('10 分');
    expect(byKey.get('BRAKE_ON_STOP')?.display).toBe('ON');
    expect(byKey.get('STARTUP_POWER_MIN')?.raw).toBe(51);
    expect(byKey.get('STARTUP_MELODY')?.display).toBe('Bj:d=8,o=6,b=200:c,e,g');
  });

  it('範囲外の enum 値は「不明な値」として正直に表示する', () => {
    const b = bluejayFixture();
    b[0x0b] = 0x77;
    const settings = parseBluejaySettings(b);
    const dir = settings.find((s) => s.key === 'MOTOR_DIRECTION');
    expect(dir?.display).toContain('不明な値');
  });

  it('0xFF バイト未満は例外', () => {
    expect(() => parseBluejaySettings(new Uint8Array(0x70))).toThrow();
  });
});
