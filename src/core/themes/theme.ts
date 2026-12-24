// EdgeTX カラーテーマ（/THEMES/<name>/theme.yml）の読み書きコア。
//
// 実仕様（EdgeTX/themes リポジトリ structure.md + 実ファイルで確認）:
//  - theme.yml は summary{name, author, info} と colors{...} からなる。
//  - 色変数は 13 個: PRIMARY1/2/3, SECONDARY1/2/3, FOCUS, EDIT, ACTIVE,
//    WARNING, DISABLED, QM_BG, QM_FG。QM_BG / QM_FG は EdgeTX 2.12 で追加
//    されたため、古いテーマには存在しない（スキーマはバージョン依存）。
//  - 色値は 24bit RGB の 16 進数。実ファイルでは `0xRRGGBB`（eemeli yaml が
//    数値として解釈）と `0XRRGGBB`（大文字 0X は文字列として読まれる）の
//    両表記が混在する。編集時は両方を受け付け、書き出しは 0x 形式に揃える。
//  - 未知のキー（色変数以外の colors 配下のキー、未知のトップレベルキー）は
//    Document API で保持し、書き出しでも落とさない。
//  - 行末コメント（例: Catppuccin の `0xCDD6F4 # text`）も Document が保持する。

import { Document, Scalar, parseDocument } from 'yaml';

// ---------- 色変数スキーマ ----------

export interface ThemeColorDef {
  key: string;
  /** 編集画面での表示名（日本語） */
  label: string;
  /** 用途の説明 */
  description: string;
  /** エディタモデルのデフォルト値（24bit RGB）。EdgeTX 既定テーマの値が基準。 */
  defaultValue: number;
  /** EdgeTX 2.12 以降でのみ有効な変数か */
  since212?: boolean;
}

export const THEME_COLOR_DEFS: ThemeColorDef[] = [
  { key: 'PRIMARY1', label: '主要テキスト', description: '基本の文字色', defaultValue: 0x000000 },
  { key: 'PRIMARY2', label: '主要背景', description: '入力欄などの背景色', defaultValue: 0xffffff },
  { key: 'PRIMARY3', label: 'タイトルバー', description: '画面上部のバー背景色', defaultValue: 0x0c3f66 },
  { key: 'SECONDARY1', label: 'ボタン等', description: 'ボタンや枠の色', defaultValue: 0x125e99 },
  { key: 'SECONDARY2', label: 'アクセント', description: 'グラフや補助要素の色', defaultValue: 0xb6e0f2 },
  { key: 'SECONDARY3', label: '画面背景', description: '画面全体の背景色', defaultValue: 0xe4eef2 },
  { key: 'FOCUS', label: 'フォーカス', description: '選択中項目のハイライト色', defaultValue: 0x14a1e5 },
  { key: 'EDIT', label: '編集中', description: '値編集中の表示色', defaultValue: 0x009909 },
  { key: 'ACTIVE', label: 'アクティブ', description: '有効状態・スイッチ ON 等の色', defaultValue: 0xffde00 },
  { key: 'WARNING', label: '警告', description: '警告テキストの色', defaultValue: 0xe00000 },
  { key: 'DISABLED', label: '無効', description: '無効化された項目の色', defaultValue: 0x8c8c8c },
  // QM_BG / QM_FG のデフォルトは EdgeTX 既定テーマに存在しないため、
  // クイックメニューの背景=タイトルバー色 / 前景=主要背景色という編集上の
  // 初期値として置く（ファームウェアの既定値という主張ではない）。
  { key: 'QM_BG', label: 'クイックメニュー背景', description: 'EdgeTX 2.12+ のクイックメニュー背景色', defaultValue: 0x0c3f66, since212: true },
  { key: 'QM_FG', label: 'クイックメニュー前景', description: 'EdgeTX 2.12+ のクイックメニュー文字色', defaultValue: 0xffffff, since212: true },
];

export const THEME_COLOR_KEYS: string[] = THEME_COLOR_DEFS.map((d) => d.key);

