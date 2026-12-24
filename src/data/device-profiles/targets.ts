// 公式 EdgeTX SD カードリポジトリの sdcard.json（targets 配列）から生成した
// 機種テーブル。生成元: EdgeTX/edgetx-sdcard の sdcard.json（2026-11 時点、47 機種）。
// 各エントリ: [表示名, ファームウェアファイル接頭辞, ディスプレイクラス]

export type DisplayClassId =
  | 'bw128x64'
  | 'bw212x64'
  | 'c320x240'
  | 'c320x480'
  | 'c480x272'
  | 'c480x320'
  | 'c800x480';

export interface DisplayClass {
  id: DisplayClassId;
  width: number;
  height: number;
  /** true = カラー, false = モノクロ */
  color: boolean;
}

export const DISPLAY_CLASSES: Record<DisplayClassId, DisplayClass> = {
  bw128x64: { id: 'bw128x64', width: 128, height: 64, color: false },
  bw212x64: { id: 'bw212x64', width: 212, height: 64, color: false },
  c320x240: { id: 'c320x240', width: 320, height: 240, color: true },
  c320x480: { id: 'c320x480', width: 320, height: 480, color: true },
  c480x272: { id: 'c480x272', width: 480, height: 272, color: true },
  c480x320: { id: 'c480x320', width: 480, height: 320, color: true },
  c800x480: { id: 'c800x480', width: 800, height: 480, color: true },
};

export interface DeviceTarget {
  /** 機種表示名（例: "RadioMaster TX16S / TX16S Mark II"） */
  name: string;
  /** ファームウェアファイル名の接頭辞（例: "tx16s-"） */
  firmwarePrefix: string;
  displayClass: DisplayClassId;
}

export const DEVICE_TARGETS: DeviceTarget[] = [
  { name: 'Fatfish F16', firmwarePrefix: 'f16-', displayClass: 'c480x272' },
  { name: 'Flysky EL18', firmwarePrefix: 'el18-', displayClass: 'c320x480' },
  { name: 'Flysky NB4+', firmwarePrefix: 'nb4p-', displayClass: 'c320x480' },
  { name: 'Flysky NV14', firmwarePrefix: 'nv14-', displayClass: 'c320x480' },
  { name: 'Flysky PA01', firmwarePrefix: 'pa01-', displayClass: 'c320x240' },
  { name: 'Flysky PL18', firmwarePrefix: 'pl18-', displayClass: 'c480x320' },
  { name: 'Flysky PL18EV', firmwarePrefix: 'pl18ev-', displayClass: 'c480x320' },
  { name: 'Flysky PL18U', firmwarePrefix: 'pl18u-', displayClass: 'c480x320' },
  { name: 'Flysky ST16', firmwarePrefix: 'st16-', displayClass: 'c480x320' },
  { name: 'FrSky Horus X10', firmwarePrefix: 'x10-', displayClass: 'c480x272' },
  { name: 'FrSky Horus X10 Express', firmwarePrefix: 'x10express-', displayClass: 'c480x272' },
  { name: 'FrSky Horus X12s', firmwarePrefix: 'x12s-', displayClass: 'c480x272' },
  { name: 'FrSky QX7 Access', firmwarePrefix: 'x7access-', displayClass: 'bw128x64' },
  { name: 'FrSky X9D Plus 2019', firmwarePrefix: 'x9dp2019-', displayClass: 'bw212x64' },
  { name: 'FrSky X9E', firmwarePrefix: 'x9e-', displayClass: 'bw212x64' },
  { name: 'HelloRadioSky V12', firmwarePrefix: 'v12-', displayClass: 'c320x240' },
  { name: 'HelloRadioSky V14', firmwarePrefix: 'v14-', displayClass: 'bw128x64' },
  { name: 'HelloRadioSky V14LCD', firmwarePrefix: 'v14lcd-', displayClass: 'bw128x64' },
  { name: 'HelloRadioSky V15', firmwarePrefix: 'v15-', displayClass: 'c480x272' },
  { name: 'HelloRadioSky V16', firmwarePrefix: 'v16-', displayClass: 'c480x272' },
  { name: 'iFlight Commando 8', firmwarePrefix: 'commando8-', displayClass: 'bw128x64' },
  { name: 'iFlight Commando 14', firmwarePrefix: 'c14-', displayClass: 'c480x272' },
  { name: 'Jumper Bumblebee', firmwarePrefix: 'bumblebee-', displayClass: 'bw128x64' },
  { name: 'Jumper T12 MAX', firmwarePrefix: 't12max-', displayClass: 'bw128x64' },
  { name: 'Jumper T14', firmwarePrefix: 't14-', displayClass: 'bw128x64' },
  { name: 'Jumper T15', firmwarePrefix: 't15-', displayClass: 'c480x320' },
  { name: 'Jumper T15 H7', firmwarePrefix: 't15h7-', displayClass: 'c480x320' },
  { name: 'Jumper T15 Pro', firmwarePrefix: 't15pro-', displayClass: 'c480x320' },
  { name: 'Jumper T16', firmwarePrefix: 't16-', displayClass: 'c480x272' },
  { name: 'Jumper T18', firmwarePrefix: 't18-', displayClass: 'c480x272' },
  { name: 'Jumper T18 H7', firmwarePrefix: 't18h7-', displayClass: 'c480x272' },
  { name: 'Jumper T20', firmwarePrefix: 't20-', displayClass: 'bw128x64' },
  { name: 'Jumper T20 V2', firmwarePrefix: 't20v2-', displayClass: 'bw128x64' },
  { name: 'Jumper T22', firmwarePrefix: 't22-', displayClass: 'c480x320' },
  { name: 'Jumper T-Pro S', firmwarePrefix: 'tpros-', displayClass: 'bw128x64' },
  { name: 'Jumper T-Pro V2', firmwarePrefix: 'tprov2-', displayClass: 'bw128x64' },
  { name: 'RadioMaster Boxer', firmwarePrefix: 'boxer-', displayClass: 'bw128x64' },
  { name: 'RadioMaster GX12', firmwarePrefix: 'gx12-', displayClass: 'bw128x64' },
  { name: 'RadioMaster GX15', firmwarePrefix: 'gx15-', displayClass: 'c480x320' },
  { name: 'RadioMaster MT12', firmwarePrefix: 'mt12-', displayClass: 'bw128x64' },
  { name: 'RadioMaster Pocket', firmwarePrefix: 'pocket-', displayClass: 'bw128x64' },
  { name: 'RadioMaster TX12MK2', firmwarePrefix: 'tx12mk2-', displayClass: 'bw128x64' },
  { name: 'RadioMaster TX15', firmwarePrefix: 'tx15-', displayClass: 'c480x320' },
  { name: 'RadioMaster TX16S / TX16S Mark II', firmwarePrefix: 'tx16s-', displayClass: 'c480x272' },
  { name: 'RadioMaster TX16S MK3', firmwarePrefix: 'tx16smk3-', displayClass: 'c800x480' },
  { name: 'RadioMaster Zorro', firmwarePrefix: 'zorro-', displayClass: 'bw128x64' },
  { name: 'Senduwing H17', firmwarePrefix: 'h17-', displayClass: 'c480x272' },
];

/** ディスプレイクラスに属する機種一覧を返す。 */
export function targetsForClass(id: DisplayClassId): DeviceTarget[] {
  return DEVICE_TARGETS.filter((t) => t.displayClass === id);
}
