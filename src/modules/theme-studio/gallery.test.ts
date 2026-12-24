import { describe, expect, test } from 'vitest';
import { MemoryStore } from '../../core/packages/storage';
import {
  THEMES_API_BASE,
  buildThemeManifest,
  isInstallableThemeFile,
  loadThemeFiles,
  loadThemeIndex,
  themeManifestName,
  type GithubContentEntry,
} from './gallery';

// GitHub Contents API の応答形状を模したフィクスチャ（実データの捏造ではなく
// テスト用の API レスポンス形）。THEMES/ 直下にはテーマフォルダ（dir）と
// リポジトリ管理用ファイル（file）が混在する。
const INDEX_JSON = JSON.stringify([
  { name: 'Dark_Theme', path: 'THEMES/Dark_Theme', type: 'dir', download_url: null },
  { name: 'RCVR Cool Blue', path: 'THEMES/RCVR Cool Blue', type: 'dir', download_url: null },
  { name: 'README.md', path: 'THEMES/README.md', type: 'file', download_url: 'https://raw.githubusercontent.com/EdgeTX/themes/main/THEMES/README.md' },
]);

function fileEntry(name: string, overrides?: Partial<GithubContentEntry>): GithubContentEntry {
  return {
    name,
    path: `THEMES/Dark_Theme/${name}`,
    type: 'file',
    download_url: `https://raw.githubusercontent.com/EdgeTX/themes/main/THEMES/Dark_Theme/${encodeURIComponent(name)}`,
    ...overrides,
  };
}

// 実テーマ（Dark_Theme）の実在ファイル構成に基づく一覧。
const DARK_THEME_FILES: GithubContentEntry[] = [
  fileEntry('background_320x240.png'),
  fileEntry('background_480x272.png'),
  fileEntry('logo.png'),
  fileEntry('readme.txt'),
  fileEntry('screenshot1.png'),
  fileEntry('screenshot2.png'),
  fileEntry('screenshot3.png'),
  fileEntry('theme.yml'),
];

describe('loadThemeIndex', () => {
  test('returns only directories, and caches the raw response', async () => {
    const store = new MemoryStore();
    const urls: string[] = [];
    const result = await loadThemeIndex(async (url) => {
      urls.push(url);
      return INDEX_JSON;
    }, store);
    expect(urls).toEqual([THEMES_API_BASE]);
    expect(result.fromCache).toBe(false);
    expect(result.names).toEqual(['Dark_Theme', 'RCVR Cool Blue']);
  });

  test('falls back to cache on fetch failure; throws when no cache', async () => {
    const store = new MemoryStore();
    await loadThemeIndex(async () => INDEX_JSON, store);
    const cached = await loadThemeIndex(async () => {
      throw new Error('rate limited');
    }, store);
    expect(cached.fromCache).toBe(true);
    expect(cached.names).toEqual(['Dark_Theme', 'RCVR Cool Blue']);

    await expect(
      loadThemeIndex(async () => {
        throw new Error('offline');
      }, new MemoryStore()),
    ).rejects.toThrow('offline');
  });
});

describe('loadThemeFiles', () => {
  test('requests the per-theme contents URL (name is URL-encoded)', async () => {
    const store = new MemoryStore();
    const urls: string[] = [];
    const result = await loadThemeFiles(
      async (url) => {
        urls.push(url);
        return JSON.stringify(DARK_THEME_FILES);
      },
      store,
      'RCVR Cool Blue',
    );
    expect(urls).toEqual([`${THEMES_API_BASE}/RCVR%20Cool%20Blue`]);
    expect(result.files).toHaveLength(DARK_THEME_FILES.length);
    expect(result.fromCache).toBe(false);
  });
});

describe('isInstallableThemeFile', () => {
  test('accepts radio-usable files only', () => {
    expect(isInstallableThemeFile('theme.yml')).toBe(true);
    expect(isInstallableThemeFile('logo.png')).toBe(true);
    expect(isInstallableThemeFile('background.png')).toBe(true);
    expect(isInstallableThemeFile('background_480x272.png')).toBe(true);
    expect(isInstallableThemeFile('screenshot3.png')).toBe(true);
    expect(isInstallableThemeFile('screenshot4.png')).toBe(false);
    expect(isInstallableThemeFile('readme.txt')).toBe(false);
    expect(isInstallableThemeFile('background_480x272.svg')).toBe(false);
  });
});

describe('buildThemeManifest', () => {
  test('constructs a valid theme manifest from a real-shaped file list', () => {
    const manifest = buildThemeManifest('Dark_Theme', DARK_THEME_FILES);
    expect(manifest).not.toBeNull();
    expect(manifest!.type).toBe('theme');
    expect(manifest!.name).toBe('theme-dark-theme');
    expect(manifest!.galleryName).toBe('Dark_Theme');
    const dests = manifest!.files.map((f) => f.dest);
    // readme.txt は含まれない。インストール対象は 7 ファイル。
    expect(dests).toEqual([
      'THEMES/Dark_Theme/background_320x240.png',
      'THEMES/Dark_Theme/background_480x272.png',
      'THEMES/Dark_Theme/logo.png',
      'THEMES/Dark_Theme/screenshot1.png',
      'THEMES/Dark_Theme/screenshot2.png',
      'THEMES/Dark_Theme/screenshot3.png',
      'THEMES/Dark_Theme/theme.yml',
    ]);
    for (const f of manifest!.files) {
      expect(f.url).toMatch(/^https:\/\/raw\.githubusercontent\.com\/EdgeTX\/themes\//);
    }
  });

  test('returns null when theme.yml is missing', () => {
    const files = DARK_THEME_FILES.filter((f) => f.name !== 'theme.yml');
    expect(buildThemeManifest('Dark_Theme', files)).toBeNull();
  });

  test('slugifies theme names with spaces for the manifest name', () => {
    expect(themeManifestName('RCVR Cool Blue')).toBe('theme-rcvr-cool-blue');
    const files = [fileEntry('theme.yml'), fileEntry('logo.png')];
    const manifest = buildThemeManifest('RCVR Cool Blue', files);
    expect(manifest!.name).toBe('theme-rcvr-cool-blue');
    expect(manifest!.files[0].dest).toBe('THEMES/RCVR Cool Blue/theme.yml');
    expect(manifest!.source).toContain('RCVR%20Cool%20Blue');
  });
});
