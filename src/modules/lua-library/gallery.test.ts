import { describe, expect, test } from 'vitest';
import { parseManifest } from '../../core/packages/manifest';
import { MemoryStore } from '../../core/packages/storage';
import {
  loadGallery,
  matchManifest,
  screenClassOf,
  screenshotUrl,
  type GalleryEntry,
} from './gallery';

function entry(overrides?: Partial<GalleryEntry>): GalleryEntry {
  return {
    name: 'GPS Logger (BW only)',
    category: 'GPS & Mapping',
    description: 'Logs GPS coordinates.',
    infourl: 'https://github.com/poweredjj/gpslog',
    images: ['ASSETS/gps-logger-bw-only/screenshot-1.png'],
    tags: ['script', 'black-and-white'],
    ...overrides,
  };
}

describe('screenClassOf', () => {
  test('classifies from tags', () => {
    expect(screenClassOf(entry())).toBe('black-and-white');
    expect(screenClassOf(entry({ tags: ['color'] }))).toBe('color');
    expect(screenClassOf(entry({ tags: ['color', 'black-and-white'] }))).toBe('both');
    expect(screenClassOf(entry({ tags: ['script'] }))).toBeNull();
  });
});

describe('screenshotUrl', () => {
  test('resolves relative ASSETS paths against the repo raw base', () => {
    expect(screenshotUrl(entry())).toBe(
      'https://raw.githubusercontent.com/EdgeTX/lua-scripts/main/ASSETS/gps-logger-bw-only/screenshot-1.png',
    );
    expect(screenshotUrl(entry({ images: [] }))).toBeNull();
  });
});

describe('matchManifest', () => {
  test('matches by galleryName, falls back to name', () => {
    const manifest = parseManifest({
      name: 'gpslog',
      galleryName: 'GPS Logger (BW only)',
      version: '1.0',
      author: 'a',
      license: 'MIT',
      type: 'lua',
      source: 'https://github.com/poweredjj/gpslog',
      files: [{ url: 'https://example.com/gpslog.lua', dest: 'SCRIPTS/TELEMETRY/gpslog.lua' }],
    });
    expect(matchManifest(entry(), [manifest])?.name).toBe('gpslog');
    expect(matchManifest(entry({ name: 'Something Else' }), [manifest])).toBeUndefined();
  });
});

describe('loadGallery', () => {
  const SAMPLE = JSON.stringify([entry()]);

  test('fetches, validates and caches', async () => {
    const store = new MemoryStore();
    const result = await loadGallery(async () => SAMPLE, store);
    expect(result.fromCache).toBe(false);
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0].name).toBe('GPS Logger (BW only)');
  });

  test('falls back to cache when the fetch fails', async () => {
    const store = new MemoryStore();
    await loadGallery(async () => SAMPLE, store);
    const result = await loadGallery(async () => {
      throw new Error('network down');
    }, store);
    expect(result.fromCache).toBe(true);
    expect(result.entries).toHaveLength(1);
  });

  test('throws when fetch fails and no cache exists (no fake data)', async () => {
    const store = new MemoryStore();
    await expect(
      loadGallery(async () => {
        throw new Error('network down');
      }, store),
    ).rejects.toThrow('network down');
  });
});
