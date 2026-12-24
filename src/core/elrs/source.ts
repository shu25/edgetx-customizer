// ExpressLRS 公式ファームウェアの入手経路と、配布 ZIP からの .bin 抽出。
//
// 確認済みの配布形態 (2026-11-11、実物検証):
// - ファームウェアは GitHub Releases ではなく公式 artifactory で配布される。
//   `https://artifactory.expresslrs.org/ExpressLRS/index.json` が
//   版数タグ → コミットハッシュの対応表で、実ファイルは
//   `https://artifactory.expresslrs.org/ExpressLRS/<hash>/firmware.zip`。
// - ZIP の中身は `firmware/<地域>/<ターゲット>/firmware.bin` 形式
//   （地域 = FCC / LBT が規制ドメインの選択そのもの。2.4GHz 帯はこの 2 地域）。
// - artifactory の応答には Access-Control-Allow-Origin が無いため、
//   ブラウザの fetch() では取得できない（実測）。EdgeTX Firmware と同様、
//   UI の本線は「リンクでダウンロード → ファイル選択で取り込み」とする。

import JSZip from 'jszip';

/** 版数インデックス（タグ → ハッシュ対応表）の URL。 */
export const ARTIFACTORY_INDEX_URL = 'https://artifactory.expresslrs.org/ExpressLRS/index.json';
/** 公式 Web Flasher（書き込み手段の案内用）。 */
export const WEB_FLASHER_URL = 'https://expresslrs.github.io/web-flasher/';

/** 版数タグに対応する firmware.zip のダウンロード URL を組み立てる。 */
export function firmwareZipUrlForHash(hash: string): string {
  if (!/^[0-9a-f]{40}$/.test(hash)) {
    throw new Error(`コミットハッシュの形式が不正です: "${hash}"`);
  }
  return `https://artifactory.expresslrs.org/ExpressLRS/${hash}/firmware.zip`;
}

export interface ElrsZipEntry {
  /** ZIP 内パス（例: firmware/FCC/Unified_ESP32_2400_TX/firmware.bin）。 */
  path: string;
  /** 地域ディレクトリ名（= 規制ドメイン。例: FCC / LBT）。 */
  region: string;
  /** ターゲットディレクトリ名（例: Unified_ESP32_2400_TX）。 */
  targetDir: string;
}

const ENTRY_RE = /^firmware\/([^/]+)\/([^/]+)\/firmware\.bin$/i;

/**
 * 配布 ZIP 内の ESP 向け firmware.bin 候補を列挙する。
 * 地域（ドメイン）を推測で決めないため、呼び出し側で必ずユーザーに選ばせる。
 */
export async function listElrsBinsInZip(zipBytes: Uint8Array): Promise<ElrsZipEntry[]> {
  const zip = await JSZip.loadAsync(zipBytes);
  const entries: ElrsZipEntry[] = [];
  zip.forEach((relativePath, file) => {
    if (file.dir) return;
    const m = ENTRY_RE.exec(relativePath);
    if (m) entries.push({ path: relativePath, region: m[1], targetDir: m[2] });
  });
  entries.sort((a, b) => a.path.localeCompare(b.path));
  return entries;
}

/** ZIP から指定パスの .bin を取り出す。 */
export async function extractElrsBin(
  zipBytes: Uint8Array,
  path: string,
): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(zipBytes);
  const file = zip.file(path);
  if (!file) throw new Error(`ZIP 内に ${path} が見つかりません`);
  return file.async('uint8array');
}

/** ファイル名が .zip かどうか（取り込み経路の判定用）。 */
export function looksLikeZip(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 && // 'P'
    bytes[1] === 0x4b && // 'K'
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  );
}
