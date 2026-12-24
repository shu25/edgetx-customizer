import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  THEME_COLOR_KEYS,
  THEME_DEFAULTS,
  colorToCss,
  createThemeYml,
  formatColor,
  isValidThemeFolderName,
  parseColorValue,
  parseThemeYml,
  serializeTheme,
  themeFolderNames,
  toEditorColors,
} from './theme';

// 実物フィクスチャ: EdgeTX/themes リポジトリの実テーマからコピーしたもの。
//  - catppuccin-mocha: 0x 形式 + 行末コメント + QM_BG/QM_FG あり
//  - dark-theme: 0X 大文字形式（YAML 上は文字列として読まれる）
//  - edgetx-default: 公式 example（色変数 11 個、QM なし）
const catppuccin = readFileSync(
  new URL('./fixtures/catppuccin-mocha-theme.yml', import.meta.url),
  'utf8',
);
const darkTheme = readFileSync(
  new URL('./fixtures/dark-theme.yml', import.meta.url),
  'utf8',
);
const edgetxDefault = readFileSync(
  new URL('./fixtures/edgetx-default-theme.yml', import.meta.url),
  'utf8',
);

describe('parseColorValue', () => {
  test('accepts numbers and 0x / 0X / bare / # hex strings', () => {
    expect(parseColorValue(0xcdd6f4)).toBe(0xcdd6f4);
    expect(parseColorValue('0xCDD6F4')).toBe(0xcdd6f4);
    expect(parseColorValue('0X505450')).toBe(0x505450);
    expect(parseColorValue('FF0000')).toBe(0xff0000);
    expect(parseColorValue('#00ff00')).toBe(0x00ff00);
    expect(parseColorValue(' 0xE00000 ')).toBe(0xe00000);
    expect(parseColorValue(0)).toBe(0);
  });

  test('rejects invalid values', () => {
    expect(parseColorValue('red')).toBeNull();
    expect(parseColorValue('0xGGGGGG')).toBeNull();
    expect(parseColorValue(-1)).toBeNull();
    expect(parseColorValue(0x1000000)).toBeNull();
    expect(parseColorValue(1.5)).toBeNull();
    expect(parseColorValue(null)).toBeNull();
    expect(parseColorValue(undefined)).toBeNull();
  });
});

describe('formatColor / colorToCss', () => {
  test('normalizes to canonical forms', () => {
    expect(formatColor(0xe00000)).toBe('0xE00000');
    expect(formatColor(0x0000ff)).toBe('0x0000FF');
    expect(colorToCss(0x14a1e5)).toBe('#14a1e5');
  });
});

describe('parseThemeYml round trip (real fixtures)', () => {
  test('Catppuccin Mocha: values, summary, QM colors, comments preserved', () => {
    const parsed = parseThemeYml(catppuccin);
    expect(parsed.summary.name).toBe('Catppuccin Mocha');
    expect(parsed.summary.author).toBe('Eleocraft');
    expect(parsed.colors.PRIMARY1).toBe(0xcdd6f4);
    expect(parsed.colors.SECONDARY3).toBe(0x1e1e2e);
    expect(parsed.colors.QM_BG).toBe(0x1e1e2e);
    expect(parsed.colors.QM_FG).toBe(0xcdd6f4);
    expect(parsed.unknownColorKeys).toEqual([]);
    expect(Object.keys(parsed.invalidColors)).toEqual([]);

    // 編集せずに書き出し → 再パースで全値が一致し、行末コメントも残る
    const colors = toEditorColors(parsed);
    const out = serializeTheme(parsed.doc, parsed.summary, colors, Object.keys(parsed.colors));
    expect(out).toContain('# text');
    expect(out).toContain('# base');
    const reparsed = parseThemeYml(out);
    expect(reparsed.colors).toEqual(parsed.colors);
    expect(reparsed.summary).toEqual(parsed.summary);
  });

  test('Catppuccin Mocha: edited color is written, others untouched', () => {
    const parsed = parseThemeYml(catppuccin);
    const colors = toEditorColors(parsed);
    colors.WARNING = 0x123456;
    const out = serializeTheme(parsed.doc, parsed.summary, colors, [
      ...Object.keys(parsed.colors),
    ]);
    const reparsed = parseThemeYml(out);
    expect(reparsed.colors.WARNING).toBe(0x123456);
    expect(reparsed.colors.PRIMARY1).toBe(0xcdd6f4);
  });

  test('Dark Theme: uppercase 0X string values are parsed as colors', () => {
    const parsed = parseThemeYml(darkTheme);
    expect(parsed.summary.name).toBe('Dark Theme');
    expect(parsed.colors.PRIMARY1).toBe(0x505450);
    expect(parsed.colors.SECONDARY2).toBe(0xfeb33b);
    const out = serializeTheme(
      parsed.doc,
      parsed.summary,
      toEditorColors(parsed),
      Object.keys(parsed.colors),
    );
    expect(parseThemeYml(out).colors).toEqual(parsed.colors);
  });
});

