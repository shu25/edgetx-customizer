import { describe, expect, test } from 'vitest';
import JSZip from 'jszip';
import {
  createInventory,
  exportZip,
  findFile,
  importZip,
  upsertFile,
  type RawFile,
} from './inventory';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

function sampleFiles(): RawFile[] {
  return [
    { path: 'RADIO/radio.yml', bytes: enc('checksum: 12345\r\nsemver: 2.12.0\n') },
    { path: 'MODELS/model01.yml', bytes: enc('header:\n   name: "M1"\n') },
    { path: 'SOUNDS/en/beep.wav', bytes: new Uint8Array([0, 1, 2, 3, 250, 251, 252, 253, 254, 255]) },
    { path: 'edgetx.sdcard.version', bytes: enc('2.12\n') },
    { path: 'UNKNOWN/deep/nested/file.dat', bytes: new Uint8Array([9, 8, 7, 0, 0, 1]) },
  ];
}

async function filesByPath(zipBytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  const zip = await JSZip.loadAsync(zipBytes);
  const map = new Map<string, Uint8Array>();
  for (const entry of Object.values(zip.files)) {
    if (!entry.dir) map.set(entry.name, await entry.async('uint8array'));
  }
  return map;
}

describe('ZIP round trip', () => {
  test('import a ZIP, export it, and every file is byte-identical with the same hierarchy', async () => {
    // Arrange: build a source ZIP with JSZip directly (known-good byte contents).
    const source = new JSZip();
    for (const f of sampleFiles()) source.file(f.path, f.bytes);
    const sourceBytes = await source.generateAsync({ type: 'uint8array' });

    // Act: import -> export.
    const inv = await importZip(sourceBytes);
    expect(inv.files.length).toBe(sampleFiles().length);
    expect(inv.changedCount).toBe(0);
    const exportedBytes = await exportZip(inv);

    // Assert: identical keys (hierarchy, no extra parent folder) and bytes.
    const before = await filesByPath(sourceBytes);
    const after = await filesByPath(exportedBytes);
    expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
    for (const [path, bytes] of before) {
      expect(after.get(path), path).toEqual(bytes);
    }
    // Hash recorded at import time matches the original content hash of a re-import.
    const reimported = await importZip(exportedBytes);
    const hashOf = (list: typeof inv.files, p: string) => list.find((f) => f.path === p)?.sha256;
    for (const f of inv.files) {
      expect(hashOf(reimported.files, f.path)).toBe(f.sha256);
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  test('inventory built from raw files exports with unknown files preserved', async () => {
    const inv = await createInventory(sampleFiles());
    const exported = await exportZip(inv);
    const back = await filesByPath(exported);
    expect(back.get('UNKNOWN/deep/nested/file.dat')).toEqual(
      new Uint8Array([9, 8, 7, 0, 0, 1]),
    );
    expect(back.size).toBe(sampleFiles().length);
  });
});

describe('upsertFile（編集モジュールの成果物取り込み）', () => {
  test('新規ファイルは modified で追加され、書き出しに含まれる', async () => {
    const inv = await createInventory(sampleFiles());
    const wav = new Uint8Array([1, 2, 3, 4]);
    const next = await upsertFile(inv, 'SOUNDS/en/new.wav', wav);
    expect(next).not.toBe(inv);
    expect(next.changedCount).toBe(1);
    expect(next.files.length).toBe(inv.files.length + 1);
    const entry = findFile(next, 'SOUNDS/en/new.wav');
    expect(entry?.modified).toBe(true);
    expect(entry?.bytes).toEqual(wav);
    expect(entry?.sha256).toMatch(/^[0-9a-f]{64}$/);
    // 元のインベントリは不変
    expect(inv.changedCount).toBe(0);
    const back = await filesByPath(await exportZip(next));
    expect(back.get('SOUNDS/en/new.wav')).toEqual(wav);
  });

  test('既存ファイルの差し替えと、バイト同一なら無変更', async () => {
    const inv = await createInventory(sampleFiles());
    const replaced = await upsertFile(inv, 'SOUNDS/en/beep.wav', new Uint8Array([42]));
    expect(replaced.changedCount).toBe(1);
    expect(findFile(replaced, 'SOUNDS/en/beep.wav')?.size).toBe(1);

    const original = findFile(inv, 'SOUNDS/en/beep.wav')!;
    const same = await upsertFile(inv, 'SOUNDS/en/beep.wav', new Uint8Array(original.bytes));
    expect(same).toBe(inv);
    expect(same.changedCount).toBe(0);
  });
});
