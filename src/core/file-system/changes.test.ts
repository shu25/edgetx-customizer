import { describe, expect, test } from 'vitest';
import {
  createInventory,
  findFile,
  removeFile,
  upsertFile,
  type RawFile,
} from './inventory';
import { deriveChanges, revertToPristine } from './changes';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

function sampleFiles(): RawFile[] {
  return [
    { path: 'RADIO/radio.yml', bytes: enc('checksum: 1\r\nversion: 1\n') },
    { path: 'MODELS/model01.yml', bytes: enc('header:\n   name: "M1"\n') },
    { path: 'SOUNDS/en/beep.wav', bytes: new Uint8Array([1, 2, 3, 4]) },
  ];
}

describe('deriveChanges（pristine との差分導出）', () => {
  test('変更が無ければ空', async () => {
    const pristine = await createInventory(sampleFiles());
    expect(deriveChanges(pristine, pristine)).toEqual([]);
  });

  test('added / modified / removed を種別・サイズ・ハッシュつきで導出する', async () => {
    const pristine = await createInventory(sampleFiles());
    let current = await upsertFile(pristine, 'RADIO/radio.yml', enc('checksum: 2\r\nversion: 2\n'));
    current = await upsertFile(current, 'SCRIPTS/new.lua', enc('print(1)'));
    current = removeFile(current, 'MODELS/model01.yml');

    const changes = deriveChanges(pristine, current);
    expect(changes.map((c) => [c.path, c.kind])).toEqual([
      ['MODELS/model01.yml', 'removed'],
      ['RADIO/radio.yml', 'modified'],
      ['SCRIPTS/new.lua', 'added'],
    ]);

    const modified = changes.find((c) => c.path === 'RADIO/radio.yml')!;
    expect(modified.beforeSha256).toBe(findFile(pristine, 'RADIO/radio.yml')!.sha256);
    expect(modified.afterSha256).toBe(findFile(current, 'RADIO/radio.yml')!.sha256);
    expect(modified.beforeSize).toBe(findFile(pristine, 'RADIO/radio.yml')!.size);
    expect(modified.afterSize).toBe(findFile(current, 'RADIO/radio.yml')!.size);

    const added = changes.find((c) => c.path === 'SCRIPTS/new.lua')!;
    expect(added.beforeSize).toBeNull();
    expect(added.beforeSha256).toBeNull();
    expect(added.afterSize).toBe(enc('print(1)').length);

    const removed = changes.find((c) => c.path === 'MODELS/model01.yml')!;
    expect(removed.afterSize).toBeNull();
    expect(removed.afterSha256).toBeNull();
    expect(removed.beforeSha256).toBe(findFile(pristine, 'MODELS/model01.yml')!.sha256);
  });

  test('バイト同一の upsert は差分にならない', async () => {
    const pristine = await createInventory(sampleFiles());
    const original = findFile(pristine, 'SOUNDS/en/beep.wav')!;
    const current = await upsertFile(pristine, 'SOUNDS/en/beep.wav', new Uint8Array(original.bytes));
    expect(deriveChanges(pristine, current)).toEqual([]);
  });
});

describe('revertToPristine（1 ファイルの復元）', () => {
  test('modified は pristine のバイト列へ戻り、差分から消える', async () => {
    const pristine = await createInventory(sampleFiles());
    const current = await upsertFile(pristine, 'RADIO/radio.yml', enc('changed'));
    const reverted = revertToPristine(pristine, current, 'RADIO/radio.yml');
    expect(findFile(reverted, 'RADIO/radio.yml')!.bytes).toEqual(
      findFile(pristine, 'RADIO/radio.yml')!.bytes,
    );
    expect(findFile(reverted, 'RADIO/radio.yml')!.modified).toBe(false);
    expect(reverted.changedCount).toBe(0);
    expect(deriveChanges(pristine, reverted)).toEqual([]);
    // 元のインベントリは不変
    expect(findFile(current, 'RADIO/radio.yml')!.bytes).toEqual(enc('changed'));
  });

  test('added はインベントリから取り除かれる', async () => {
    const pristine = await createInventory(sampleFiles());
    const current = await upsertFile(pristine, 'SCRIPTS/new.lua', enc('x'));
    const reverted = revertToPristine(pristine, current, 'SCRIPTS/new.lua');
    expect(findFile(reverted, 'SCRIPTS/new.lua')).toBeUndefined();
    expect(deriveChanges(pristine, reverted)).toEqual([]);
  });

  test('removed は pristine のエントリが復活する', async () => {
    const pristine = await createInventory(sampleFiles());
    const current = removeFile(pristine, 'MODELS/model01.yml');
    const reverted = revertToPristine(pristine, current, 'MODELS/model01.yml');
    expect(findFile(reverted, 'MODELS/model01.yml')!.sha256).toBe(
      findFile(pristine, 'MODELS/model01.yml')!.sha256,
    );
    expect(deriveChanges(pristine, reverted)).toEqual([]);
  });

  test('差分が無いパス・存在しないパスでは同じ inv を返す', async () => {
    const pristine = await createInventory(sampleFiles());
    expect(revertToPristine(pristine, pristine, 'RADIO/radio.yml')).toBe(pristine);
    expect(revertToPristine(pristine, pristine, 'NOPE/none.txt')).toBe(pristine);
  });
});