describe('editor model defaults merge', () => {
  test('missing QM_BG/QM_FG are filled from defaults in the model only', () => {
    const parsed = parseThemeYml(edgetxDefault);
    expect(parsed.colors.QM_BG).toBeUndefined();
    expect(Object.keys(parsed.colors)).toHaveLength(11);
    const model = toEditorColors(parsed);
    expect(Object.keys(model).sort()).toEqual([...THEME_COLOR_KEYS].sort());
    expect(model.QM_BG).toBe(THEME_DEFAULTS.QM_BG);
    expect(model.QM_FG).toBe(THEME_DEFAULTS.QM_FG);
    expect(model.PRIMARY3).toBe(0x0c3f66);

    // 元のキーだけを書き出す限り、ファイルに QM_* は追加されない
    const out = serializeTheme(parsed.doc, parsed.summary, model, Object.keys(parsed.colors));
    expect(out).not.toContain('QM_BG');
  });
});

describe('unknown and invalid entries', () => {
  const text = `summary:
  name: "X"
  author: "Y"
  info: ""
colors:
  PRIMARY1: 0x000000
  FUTURE_COLOR: 0x123456
  WARNING: not-a-color
extra_top: 42
`;

  test('unknown color keys and top-level keys survive a round trip', () => {
    const parsed = parseThemeYml(text);
    expect(parsed.unknownColorKeys).toEqual(['FUTURE_COLOR']);
    expect(parsed.invalidColors.WARNING).toBe('not-a-color');
    expect(parsed.colors.PRIMARY1).toBe(0);
    const out = serializeTheme(
      parsed.doc,
      parsed.summary,
      toEditorColors(parsed),
      Object.keys(parsed.colors),
    );
    expect(out).toContain('FUTURE_COLOR');
    expect(out).toContain('extra_top');
    // 解釈できなかった値は勝手に書き換えない
    expect(out).toContain('not-a-color');
  });
});

describe('createThemeYml', () => {
  test('new theme contains all 13 colors and round-trips', () => {
    const yml = createThemeYml(
      { name: 'My Theme', author: 'Me', info: 'test' },
      { ...THEME_DEFAULTS, FOCUS: 0xff00ff },
    );
    const parsed = parseThemeYml(yml);
    expect(parsed.summary).toEqual({ name: 'My Theme', author: 'Me', info: 'test' });
    expect(Object.keys(parsed.colors).sort()).toEqual([...THEME_COLOR_KEYS].sort());
    expect(parsed.colors.FOCUS).toBe(0xff00ff);
    expect(parsed.colors.WARNING).toBe(THEME_DEFAULTS.WARNING);
  });
});

describe('themeFolderNames / isValidThemeFolderName', () => {
  test('extracts theme folders from inventory paths', () => {
    expect(
      themeFolderNames([
        'THEMES/Dark/theme.yml',
        'THEMES/Dark/logo.png',
        'THEMES/Cat/theme.yml',
        'SOUNDS/en/x.wav',
        'THEMES/nested/deep/theme.yml',
      ]),
    ).toEqual(['Cat', 'Dark']);
  });

  test('validates folder names', () => {
    expect(isValidThemeFolderName('My Theme')).toBe(true);
    expect(isValidThemeFolderName('a/b')).toBe(false);
    expect(isValidThemeFolderName('..')).toBe(false);
    expect(isValidThemeFolderName('')).toBe(false);
    expect(isValidThemeFolderName('.hidden')).toBe(false);
  });
});
