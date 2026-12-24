// 取り込んだ SD 内容物から機種プロファイル（ディスプレイクラス＋候補機種）を判定する。
//
// 判定の確度は必ず結果に含める（仕様 §12: 未検証を対応確認済みに見せない）。
//  - 'confirmed'（確認済み）: ファームウェアファイル名の接頭辞が公式ターゲット表と一致した
//  - 'estimated'（推定）: フォルダ構成からの推定のみ
//  - 'unknown'（不明）: 根拠なし
//
// フォルダ構成の根拠は公式 SD リポジトリ（EdgeTX/edgetx-sdcard）の実構成に基づく:
//  - bw128x64: SCRIPTS のみ（WIDGETS / IMAGES / THEMES フォルダは存在しない）
//  - bw212x64: SCRIPTS + IMAGES（WIDGETS なし）
//  - カラークラス: SCRIPTS + WIDGETS + TEMPLATES（+ THEMES）

import {
  DEVICE_TARGETS,
  targetsForClass,
  type DeviceTarget,
  type DisplayClassId,
} from '../../data/device-profiles/targets';
import { findFile, hasTopLevelDir, type SdInventory } from '../file-system/inventory';

export type Confidence = 'confirmed' | 'estimated' | 'unknown';

export interface DetectionResult {
  /** ディスプレイクラス判定の確度 */
  status: Confidence;
  displayClass?: DisplayClassId;
  /** カラー / モノクロ（クラスが特定できない場合でも分かる範囲で） */
  color?: boolean;
  /** 候補機種。ファームウェア名で特定できた場合はその 1 件。 */
  candidateTargets: DeviceTarget[];
  /** ファームウェアファイル名から特定できた機種（あれば） */
  matchedTarget?: DeviceTarget;
  /** 検出したファームウェアファイルのパス */
  firmwareFiles: string[];
  /** edgetx.sdcard.version の内容（あれば） */
  sdVersion?: string;
  /** 判定根拠（ユーザー表示用） */
  reasons: string[];
  warnings: string[];
}

const COLOR_CLASSES: DisplayClassId[] = ['c320x240', 'c320x480', 'c480x272', 'c480x320', 'c800x480'];

function basename(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx >= 0 ? path.slice(idx + 1) : path;
}

/** ファイル名が公式ターゲットの接頭辞 + '.bin' に一致するか判定する。 */
export function matchFirmwareFile(fileName: string): DeviceTarget | undefined {
  const lower = basename(fileName).toLowerCase();
  if (!lower.endsWith('.bin')) return undefined;
  // 接頭辞の長い順に照合する（例: 'x10express-' を 'x10-' より優先）。
  const byPrefixLength = [...DEVICE_TARGETS].sort(
    (a, b) => b.firmwarePrefix.length - a.firmwarePrefix.length,
  );
  return byPrefixLength.find((t) => lower.startsWith(t.firmwarePrefix));
}

export function detectProfile(inv: SdInventory): DetectionResult {
  const reasons: string[] = [];
  const warnings: string[] = [];

  // --- SD バージョン ---
  let sdVersion: string | undefined;
  const versionEntry = findFile(inv, 'edgetx.sdcard.version');
  if (versionEntry) {
    sdVersion = new TextDecoder().decode(versionEntry.bytes).trim() || undefined;
    if (sdVersion) reasons.push(`edgetx.sdcard.version = ${sdVersion}`);
  }

  if (inv.files.length === 0) {
    return {
      status: 'unknown',
      candidateTargets: [],
      firmwareFiles: [],
      sdVersion,
      reasons,
      warnings: ['ファイルが取り込まれていません'],
    };
  }
  if (!sdVersion) {
    warnings.push('edgetx.sdcard.version が見つかりません（SD バージョン不明）');
  }

  // --- ファームウェアファイル名からの特定 ---
  const firmwareFiles: string[] = [];
  const matched = new Map<string, DeviceTarget>();
  for (const file of inv.files) {
    const target = matchFirmwareFile(file.path);
    if (target) {
      firmwareFiles.push(file.path);
      matched.set(target.firmwarePrefix, target);
    }
  }
  const matchedTargets = [...matched.values()];
  if (matchedTargets.length === 1) {
    const target = matchedTargets[0];
    reasons.push(
      `ファームウェアファイル名（${firmwareFiles.join(', ')}）が公式ターゲット「${target.name}」と一致`,
    );
    return {
      status: 'confirmed',
      displayClass: target.displayClass,
      color: target.displayClass.startsWith('c'),
      candidateTargets: [target],
      matchedTarget: target,
      firmwareFiles,
      sdVersion,
      reasons,
      warnings,
    };
  }
  if (matchedTargets.length > 1) {
    warnings.push('複数の異なる機種のファームウェアファイルが含まれています');
    const classes = new Set(matchedTargets.map((t) => t.displayClass));
    const onlyClass = classes.size === 1 ? matchedTargets[0].displayClass : undefined;
    if (onlyClass) reasons.push('ファームウェアファイル名からディスプレイクラスは特定できた');
    return {
      status: onlyClass ? 'confirmed' : 'estimated',
      displayClass: onlyClass,
      color: onlyClass ? onlyClass.startsWith('c') : undefined,
      candidateTargets: matchedTargets,
      firmwareFiles,
      sdVersion,
      reasons,
      warnings,
    };
  }

  // --- フォルダ構成からの推定 ---
  const hasWidgets = hasTopLevelDir(inv, 'WIDGETS');
  const hasThemes = hasTopLevelDir(inv, 'THEMES');
  const hasImages = hasTopLevelDir(inv, 'IMAGES');
  const looksLikeEdgetxSd =
    hasTopLevelDir(inv, 'RADIO') || hasTopLevelDir(inv, 'MODELS') || hasTopLevelDir(inv, 'SCRIPTS');

  if (hasWidgets || hasThemes) {
    reasons.push('WIDGETS / THEMES フォルダがあるためカラー機向け SD と推定（解像度は特定できない）');
    warnings.push('機種は推定です。ファームウェアファイルを取り込むと特定できます');
    return {
      status: 'estimated',
      color: true,
      candidateTargets: COLOR_CLASSES.flatMap((c) => targetsForClass(c)),
      firmwareFiles,
      sdVersion,
      reasons,
      warnings,
    };
  }
  if (hasImages) {
    reasons.push('IMAGES フォルダはあるが WIDGETS がないため、公式 bw212x64 構成と一致すると推定');
    warnings.push('機種は推定です。ファームウェアファイルを取り込むと特定できます');
    return {
      status: 'estimated',
      displayClass: 'bw212x64',
      color: false,
      candidateTargets: targetsForClass('bw212x64'),
      firmwareFiles,
      sdVersion,
      reasons,
      warnings,
    };
  }
  if (looksLikeEdgetxSd) {
    reasons.push('カラー機向けフォルダ（WIDGETS / IMAGES / THEMES）がなく、公式 bw128x64 構成と一致すると推定');
    warnings.push('機種は推定です。ファームウェアファイルを取り込むと特定できます');
    return {
      status: 'estimated',
      displayClass: 'bw128x64',
      color: false,
      candidateTargets: targetsForClass('bw128x64'),
      firmwareFiles,
      sdVersion,
      reasons,
      warnings,
    };
  }

  warnings.push('EdgeTX の SD 構成として認識できませんでした');
  return {
    status: 'unknown',
    candidateTargets: [],
    firmwareFiles,
    sdVersion,
    reasons,
    warnings,
  };
}
