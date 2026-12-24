import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import {
  extractElrsBin,
  firmwareZipUrlForHash,
  listElrsBinsInZip,
  looksLikeZip,
} from './source';

async function makeZip(): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file('firmware/FCC/Unified_ESP32_2400_TX/firmware.bin', new Uint8Array([1, 2, 3]));
  zip.file('firmware/LBT/Unified_ESP32_2400_TX/firmware.bin', new Uint8Array([4, 5]));
  zip.file('firmware/FCC/Unified_ESP32_2400_TX/bootloader.bin', new Uint8Array([9]));
  zip.file('firmware/hardware/TX/target.json', '{"a":1}');
  zip.file('README.txt', 'hello');
  return zip.generateAsync({ type: 'uint8array' });
}

describe('listElrsBinsInZip / extractElrsBin', () => {
  it('firmware/<地域>/<ターゲット>/firmware.bin だけを列挙する', async () => {
    const entries = await listElrsBinsInZip(await makeZip());
    expect(entries).toEqual([
      {
        path: 'firmware/FCC/Unified_ESP32_2400_TX/firmware.bin',
        region: 'FCC',
        targetDir: 'Unified_ESP32_2400_TX',
      },
      {
        path: 'firmware/LBT/Unified_ESP32_2400_TX/firmware.bin',
        region: 'LBT',
        targetDir: 'Unified_ESP32_2400_TX',
      },
    ]);
  });

  it('指定パスのバイト列を取り出せる', async () => {
    const zipBytes = await makeZip();
    const bin = await extractElrsBin(
      zipBytes,
      'firmware/LBT/Unified_ESP32_2400_TX/firmware.bin',
    );
    expect(Array.from(bin)).toEqual([4, 5]);
  });

  it('存在しないパスは例外', async () => {
    const zipBytes = await makeZip();
    await expect(extractElrsBin(zipBytes, 'firmware/FCC/Nope/firmware.bin')).rejects.toThrow();
  });
});

describe('firmwareZipUrlForHash / looksLikeZip', () => {
  it('40 桁 hex ハッシュから URL を作る', () => {
    expect(firmwareZipUrlForHash('a9d4a9cb5b5687c4c9d7e9e7fbdf44ad93651da6')).toBe(
      'https://artifactory.expresslrs.org/ExpressLRS/a9d4a9cb5b5687c4c9d7e9e7fbdf44ad93651da6/firmware.zip',
    );
  });
  it('不正なハッシュは例外', () => {
    expect(() => firmwareZipUrlForHash('xyz')).toThrow();
  });
  it('PK シグネチャで ZIP を判定する', () => {
    expect(looksLikeZip(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0]))).toBe(true);
    expect(looksLikeZip(new Uint8Array([0xe9, 0x06, 0x02, 0x20]))).toBe(false);
  });
});