export const THEME_DEFAULTS: Record<string, number> = Object.fromEntries(
  THEME_COLOR_DEFS.map((d) => [d.key, d.defaultValue] as [string, number]),
);

// ---------- 色値のパース / 整形 ----------

/**
 * YAML から読んだ色値（数値または文字列）を 24bit RGB の数値に変換する。
 * 受け付ける表記: 数値（0..0xFFFFFF の整数）、"0xRRGGBB" / "0XRRGGBB"、
 * "RRGGBB" / "#RRGGBB"。解釈できなければ null。
 */
export function parseColorValue(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isInteger(raw) && raw >= 0 && raw <= 0xffffff ? raw : null;
  }
  if (typeof raw === 'string') {
    const s = raw.trim();
    const prefixed = /^0[xX]([0-9a-fA-F]{1,6})$/.exec(s);
    if (prefixed) return parseInt(prefixed[1], 16);
    const bare = /^#?([0-9a-fA-F]{6})$/.exec(s);
    if (bare) return parseInt(bare[1], 16);
    return null;
  }
  return null;
}

/** theme.yml 書き出し用の正規表記（0x + 6 桁大文字）。 */
export function formatColor(value: number): string {
  return `0x${(value & 0xffffff).toString(16).toUpperCase().padStart(6, '0')}`;
}

/** CSS 用表記（#RRGGBB）。 */
export function colorToCss(value: number): string {
  return `#${(value & 0xffffff).toString(16).padStart(6, '0')}`;
}

/** CSS の #RRGGBB（<input type="color"> の値）を数値に変換する。不正なら null。 */
export function cssToColor(css: string): number | null {
  return parseColorValue(css);
}

// ---------- theme.yml の読み書き ----------

export interface ThemeSummary {
  name: string;
  author: string;
  info: string;
}

export interface ParsedTheme {
  /** 元文書（編集・書き出しに使う。未知キーとコメントを保持する） */
  doc: Document;
  summary: ThemeSummary;
  /** colors 配下で解釈できた色変数（キー → 24bit RGB）。未知キーは含まない。 */
  colors: Partial<Record<string, number>>;
  /** colors 配下にある未知キー（保持対象。編集対象にはしない） */
  unknownColorKeys: string[];
  /** 解釈できなかった既知キーの生値（警告表示用） */
  invalidColors: Record<string, unknown>;
}

function readSummary(doc: Document): ThemeSummary {
  const get = (key: string): string => {
    const v = doc.getIn(['summary', key]);
    return typeof v === 'string' ? v : v == null ? '' : String(v);
  };
  return { name: get('name'), author: get('author'), info: get('info') };
}

/** theme.yml テキストをパースする。不正な YAML や colors が無い場合は例外を投げる。 */
export function parseThemeYml(text: string): ParsedTheme {
  const doc = parseDocument(text);
  if (doc.errors.length > 0) {
    throw new Error(`theme.yml の解析に失敗しました: ${doc.errors[0].message}`);
  }
  const colorsNode = doc.getIn(['colors'], true);
  if (!colorsNode || typeof colorsNode !== 'object' || !('items' in colorsNode)) {
    throw new Error('theme.yml に colors セクションがありません');
  }
  const colors: Partial<Record<string, number>> = {};
  const invalidColors: Record<string, unknown> = {};
  const unknownColorKeys: string[] = [];
  const items = (colorsNode as { items: { key: unknown; value: unknown }[] }).items;
  for (const pair of items) {
    const key =
      pair.key instanceof Scalar ? String(pair.key.value) : String(pair.key);
    const raw = pair.value instanceof Scalar ? pair.value.value : pair.value;
    if (!THEME_COLOR_KEYS.includes(key)) {
      unknownColorKeys.push(key);
      continue;
    }
    const parsed = parseColorValue(raw);
    if (parsed === null) invalidColors[key] = raw;
    else colors[key] = parsed;
  }
  return { doc, summary: readSummary(doc), colors, unknownColorKeys, invalidColors };
}

/**
 * 編集モデル: 13 変数すべてに値を持たせる。欠けている変数はデフォルト値で
 * 補う（補ったものは「モデル上だけ」で、保存時に初めてファイルへ書き込まれる）。
 */
