// ESC テスト用フィクスチャ（テストからのみ使う）。
// 実物の BLHeli 系 ESC の EEPROM 内容を模し、未使用部は 0xFF 埋め、
// 文字列フィールドは「文字列 + 0xFF 埋め」で再現する。

import { BLUEJAY_LAYOUT_SIZE } from './identify';

function putString(buf: Uint8Array, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) buf[offset + i] = text.charCodeAt(i);
}

/** 既知値を持つ Bluejay 設定フィクスチャ（0xFF バイト、EFM8BB21x の 0x1A00 相当）。 */
export function bluejayFixture(): Uint8Array {
  const b = new Uint8Array(BLUEJAY_LAYOUT_SIZE).fill(0xff);
  b[0x00] = 0; // MAIN_REVISION
  b[0x01] = 19; // SUB_REVISION
  b[0x02] = 210; // LAYOUT_REVISION
  b[0x04] = 51; // STARTUP_POWER_MIN
  b[0x05] = 1; // STARTUP_BEEP
  b[0x06] = 1; // DITHERING
  b[0x07] = 60; // STARTUP_POWER_MAX
  b[0x09] = 9; // RPM_POWER_SLOPE
  b[0x0a] = 48; // PWM_FREQUENCY
  b[0x0b] = 2; // MOTOR_DIRECTION = Reversed
  b[0x0f] = 1; // PROGRAMMING_BY_TX
  b[0x10] = 100; // BRAKING_STRENGTH
  b[0x15] = 4; // COMMUTATION_TIMING = 22.5°
  b[0x1b] = 40; // BEEP_STRENGTH
  b[0x1c] = 80; // BEACON_STRENGTH
  b[0x1d] = 4; // BEACON_DELAY = 10 分
  b[0x1f] = 3; // DEMAG_COMPENSATION = High
  b[0x23] = 3; // TEMPERATURE_PROTECTION = 100 °C
  b[0x24] = 1; // LOW_RPM_POWER_PROTECTION
  b[0x27] = 1; // BRAKE_ON_STOP
  b[0x28] = 0; // LED_CONTROL
  putString(b, 0x40, 'A'); // LAYOUT
  putString(b, 0x50, 'EFM8BB21'); // MCU
  putString(b, 0x60, 'Bluejay'); // NAME
  putString(b, 0x70, 'Bj:d=8,o=6,b=200:c,e,g'); // STARTUP_MELODY
  b[0x70 + 22] = 0; // メロディは NUL 終端
  return b;
}

/** BLHeli_S の設定フィクスチャ（0x70 バイト、EFM8BB10x の 0x1A00 相当）。 */
export function blheliSFixture(): Uint8Array {
  const b = new Uint8Array(0x70).fill(0xff);
  b[0x00] = 16; // MAIN_REVISION
  b[0x01] = 7; // SUB_REVISION
  b[0x02] = 200; // LAYOUT_REVISION
  putString(b, 0x40, 'B');
  putString(b, 0x50, 'EFM8BB10');
  putString(b, 0x60, 'BLHeli_S');
  return b;
}
