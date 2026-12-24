// 公式ファームウェアの入手経路と ZIP からの .bin 抽出。
//
// 確認済みの配布形態 (2026-11-11、公式リリース v2.11.8 で実物検証):
// - EdgeTX/edgetx の GitHub Releases で `edgetx-firmware-v<版>.zip` が配布され、
//   中に全ターゲット分の `<接頭辞>-<git短縮ハッシュ>.bin` が入っている
//   （例: pocket-110a927.bin）。接頭辞はリポジトリ直下の fw.json の targets 対応表と一致する。
// - 注意: release-assets の応答には Access-Control-Allow-Origin が無いため、
//   ブラウザの fetch() では ZIP を直接取得できない（CORS で遮断される）。
//   そのため UI の本線は「ダウンロードリンク（通常のブラウザダウンロード）→
//   ファイル選択で取り込み」とし、fetch は試行扱いにする。

import JSZip from 'jszip';
import { DEVICE_TARGETS, type DeviceTarget } from '../../data/device-profiles/targets';

/** スプラッシュパッチ対象 = 128x64 モノクロ機（全 17 機種）。 */
export const SPLASH_PATCH_TARGETS: DeviceTarget[] = DEVICE_TARGETS.filter(
  (t) => t.displayClass === 'bw128x64',
);

export const RELEASES_PAGE_URL = 'https://github.com/EdgeTX/edgetx/releases';
export const LATEST_RELEASE_API_URL =
  'https://api.github.com/repos/EdgeTX/edgetx/releases/latest';

/** 版数表記を正規化する（'v2.11.8' → '2.11.8'）。不正な文字があれば例外。 */
export function normalizeVersion(version: string): string {
  const v = version.trim().replace(/^v/i, '');
  if (!/^[0-9][0-9A-Za-z.-]*$/.test(v)) {
    throw new Error(`バージョン表記が不正です: "${version}"`);
  }
  return v;
}

/** 公式ファームウェア ZIP のダウンロード URL（実在を確認済みの URL 形式）。 */
export function firmwareZipUrl(version: string): string {
  const v = normalizeVersion(version);
  return `https://github.com/EdgeTX/edgetx/releases/download/v${v}/edgetx-firmware-v${v}.zip`;
}

export function firmwareZipName(version: string): string {
  return `edgetx-firmware-v${normalizeVersion(version)}.zip`;
}

/** GitHub API で最新リリースの版数を取得する（'v' なしで返す）。 */
export async function fetchLatestVersion(
  fetchFn: typeof fetch = fetch,
): Promise<string> {
  const res = await fetchFn(LATEST_RELEASE_API_URL, {
    headers: { Accept: 'application/vnd.github+json' },
  });
  if (!res.ok) {
    throw new Error(`GitHub API が ${res.status} を返しました（レート制限の可能性があります）`);
  }
  const data = (await res.json()) as { tag_name?: unknown };
  if (typeof data.tag_name !== 'string') {
    throw new Error('GitHub API の応答に tag_name がありません');
  }
  return normalizeVersion(data.tag_name);
}

export interface ExtractedBin {
  /** ZIP 内のファイル名（例: pocket-110a927.bin）。 */
  name: string;
  bytes: Uint8Array;
}

/**
 * ファームウェア ZIP から対象機種の .bin を 1 件だけ抽出する。
 * 接頭辞に一致する .bin が 0 件または複数件なら例外（推測で選ばない）。
 */
export async function extractTargetBin(
  zipBytes: Uint8Array,
  firmwarePrefix: string,
): Promise<ExtractedBin> {
  const zip = await JSZip.loadAsync(zipBytes);
  const candidates: string[] = [];
  zip.forEach((relativePath, file) => {
    if (file.dir) return;
    const base = relativePath.split('/').pop() ?? relativePath;
    if (base.startsWith(firmwarePrefix) && base.toLowerCase().endsWith('.bin')) {
      candidates.push(relativePath);
    }
  });
  if (candidates.length === 0) {
    throw new Error(
      `ZIP 内に接頭辞 "${firmwarePrefix}" の .bin が見つかりません（公式ファームウェア ZIP か確認してください）`,
    );
  }
  if (candidates.length > 1) {
    throw new Error(
      `接頭辞 "${firmwarePrefix}" の .bin が複数あります: ${candidates.join(', ')}`,
    );
  }
  const name = candidates[0];
  const data = await zip.file(name)!.async('uint8array');
  return { name: name.split('/').pop() ?? name, bytes: data };
}
