import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import {
  SPLASH_PATCH_TARGETS,
  extractTargetBin,
  firmwareZipUrl,
  normalizeVersion,
} from './firmwareSource';

describe('normalizeVersion / firmwareZipUrl', () => {
  it("'v' 接頭辞を外し、URL が公式リリースの形式になる", () => {
    expect(normalizeVersion('v2.11.8')).toBe('2.11.8');
    expect(normalizeVersion(' 2.11.8 ')).toBe('2.11.8');
    expect(firmwareZipUrl('2.11.8')).toBe(
      'https://github.com/EdgeTX/edgetx/releases/download/v2.11.8/edgetx-firmware-v2.11.8.zip',
    );
    expect(firmwareZipUrl('v2.11.8')).toBe(firmwareZipUrl('2.11.8'));
  });

  it('不正な表記は例外', () => {
    expect(() => normalizeVersion('')).toThrow();
    expect(() => normalizeVersion('latest')).toThrow();
    expect(() => normalizeVersion('2.11.8/../../etc')).toThrow();
  });
});

describe('SPLASH_PATCH_TARGETS', () => {
  it('128x64 モノクロ機のみで、代表機種を含みカラー機を含まない', () => {
    expect(SPLASH_PATCH_TARGETS.length).toBe(17);
    expect(SPLASH_PATCH_TARGETS.every((t) => t.displayClass === 'bw128x64')).toBe(true);
    const prefixes = SPLASH_PATCH_TARGETS.map((t) => t.firmwarePrefix);
    expect(prefixes).toContain('pocket-');
    expect(prefixes).toContain('zorro-');
    expect(prefixes).toContain('t14-');
    expect(prefixes).toContain('t20-');
    expect(prefixes).not.toContain('tx16s-');
    expect(prefixes).not.toContain('x9dp2019-'); // 212x64 は対象外
  });
});

describe('extractTargetBin', () => {
  async function makeZip(entries: Record<string, number[]>): Promise<Uint8Array> {
    const zip = new JSZip();
    for (const [name, bytes] of Object.entries(entries)) {
      zip.file(name, new Uint8Array(bytes));
    }
    return zip.generateAsync({ type: 'uint8array' });
  }

  it('接頭辞に一致する .bin を 1 件抽出する', async () => {
    const zipBytes = await makeZip({
      'pocket-110a927.bin': [1, 2, 3, 4],
      'zorro-110a927.bin': [5, 6, 7],
      'README.txt': [9, 9],
    });
    const out = await extractTargetBin(zipBytes, 'pocket-');
    expect(out.name).toBe('pocket-110a927.bin');
    expect([...out.bytes]).toEqual([1, 2, 3, 4]);
  });

  it('サブフォルダ内の .bin も見つける', async () => {
    const zipBytes = await makeZip({ 'fw/t14-110a927.bin': [8, 8, 8] });
    const out = await extractTargetBin(zipBytes, 't14-');
    expect(out.name).toBe('t14-110a927.bin');
    expect([...out.bytes]).toEqual([8, 8, 8]);
  });

  it('一致が無ければ例外', async () => {
    const zipBytes = await makeZip({ 'zorro-110a927.bin': [1] });
    await expect(extractTargetBin(zipBytes, 'pocket-')).rejects.toThrow();
  });

  it('一致が複数あれば例外（推測で選ばない）', async () => {
    const zipBytes = await makeZip({
      'pocket-a.bin': [1],
      'sub/pocket-b.bin': [2],
    });
    await expect(extractTargetBin(zipBytes, 'pocket-')).rejects.toThrow();
  });
});
