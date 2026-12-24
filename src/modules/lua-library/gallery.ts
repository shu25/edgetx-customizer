// EdgeTX 公式 Lua Scripts Gallery（scripts.json）の読み込み。
// 事実（調査済み）: scripts.json の各エントリが持つのは name / category /
// description / infourl / images / tags のみ。ダウンロード URL・版数・作者・
// ライセンスは存在しないため、インストール可否は Customizer 側の
// マニフェスト登録の有無で決まる（このモジュールは索引の取得と表示のみ）。

import { z } from 'zod';
import type { PackageManifest } from '../../core/packages/manifest';
import type { KeyValueStore } from '../../core/packages/storage';

export const GALLERY_URL =
  'https://raw.githubusercontent.com/EdgeTX/lua-scripts/main/scripts.json';
/** images の相対パスを解決するベース URL */
export const GALLERY_RAW_BASE = 'https://raw.githubusercontent.com/EdgeTX/lua-scripts/main/';

const CACHE_KEY = 'edgetx-customizer.lua-gallery.v1';

/** Gallery の実カテゴリ（scripts.json の実データに基づく） */
export const GALLERY_CATEGORIES = [
  'Telemetry & Widgets',
  'Radio Tools',
  'GPS & Mapping',
  'Logging & Analysis',
  'Flight Controller Config',
  'Games & Fun',
  'Audio & Media',
] as const;

const galleryEntrySchema = z.object({
  name: z.string(),
  category: z.string(),
  description: z.string(),
  infourl: z.string(),
  images: z.array(z.string()).default([]),
  tags: z.array(z.string()).default([]),
});

export type GalleryEntry = z.infer<typeof galleryEntrySchema>;

const gallerySchema = z.array(galleryEntrySchema);

export type ScreenClassFilter = 'color' | 'black-and-white';

/** tags から画面クラスを判定する。両方あれば 'both'、どちらもなければ null。 */
export function screenClassOf(entry: GalleryEntry): 'color' | 'black-and-white' | 'both' | null {
  const color = entry.tags.includes('color');
  const bw = entry.tags.includes('black-and-white');
  if (color && bw) return 'both';
  if (color) return 'color';
  if (bw) return 'black-and-white';
  return null;
}

/** スクリーンショットの絶対 URL（先頭の 1 枚）。なければ null。 */
export function screenshotUrl(entry: GalleryEntry): string | null {
  const first = entry.images[0];
  if (!first) return null;
  return first.startsWith('http') ? first : GALLERY_RAW_BASE + first;
}

/** Gallery エントリに対応する Customizer マニフェストを探す。なければ undefined。 */
export function matchManifest(
  entry: GalleryEntry,
  manifests: PackageManifest[],
): PackageManifest | undefined {
  return manifests.find((m) => (m.galleryName ?? m.name) === entry.name);
}

export interface GalleryLoadResult {
  entries: GalleryEntry[];
  /** キャッシュから返した場合は true */
  fromCache: boolean;
}

/**
 * scripts.json を取得する。成功したら生 JSON をキャッシュに保存する。
 * 取得に失敗した場合はキャッシュで代替し、それも無ければ例外を投げる
 * （捏造した同梱データで代替することはしない）。
 */
export async function loadGallery(
  fetchFn: (url: string) => Promise<string>,
  store: KeyValueStore,
): Promise<GalleryLoadResult> {
  try {
    const text = await fetchFn(GALLERY_URL);
    const entries = gallerySchema.parse(JSON.parse(text));
    store.set(CACHE_KEY, text);
    return { entries, fromCache: false };
  } catch (fetchError) {
    const cached = store.get(CACHE_KEY);
    if (cached) {
      try {
        return { entries: gallerySchema.parse(JSON.parse(cached)), fromCache: true };
      } catch {
        // キャッシュが壊れている場合は元のエラーを投げる
      }
    }
    throw fetchError;
  }
}

/** ブラウザ用: fetch でテキストを取得する既定実装。 */
export async function fetchText(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${url}`);
  return res.text();
}
