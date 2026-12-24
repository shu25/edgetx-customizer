// Customizer に同梱する検証済み Lua マニフェスト。
// 同梱条件: 実在するファイル URL を実際に取得し、HTTP 200・内容が本物の
// スクリプトであること・sha256 を確認できたものだけを載せる。
//
// 検証済み (2026-11-11):
// - GPS Logger (poweredjj/gpslog): raw の gpslog.lua を取得して確認。
//   HTTP 200、5228 バイト、先頭コメントに版数 1.0 と保存先
//   「Copy gpslog.lua to /SCRIPTS/TELEMETRY」の明記あり。
//   sha256 は取得したバイト列から算出した値。

import { parseManifest, type PackageManifest } from '../../core/packages/manifest';

const GPSLOG: PackageManifest = parseManifest({
  name: 'gpslog',
  galleryName: 'GPS Logger (BW only)',
  version: '1.0',
  author: 'Marcin Śmidowicz (poweredjj)',
  license: '作者コメントにより使用・改変可（正式なライセンス名の表記なし）',
  type: 'lua',
  source: 'https://github.com/poweredjj/gpslog',
  files: [
    {
      url: 'https://raw.githubusercontent.com/poweredjj/gpslog/main/gpslog.lua',
      dest: 'SCRIPTS/TELEMETRY/gpslog.lua',
      sha256: 'ceaadafcebbd17d2d52b0c9abab958c949dc1fdc8f0eeff10d1ec3fdda6bb44a',
    },
  ],
  dependencies: [],
  // 作者のテスト環境としてソース冒頭に明記されている機種
  supportedTargets: ['RadioMaster Pocket', 'RadioMaster GX12'],
  supportedVersions: [],
});

export const LUA_MANIFESTS: PackageManifest[] = [GPSLOG];
