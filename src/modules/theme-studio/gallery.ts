// EdgeTX 公式テーマリポジトリ（EdgeTX/themes）の Gallery。
// テーマ実体はリポジトリの THEMES/<名前>/ 配下にあるため、一覧は
// GitHub Contents API の THEMES ディレクトリから取得する。
// （未認証 API はレート制限があるため、応答は localStorage にキャッシュし、
//  取得失敗時はキャッシュで代替する。キャッシュも無ければ正直にエラーにする）
//
// インストールは Lua Library と同じマニフェスト方式に寄せる: テーマの
// ファイル一覧から type='theme' のマニフェストをその場で構築し、既存の
// インストーラ（src/core/packages/installer.ts）に渡す。

import { z } from 'zod';
import { parseManifest, type PackageManifest } from '../../core/packages/manifest';
import type { KeyValueStore } from '../../core/packages/storage';

export const THEMES_REPO = 'EdgeTX/themes';
export const THEMES_API_BASE = `https://api.github.com/repos/${THEMES_REPO}/contents/THEMES`;
export const THEMES_RAW_BASE = `https://raw.githubusercontent.com/${THEMES_REPO}/main/THEMES/`;
export const THEMES_SOURCE_BASE = `https://github.com/${THEMES_REPO}/tree/main/THEMES/`;

const INDEX_CACHE_KEY = 'edgetx-customizer.theme-gallery.v1';
const FILES_CACHE_KEY = 'edgetx-customizer.theme-files.v1';

/** GitHub Contents API の 1 エントリ（必要なフィールドのみ）。 */
const contentEntrySchema = z.object({
  name: z.string(),
  path: z.string(),
  type: z.string(),
  download_url: z.string().nullable().default(null),
});

export type GithubContentEntry = z.infer<typeof contentEntrySchema>;

const contentsSchema = z.array(contentEntrySchema);

/** テーマフォルダに実在するファイルのうち、SD へ入れる対象。
 *  readme.txt や .svg 等はラジオで使わないため含めない。 */
const INSTALLABLE_FILE = /^(theme\.yml|logo\.png|background(_\d+x\d+)?\.png|screenshot[123]\.png)$/;

export function isInstallableThemeFile(name: string): boolean {
  return INSTALLABLE_FILE.test(name);
}

export interface ThemeIndexResult {
  /** テーマフォルダ名の一覧（API の返却順 = アルファベット順） */
  names: string[];
  fromCache: boolean;
}

function parseContents(text: string): GithubContentEntry[] {
  return contentsSchema.parse(JSON.parse(text));
}

/** テーマ一覧（THEMES/ 直下のディレクトリのみ）を取得する。 */
export async function loadThemeIndex(
  fetchFn: (url: string) => Promise<string>,
  store: KeyValueStore,
): Promise<ThemeIndexResult> {
  try {
    const text = await fetchFn(THEMES_API_BASE);
    const entries = parseContents(text);
    store.set(INDEX_CACHE_KEY, text);
    return { names: entries.filter((e) => e.type === 'dir').map((e) => e.name), fromCache: false };
  } catch (fetchError) {
    const cached = store.get(INDEX_CACHE_KEY);
    if (cached) {
      try {
        const entries = parseContents(cached);
        return {
          names: entries.filter((e) => e.type === 'dir').map((e) => e.name),
          fromCache: true,
        };
      } catch {
        // キャッシュが壊れている場合は元のエラーを投げる
      }
    }
    throw fetchError;
  }
}

export interface ThemeFilesResult {
  files: GithubContentEntry[];
  fromCache: boolean;
}

function readFilesCache(store: KeyValueStore): Record<string, string> {
  try {
    const raw = store.get(FILES_CACHE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, string>;
    }
  } catch {
    // 壊れたキャッシュは無視する
  }
  return {};
}

/** 1 テーマのファイル一覧を取得する（テーマ単位でキャッシュ）。 */
export async function loadThemeFiles(
  fetchFn: (url: string) => Promise<string>,
  store: KeyValueStore,
  themeName: string,
): Promise<ThemeFilesResult> {
  const url = `${THEMES_API_BASE}/${encodeURIComponent(themeName)}`;
  try {
    const text = await fetchFn(url);
    const files = parseContents(text);
    const cache = readFilesCache(store);
    cache[themeName] = text;
    store.set(FILES_CACHE_KEY, JSON.stringify(cache));
    return { files, fromCache: false };
  } catch (fetchError) {
    const cached = readFilesCache(store)[themeName];
    if (cached) {
      try {
        return { files: parseContents(cached), fromCache: true };
      } catch {
        // 元のエラーを投げる
      }
    }
    throw fetchError;
  }
}

/** テーマ名からパッケージ名（マニフェストの name）を作る。 */
export function themeManifestName(themeName: string): string {
  const slug = themeName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug ? `theme-${slug}` : 'theme-unnamed';
}

/** スクリーンショット等の raw URL（download_url が無い場合の組み立て用）。 */
export function themeRawUrl(themeName: string, fileName: string): string {
  return `${THEMES_RAW_BASE}${encodeURIComponent(themeName)}/${encodeURIComponent(fileName)}`;
}

/**
 * テーマのファイル一覧からインストール用マニフェストを構築する。
 * theme.yml が無いテーマはインストール対象にできないため null を返す。
 * 含めるのは theme.yml / logo.png / background*.png / screenshot*.png のみ。
 */
export function buildThemeManifest(
  themeName: string,
  files: GithubContentEntry[],
): PackageManifest | null {
  const installable = files.filter(
    (f) => f.type === 'file' && isInstallableThemeFile(f.name),
  );
  if (!installable.some((f) => f.name === 'theme.yml')) return null;
  return parseManifest({
    name: themeManifestName(themeName),
    // リポジトリに版数の概念が無いため、取得元ブランチ名を版として記録する。
    version: 'main',
    author: 'EdgeTX/themes contributors',
    license: 'テーマごとに異なる（各テーマの readme.txt / リポジトリ参照）',
    type: 'theme',
    source: `${THEMES_SOURCE_BASE}${encodeURIComponent(themeName)}`,
    files: installable.map((f) => ({
      url: f.download_url ?? themeRawUrl(themeName, f.name),
      dest: `THEMES/${themeName}/${f.name}`,
    })),
    dependencies: [],
    supportedTargets: [],
    supportedVersions: [],
    galleryName: themeName,
  });
}
