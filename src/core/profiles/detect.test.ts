import { describe, expect, test } from 'vitest';
import { createInventory, type RawFile } from '../file-system/inventory';
import { detectProfile, matchFirmwareFile } from './detect';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const bin = (n: number): Uint8Array => new Uint8Array(n).map((_, i) => (i * 7) & 0xff);

/** 128x64 モノクロ機の公式 SD 構成を模した合成ツリー。 */
function bw128x64Tree(): RawFile[] {
  return [
    { path: 'RADIO/radio.yml', bytes: enc('semver: 2.12.0\nboard: pocket\n') },
    { path: 'MODELS/model01.yml', bytes: enc('header:\n   name: "TinyWhoop"\n') },
    { path: 'SCRIPTS/TOOLS/tools.lua', bytes: enc('-- lua\n') },
    { path: 'SCRIPTS/TELEMETRY/tele.lua', bytes: enc('-- lua\n') },
    { path: 'SOUNDS/en/hello.wav', bytes: bin(64) },
    { path: 'LOGS/log.txt', bytes: enc('log\n') },
    // 未知ファイルも保護対象として含まれる
    { path: 'SOMEUNKNOWN/data.bin', bytes: bin(16) },
  ];
}

/** 480x272 カラー機（TX16S）の SD 構成を模した合成ツリー。 */
function c480x272Tree(): RawFile[] {
  return [
    { path: 'RADIO/radio.yml', bytes: enc('semver: 2.12.0\nboard: tx16s\n') },
    { path: 'MODELS/model01.yml', bytes: enc('header:\n   name: "Wing"\n') },
    { path: 'MODELS/models.yml', bytes: enc('model01.yml: Wing\n') },
    { path: 'WIDGETS/BattCheck/main.lua', bytes: enc('-- widget\n') },
    { path: 'THEMES/EdgeTX/theme.yml', bytes: enc('summary:\n  name: EdgeTX\n') },
    { path: 'IMAGES/wing.png', bytes: bin(128) },
    { path: 'FIRMWARE/tx16s-2.12.0.bin', bytes: bin(256) },
    { path: 'edgetx.sdcard.version', bytes: enc('2.12\n') },
  ];
}

describe('detectProfile', () => {
  test('bw128x64-style tree: class estimated as bw128x64 (mono), candidates are bw targets only', async () => {
    const inv = await createInventory(bw128x64Tree());
    const result = detectProfile(inv);

    expect(result.status).toBe('estimated');
    expect(result.displayClass).toBe('bw128x64');
    expect(result.color).toBe(false);
    expect(result.matchedTarget).toBeUndefined();
    expect(result.firmwareFiles).toEqual([]);
    expect(result.sdVersion).toBeUndefined();
    expect(result.candidateTargets.length).toBeGreaterThan(0);
    expect(result.candidateTargets.every((t) => t.displayClass === 'bw128x64')).toBe(true);
    // Pocket / Zorro / T14 are among the bw128x64 candidates.
    const names = result.candidateTargets.map((t) => t.name);
    expect(names.some((n) => n.includes('Pocket'))).toBe(true);
    expect(names.some((n) => n.includes('Zorro'))).toBe(true);
  });

  test('c480x272 tree with tx16s firmware file: target confirmed, class c480x272, SD version read', async () => {
    const inv = await createInventory(c480x272Tree());
    const result = detectProfile(inv);

    expect(result.status).toBe('confirmed');
    expect(result.displayClass).toBe('c480x272');
    expect(result.color).toBe(true);
    expect(result.matchedTarget?.firmwarePrefix).toBe('tx16s-');
    expect(result.matchedTarget?.name).toContain('TX16S');
    expect(result.candidateTargets).toEqual([result.matchedTarget]);
    expect(result.firmwareFiles).toEqual(['FIRMWARE/tx16s-2.12.0.bin']);
    expect(result.sdVersion).toBe('2.12');
  });

  test('empty inventory: unknown with a warning', async () => {
    const inv = await createInventory([]);
    const result = detectProfile(inv);
    expect(result.status).toBe('unknown');
    expect(result.candidateTargets).toEqual([]);
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  test('unrelated files: unknown, not mistaken for an EdgeTX SD card', async () => {
    const inv = await createInventory([{ path: 'photos/cat.jpg', bytes: bin(32) }]);
    const result = detectProfile(inv);
    expect(result.status).toBe('unknown');
    expect(result.displayClass).toBeUndefined();
  });
});

describe('matchFirmwareFile', () => {
  test('matches by official prefix, longest prefix wins', () => {
    expect(matchFirmwareFile('tx16s-2.12.0.bin')?.firmwarePrefix).toBe('tx16s-');
    expect(matchFirmwareFile('FIRMWARE/x10express-2.11.bin')?.firmwarePrefix).toBe('x10express-');
    expect(matchFirmwareFile('pocket-2.10.bin')?.firmwarePrefix).toBe('pocket-');
  });

  test('does not match non-firmware names', () => {
    expect(matchFirmwareFile('radio.yml')).toBeUndefined();
    expect(matchFirmwareFile('unknown-1.0.bin')).toBeUndefined();
  });
});
