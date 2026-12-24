import { describe, expect, test } from 'vitest';
import { parseDocument } from 'yaml';
import { verifyRadioYaml, writeRadioYaml } from '../yaml/radioYaml';
import {
  RADIO_FIELD_DEFS,
  applyFieldEdits,
  buildSavedRadioConfig,
  clampFieldValue,
  computeFieldChanges,
  fieldDef,
  formatFieldValue,
  isValidFieldValue,
  loadRadioConfig,
  presentFieldDefs,
  toTree,
} from './radioConfig';

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();
const dec = (b: Uint8Array): string => textDecoder.decode(b);
const enc = (s: string): Uint8Array => textEncoder.encode(s);

// モノクロ機（128x64 構造体）の radio.yml を模した合成フィクスチャ。
// フィールド名・順序は yaml_datastructs_128x64.cpp の struct_RadioData に倣い、
// 配列は実フォーマットどおり数値キーのマップで表す。コメント・未知キー・
// ネストした構造体（trainer）・配列（calib）を含む。
const FIXTURE_BODY = `\
# ユーザーの手書きコメント（保持されること）
semver: 2.12.0
board: pocket
calib:
   0:
      mid: 512
      spanNeg: 171
      spanPos: 853
   1:
      mid: 511
      spanNeg: 168
      spanPos: 856
currModel: 0
contrast: 25
vBatWarn: 105
backlightMode: backlight_mode_all
stickMode: 1
timezone: 9
inactivityTimer: 10
lightAutoOff: 2
speakerVolume: 14
backlightBright: 80
imperial: 0
beepMode: mode_all
beepVolume: 3
wavVolume: 2
trainer:
   calib:
      0: 0
      1: 0
unknownFutureKey: keep-me
`;

/** フィクスチャ本体にチェックサム行を付けた完成ファイル。 */
function signedFixture(): Uint8Array {
  return writeRadioYaml(parseDocument(FIXTURE_BODY)).bytes;
}

describe('loadRadioConfig', () => {
  test('正常なファイル: status は ok で、フィールド値が読み取れる', () => {
    const loaded = loadRadioConfig(signedFixture());
    expect(loaded.status).toBe('ok');
    expect(loaded.doc).not.toBeNull();
    expect(loaded.originalValues.stickMode).toBe(1);
    expect(loaded.originalValues.speakerVolume).toBe(14);
    expect(loaded.originalValues.backlightMode).toBe('backlight_mode_all');
    expect(loaded.originalValues.beepMode).toBe('mode_all');
  });

  test('presentFieldDefs: ファイルに実在するキーのみが返る（blOffBright は無い）', () => {
    const loaded = loadRadioConfig(signedFixture());
    const keys = presentFieldDefs(loaded.doc!).map((d) => d.key);
    expect(keys).toContain('stickMode');
    expect(keys).toContain('contrast'); // 128x64 構造体には存在する
    expect(keys).not.toContain('blOffBright'); // カラー機側のキーなので存在しない
    // 定義にある全キーがフィクスチャに在るわけではないことも確認
    expect(keys.length).toBeLessThan(RADIO_FIELD_DEFS.length);
  });

  test('改ざんされたファイル: status は failed になる', () => {
    const bytes = new Uint8Array(signedFixture());
    const text = dec(bytes);
    const idx = text.indexOf('speakerVolume: 14');
    expect(idx).toBeGreaterThan(0);
    bytes[idx + 'speakerVolume: '.length] = '9'.charCodeAt(0); // 本体を書き換え → CRC 不一致
    const loaded = loadRadioConfig(bytes);
    expect(loaded.status).toBe('failed');
    expect(loaded.verification.fileChecksum).not.toBe(loaded.verification.calculatedChecksum);
    // 診断はでき、本体も読める（保存で修復できる状態）
    expect(loaded.doc).not.toBeNull();
  });

  test('チェックサム行の無いファイル: レガシー受理（ok-legacy）', () => {
    const loaded = loadRadioConfig(enc(FIXTURE_BODY));
    expect(loaded.status).toBe('ok-legacy');
    expect(loaded.doc).not.toBeNull();
  });

  test('ヘッダ異常（31 バイト以内に改行なし）: status は error で doc は null', () => {
    const loaded = loadRadioConfig(enc(`checksum: ${'1'.repeat(30)}\nstickMode: 1\n`));
    expect(loaded.status).toBe('error');
    expect(loaded.doc).toBeNull();
  });
});

