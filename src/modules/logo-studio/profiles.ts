// Logo Studio のターゲットプロファイル定義。
// 根拠は RESEARCH.md §4（ファームウェアソースで確認済み）:
//  - カラー機: 起動ロゴは /IMAGES/splash.png、終了画像は /IMAGES/shutdown.png（v2.10+）で
//    SD 差し替え可能。モデル画像は PNG 192×114。
//  - bw212x64: モデル画像は BMP 4bit グレースケール 64×32、/IMAGES/ に配置。
//  - bw128x64: SD 上にロゴ・モデル画像の保存先は存在しない。起動ロゴはファームウェア
//    内蔵のみのため、Companion 方式のファームウェアパッチ用 BMP（128×64 1bit）を
//    ダウンロード提供するに留め、架空の SD パスは絶対に作らない。

import type { DisplayClass } from '../../data/device-profiles/targets';

export type LogoFormat = 'png' | 'bmp1' | 'bmp4';

export interface LogoProfile {
  id: string;
  label: string;
  width: number;
  height: number;
  format: LogoFormat;
  /** ダウンロード時のファイル名（モデル画像は入力名を使う）。 */
  fileName: (modelName: string) => string;
  /** SD 上の保存先。null のプロファイルはダウンロード専用（SD に保存先が存在しない）。 */
  sdPath: ((modelName: string) => string) | null;
  note?: string;
}

/** ディスプレイクラスに対して意味のあるプロファイルだけを返す。 */
export function profilesForClass(dc: DisplayClass): LogoProfile[] {
  if (dc.color) {
    return [
      {
        id: 'splash',
        label: `起動ロゴ（splash.png） ${dc.width}×${dc.height} PNG`,
        width: dc.width,
        height: dc.height,
        format: 'png',
        fileName: () => 'splash.png',
        sdPath: () => 'IMAGES/splash.png',
      },
      {
        id: 'shutdown',
        label: `終了画像（shutdown.png） ${dc.width}×${dc.height} PNG`,
        width: dc.width,
        height: dc.height,
        format: 'png',
        fileName: () => 'shutdown.png',
        sdPath: () => 'IMAGES/shutdown.png',
        note: '終了画像の SD 差し替えは EdgeTX v2.10 以降で対応',
      },
      {
        id: 'model-color',
        label: 'モデル画像 192×114 PNG',
        width: 192,
        height: 114,
        format: 'png',
        fileName: (name) => `${name}.png`,
        sdPath: (name) => `IMAGES/${name}.png`,
      },
    ];
  }
  if (dc.id === 'bw212x64') {
    return [
      {
        id: 'model-212',
        label: 'モデル画像 64×32 BMP（4bit グレースケール）',
        width: 64,
        height: 32,
        format: 'bmp4',
        fileName: (name) => `${name}.bmp`,
        sdPath: (name) => `IMAGES/${name}.bmp`,
      },
    ];
  }
  // bw128x64: SD に保存先なし
  return [
    {
      id: 'fw-splash',
      label: '起動ロゴ 128×64 BMP（1bit）— ファームウェアパッチ用',
      width: 128,
      height: 64,
      format: 'bmp1',
      fileName: () => 'splash-128x64.bmp',
      sdPath: null,
      note: '128×64 モノクロ機の起動ロゴはファームウェア内蔵のみで、SD カードに保存先はありません。この BMP は Companion 等でファームウェアイメージに適用するためのものです',
    },
  ];
}
