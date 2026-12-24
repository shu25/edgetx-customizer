import { describe, expect, test } from 'vitest';
import {
  createInventory,
  findFile,
  sha256Hex,
  type RawFile,
} from '../file-system/inventory';
import { parseManifest, type PackageManifest } from './manifest';
import {
  AlreadyInstalledError,
  ConflictError,
  Sha256MismatchError,
  findInstallRecord,
  installPackage,
  loadInstallRecords,
  uninstallPackage,
  type FetchBytes,
} from './installer';
import { MemoryStore } from './storage';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const dec = (b: Uint8Array): string => new TextDecoder().decode(b);

const LUA_A = enc('-- script A\nreturn { name = "A" }\n');
const LUA_B = enc('-- script B\nreturn { name = "B" }\n');
const ORIGINAL = enc('-- original user file\n');

function mockFetch(map: Record<string, Uint8Array>): FetchBytes {
  return async (url) => {
    const bytes = map[url];
    if (!bytes) throw new Error(`404: ${url}`);
    return bytes;
  };
}

async function testManifest(overrides?: Partial<PackageManifest>): Promise<PackageManifest> {
  return parseManifest({
    name: 'test-script',
    version: '1.2.3',
    author: 'Test Author',
    license: 'MIT',
    type: 'lua',
    source: 'https://github.com/example/test-script',
    files: [
      {
        url: 'https://example.com/a.lua',
        dest: 'SCRIPTS/TOOLS/a.lua',
        sha256: await sha256Hex(LUA_A),
      },
      { url: 'https://example.com/b.lua', dest: 'SCRIPTS/TOOLS/b.lua' },
    ],
    dependencies: [],
    supportedTargets: [],
    supportedVersions: [],
    ...overrides,
  });
}

const FETCH_MAP = { 'https://example.com/a.lua': LUA_A, 'https://example.com/b.lua': LUA_B };

function baseInventory(extra: RawFile[] = []) {
  return createInventory([
    { path: 'RADIO/radio.yml', bytes: enc('checksum: 1\r\n') },
    ...extra,
  ]);
}

describe('manifest validation', () => {
  test('accepts a valid manifest and fills defaults', async () => {
    const m = await testManifest();
    expect(m.name).toBe('test-script');
    expect(m.files).toHaveLength(2);
    const minimal = parseManifest({
      name: 'x',
      version: '0.1',
      author: 'a',
      license: 'MIT',
      type: 'lua',
      source: 'https://example.com',
      files: [{ url: 'https://example.com/x.lua', dest: 'SCRIPTS/TOOLS/x.lua' }],
    });
    expect(minimal.dependencies).toEqual([]);
    expect(minimal.supportedTargets).toEqual([]);
  });

  test('rejects invalid manifests', async () => {
    const good = await testManifest();
    // http URL
    expect(() =>
      parseManifest({ ...good, files: [{ url: 'http://example.com/a.lua', dest: 'SCRIPTS/TOOLS/a.lua' }] }),
    ).toThrow();
    // path traversal dest
    expect(() =>
      parseManifest({ ...good, files: [{ url: 'https://example.com/a.lua', dest: '../evil.lua' }] }),
    ).toThrow();
    // absolute dest
    expect(() =>
      parseManifest({ ...good, files: [{ url: 'https://example.com/a.lua', dest: '/abs.lua' }] }),
    ).toThrow();
    // missing version
    const { version: _v, ...noVersion } = good;
    expect(() => parseManifest(noVersion)).toThrow();
    // malformed sha256
    expect(() =>
      parseManifest({
        ...good,
        files: [{ url: 'https://example.com/a.lua', dest: 'SCRIPTS/TOOLS/a.lua', sha256: 'XYZ' }],
      }),
    ).toThrow();
    // empty files
    expect(() => parseManifest({ ...good, files: [] })).toThrow();
  });
});