export function toEditorColors(parsed: ParsedTheme): Record<string, number> {
  const model: Record<string, number> = {};
  for (const key of THEME_COLOR_KEYS) {
    model[key] = parsed.colors[key] ?? THEME_DEFAULTS[key];
  }
  return model;
}

/** Document に色を 1 つ書き込む（HEX スカラーとして出力させる）。
 *  既存スカラーに付いた行末コメント等は新しいスカラーへ引き継ぐ。 */
export function setThemeColor(doc: Document, key: string, value: number): void {
  const existing = doc.getIn(['colors', key], true);
  const scalar = new Scalar(value & 0xffffff);
  scalar.format = 'HEX';
  if (existing instanceof Scalar) {
    scalar.comment = existing.comment;
    scalar.commentBefore = existing.commentBefore;
  }
  doc.setIn(['colors', key], scalar);
}

/** Document に summary を書き込む。 */
export function setThemeSummary(doc: Document, summary: ThemeSummary): void {
  doc.setIn(['summary', 'name'], summary.name);
  doc.setIn(['summary', 'author'], summary.author);
  doc.setIn(['summary', 'info'], summary.info);
}

/**
 * 編集内容を Document に反映してシリアライズする。
 * keysToWrite を指定した場合、そのキーだけを書き込む。これにより
 * 「ファイルに元々無い変数（例: 2.12 未満のテーマの QM_BG/QM_FG）は
 * 編集モデルで補うだけで、ユーザーが実際に編集しない限りファイルへは
 * 追加しない」という扱いを守る。省略時は colors の全キーを書き込む。
 */
export function serializeTheme(
  doc: Document,
  summary: ThemeSummary,
  colors: Record<string, number>,
  keysToWrite?: Iterable<string>,
): string {
  setThemeSummary(doc, summary);
  const keys = keysToWrite ? [...keysToWrite] : Object.keys(colors);
  for (const key of keys) {
    if (key in colors) setThemeColor(doc, key, colors[key]);
  }
  return doc.toString({ indent: 2 });
}

/**
 * 新規テーマ用の Document を作る。JS オブジェクトから直接構築すると
 * スカラーの HEX 形式が保持されないため、テンプレート文字列を経由する。
 */
export function createThemeDocument(
  summary: ThemeSummary,
  colors: Record<string, number> = THEME_DEFAULTS,
): Document {
  const q = (s: string) => JSON.stringify(s);
  const lines = [
    '---',
    'summary:',
    `  name: ${q(summary.name)}`,
    `  author: ${q(summary.author)}`,
    `  info: ${q(summary.info)}`,
    'colors:',
    ...THEME_COLOR_KEYS.map((key) => `  ${key}: ${formatColor(colors[key] ?? THEME_DEFAULTS[key])}`),
    '',
  ];
  return parseDocument(lines.join('\n'));
}

/** 新規テーマをテキストとして生成する（Document を作ってそのまま書き出す場合）。 */
export function createThemeYml(
  summary: ThemeSummary,
  colors: Record<string, number> = THEME_DEFAULTS,
): string {
  return createThemeDocument(summary, colors).toString({ indent: 2 });
}

/**
 * /THEMES/<name>/theme.yml のパス一覧からテーマフォルダ名を抽出する。
 * 戻り値はフォルダ名の配列（ソート済み）。
 */
export function themeFolderNames(paths: string[]): string[] {
  const names = new Set<string>();
  for (const path of paths) {
    const m = /^THEMES\/([^/]+)\/theme\.yml$/.exec(path);
    if (m) names.add(m[1]);
  }
  return [...names].sort();
}

/** フォルダ名として使えるか（パス区切り・危険な文字を禁止）。 */
export function isValidThemeFolderName(name: string): boolean {
  return (
    name.length > 0 &&
    name.length <= 64 &&
    !/[\\/:*?"<>|]/.test(name) &&
    name !== '.' &&
    name !== '..' &&
    !name.startsWith('.')
  );
}