describe('編集と保存', () => {
  test('stickMode と音量を編集 → 保存 → 再検証 ok・値反映・コメント/未知キー保持・差分は編集した 2 件のみ', () => {
    const loaded = loadRadioConfig(signedFixture());
    const doc = loaded.doc!;

    const { applied, rejected } = applyFieldEdits(doc, { stickMode: 3, speakerVolume: 20 });
    expect(applied.sort()).toEqual(['speakerVolume', 'stickMode']);
    expect(rejected).toEqual([]);

    // 差分は編集した 2 キーちょうど
    const changes = computeFieldChanges(loaded.originalValues, doc);
    expect(changes.map((c) => c.key).sort()).toEqual(['speakerVolume', 'stickMode']);
    const stick = changes.find((c) => c.key === 'stickMode')!;
    expect(stick.oldText).toBe('Mode 2');
    expect(stick.newText).toBe('Mode 4');
    const vol = changes.find((c) => c.key === 'speakerVolume')!;
    expect(vol.oldText).toBe('14');
    expect(vol.newText).toBe('20');

    // 保存 → ファームウェア読み込み規則で再検証される
    const saved = buildSavedRadioConfig(doc);
    expect(verifyRadioYaml(saved.bytes).status).toBe('ok');
    expect(saved.verification.status).toBe('ok');

    // 再読み込みで編集値が入っている
    const reloaded = loadRadioConfig(saved.bytes);
    expect(reloaded.status).toBe('ok');
    expect(reloaded.originalValues.stickMode).toBe(3);
    expect(reloaded.originalValues.speakerVolume).toBe(20);

    // コメント・未知キー・キャリブレーション・ネスト構造が保持される
    const text = dec(saved.bytes);
    expect(text).toContain('# ユーザーの手書きコメント（保持されること）');
    expect(text).toContain('unknownFutureKey: keep-me');
    expect(text).toContain('spanNeg: 171');
    expect(text).toContain('trainer:');
    expect(text).toContain('contrast: 25');
  });

  test('チェックサム不一致のファイルも、保存すれば正しいチェックサムに修復される', () => {
    const bytes = new Uint8Array(signedFixture());
    const text = dec(bytes);
    const idx = text.indexOf('speakerVolume: 14');
    bytes[idx + 'speakerVolume: '.length] = '9'.charCodeAt(0);
    const loaded = loadRadioConfig(bytes);
    expect(loaded.status).toBe('failed');
    const saved = buildSavedRadioConfig(loaded.doc!);
    expect(verifyRadioYaml(saved.bytes).status).toBe('ok');
  });

  test('存在しないキーや定義外の値は適用されない', () => {
    const loaded = loadRadioConfig(signedFixture());
    const doc = loaded.doc!;
    const { applied, rejected } = applyFieldEdits(doc, {
      blOffBright: 50, // フィクスチャに存在しないキー → 作らない
      stickMode: 9, // enum 範囲外
      speakerVolume: 99, // range 範囲外
      contrast: 30, // これは有効
    });
    expect(applied).toEqual(['contrast']);
    expect(rejected.sort()).toEqual(['blOffBright', 'speakerVolume', 'stickMode']);
    expect(doc.has('blOffBright')).toBe(false);
    expect(doc.get('stickMode')).toBe(1);
    expect(doc.get('speakerVolume')).toBe(14);
    expect(doc.get('contrast')).toBe(30);
  });

  test('未編集なら差分は空', () => {
    const loaded = loadRadioConfig(signedFixture());
    expect(computeFieldChanges(loaded.originalValues, loaded.doc!)).toEqual([]);
  });
});

describe('フィールド定義の検証ヘルパー', () => {
  test('clampFieldValue: range を範囲内へ丸める', () => {
    const vol = fieldDef('beepVolume')!;
    expect(clampFieldValue(vol, 99)).toBe(4);
    expect(clampFieldValue(vol, -3)).toBe(0);
    expect(clampFieldValue(vol, 2)).toBe(2);
    expect(clampFieldValue(vol, 'x')).toBeNull();
  });

  test('isValidFieldValue: enum 文字列は選択肢内のみ有効', () => {
    const beepMode = fieldDef('beepMode')!;
    expect(isValidFieldValue(beepMode, 'mode_all')).toBe(true);
    expect(isValidFieldValue(beepMode, 'mode_loud')).toBe(false);
    expect(isValidFieldValue(beepMode, 1)).toBe(false);
  });

  test('formatFieldValue: lightAutoOff は秒換算を併記する', () => {
    const def = fieldDef('lightAutoOff')!;
    expect(formatFieldValue(def, 2)).toContain('約 10 秒');
    expect(formatFieldValue(def, 0)).toContain('自動オフなし');
  });

  test('全フィールド定義にキーの重複が無い', () => {
    const keys = RADIO_FIELD_DEFS.map((d) => d.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('toTree（読み取り専用ツリー）', () => {
  test('全キー（未知キー・calib・trainer を含む）がツリーに現れる', () => {
    const loaded = loadRadioConfig(signedFixture());
    const tree = toTree(loaded.doc!);
    const topNames = tree.children.map((c) => c.name);
    expect(topNames).toContain('unknownFutureKey');
    expect(topNames).toContain('calib');
    expect(topNames).toContain('trainer');
    expect(topNames).toContain('stickMode');
    const calib = tree.children.find((c) => c.name === 'calib')!;
    expect(calib.children.map((c) => c.name)).toEqual(['0', '1']);
    const stick = tree.children.find((c) => c.name === 'stickMode')!;
    expect(stick.scalarText).toBe('1');
  });
});