describe('installPackage', () => {
  test('installs files into the inventory and records hashes', async () => {
    const store = new MemoryStore();
    const manifest = await testManifest();
    const inv = await baseInventory();
    const { inventory: next, record } = await installPackage(
      { fetchBytes: mockFetch(FETCH_MAP), store },
      manifest,
      inv,
    );

    expect(dec(findFile(next, 'SCRIPTS/TOOLS/a.lua')!.bytes)).toBe(dec(LUA_A));
    expect(dec(findFile(next, 'SCRIPTS/TOOLS/b.lua')!.bytes)).toBe(dec(LUA_B));
    expect(findFile(next, 'SCRIPTS/TOOLS/a.lua')!.modified).toBe(true);
    // unrelated file untouched
    expect(findFile(next, 'RADIO/radio.yml')).toBeDefined();

    expect(record.name).toBe('test-script');
    expect(record.version).toBe('1.2.3');
    expect(record.files).toHaveLength(2);
    expect(record.files[0].sha256).toBe(await sha256Hex(LUA_A));
    expect(record.files[0].backupBase64).toBeNull();
    const stored = findInstallRecord(store, 'test-script');
    expect(stored?.installedAt).toBe(record.installedAt);
    expect(loadInstallRecords(store)).toHaveLength(1);
  });

  test('installing the same package twice is rejected', async () => {
    const store = new MemoryStore();
    const manifest = await testManifest();
    const inv = await baseInventory();
    const deps = { fetchBytes: mockFetch(FETCH_MAP), store };
    const { inventory: next } = await installPackage(deps, manifest, inv);
    await expect(installPackage(deps, manifest, next)).rejects.toBeInstanceOf(
      AlreadyInstalledError,
    );
  });

  test('sha256 mismatch aborts without writing anything', async () => {
    const store = new MemoryStore();
    const manifest = await testManifest({
      files: [
        {
          url: 'https://example.com/a.lua',
          dest: 'SCRIPTS/TOOLS/a.lua',
          sha256: '0'.repeat(64),
        },
      ],
    });
    const inv = await baseInventory();
    await expect(
      installPackage({ fetchBytes: mockFetch(FETCH_MAP), store }, manifest, inv),
    ).rejects.toBeInstanceOf(Sha256MismatchError);
    expect(findFile(inv, 'SCRIPTS/TOOLS/a.lua')).toBeUndefined();
    expect(loadInstallRecords(store)).toHaveLength(0);
  });
});

describe('conflict handling and uninstall restore', () => {
  test('conflict without approval aborts; with approval installs and backs up; uninstall restores the original', async () => {
    const store = new MemoryStore();
    const manifest = await testManifest();
    const inv = await baseInventory([
      { path: 'SCRIPTS/TOOLS/a.lua', bytes: ORIGINAL },
    ]);
    const deps = { fetchBytes: mockFetch(FETCH_MAP), store };

    // 承認なし → ConflictError、何も書かれない
    const err = await installPackage(deps, manifest, inv).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as ConflictError).dests).toEqual(['SCRIPTS/TOOLS/a.lua']);
    expect(dec(findFile(inv, 'SCRIPTS/TOOLS/a.lua')!.bytes)).toBe(dec(ORIGINAL));
    expect(loadInstallRecords(store)).toHaveLength(0);

    // 承認あり → インストールされ、バックアップが記録される
    const { inventory: installed, record } = await installPackage(deps, manifest, inv, {
      approveOverwrite: ['SCRIPTS/TOOLS/a.lua'],
    });
    expect(dec(findFile(installed, 'SCRIPTS/TOOLS/a.lua')!.bytes)).toBe(dec(LUA_A));
    const aRecord = record.files.find((f) => f.dest === 'SCRIPTS/TOOLS/a.lua')!;
    expect(aRecord.originalSha256).toBe(await sha256Hex(ORIGINAL));
    expect(aRecord.backupBase64).not.toBeNull();

    // アンインストール → 元ファイルが復元され、新規ファイルは消え、記録も消える
    const { inventory: restored } = await uninstallPackage({ store }, 'test-script', installed);
    const restoredA = findFile(restored, 'SCRIPTS/TOOLS/a.lua');
    expect(restoredA).toBeDefined();
    expect(dec(restoredA!.bytes)).toBe(dec(ORIGINAL));
    expect(restoredA!.modified).toBe(false);
    expect(findFile(restored, 'SCRIPTS/TOOLS/b.lua')).toBeUndefined();
    expect(loadInstallRecords(store)).toHaveLength(0);
  });

  test('identical existing file is not a conflict', async () => {
    const store = new MemoryStore();
    const manifest = await testManifest();
    const inv = await baseInventory([{ path: 'SCRIPTS/TOOLS/a.lua', bytes: LUA_A }]);
    const { inventory: next } = await installPackage(
      { fetchBytes: mockFetch(FETCH_MAP), store },
      manifest,
      inv,
    );
    expect(findFile(next, 'SCRIPTS/TOOLS/a.lua')).toBeDefined();
  });

  test('uninstall without a record throws', async () => {
    const store = new MemoryStore();
    const inv = await baseInventory();
    await expect(uninstallPackage({ store }, 'nope', inv)).rejects.toThrow();
  });
});
