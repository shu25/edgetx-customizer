// 新規モデル作成用のテンプレート。
// 本体は Phase 0 で検証に使った実テンプレート（公式 SD カード収録の
// c480x272/TEMPLATES/1.Wizard/1.Plane.yml のコピー）を単一の情報源として
// ?raw で取り込む（二重管理によるドリフト防止）。
import templateText from '../yaml/fixtures/1.Plane.yml?raw';

export const MODEL_TEMPLATE_TEXT = templateText;

/** UI 表示用: テンプレートの由来 */
export const MODEL_TEMPLATE_SOURCE =
  '公式 SD テンプレート（edgetx-sdcard: c480x272/TEMPLATES/1.Wizard/1.Plane.yml）';
