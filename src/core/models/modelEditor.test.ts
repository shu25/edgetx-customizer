import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseDocument } from 'yaml';
import { createInventory, type RawFile } from '../file-system/inventory';
import { MODEL_TEMPLATE_TEXT } from './modelTemplate';
import {
  applyModelEdits,
  buildDuplicateBytes,
  buildNewModelBytes,
  buildSavedModel,
  computeIndexMismatches,
  computeModelChanges,
  currentModelRef,
  defaultDuplicateName,
  formatLabelsCsv,
  formatTimerStart,
  isModelDataPath,
  limitsForDisplayClass,
  listImageFiles,
  listModels,
  listTimers,
  loadModel,
  modelNameProblem,
  modelSlotNumber,
  nextModelFilename,
  parseLabelsCsv,
  parseLabelsIndex,
  parseTimerStart,
  snapshotModelValues,
  updateLabelsIndexForModel,
  validateLabel,
} from './modelEditor';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const dec = (b: Uint8Array): string => new TextDecoder().decode(b);

// 実テンプレート（公式 SD: c480x272/TEMPLATES/1.Wizard/1.Plane.yml のコピー）。
// header に name / bitmap / labels を持ち、timers は持たない。
const TEMPLATE_BYTES = new Uint8Array(
  readFileSync(new URL('../yaml/fixtures/1.Plane.yml', import.meta.url)),
);

// 実テンプレートに、実 SD テンプレート F3K.yml の実表記で timers 節と
// コメント・未知キーを足した派生フィクスチャ（編集テスト用）。
const MODEL_WITH_TIMERS = MODEL_TEMPLATE_TEXT.replace(
  'telemetryProtocol: 0',
  `timers:
   0:
      swtch: SA
      mode: ON
      name: Flight
      minuteBeep: 0
      countdownBeep: 0
      start: 300
      persistent: 0
      countdownStart: -1
      value: 0
   1:
      swtch: none
      mode: OFF
      name: ""
      minuteBeep: 0
      countdownBeep: 0
      start: 0
      persistent: 0
      countdownStart: 0
      value: 0
telemetryProtocol: 0`,
).replace(
  'semver: 2.12.0',
  '# 手書きコメント（保持されること）\nsemver: 2.12.0',
) + 'unknownFutureKey: keep-me\n';

// labels / bitmap を持つ合成モデル（形式は実ファイルに倣う）。
const LABELED_MODEL = `\
semver: 2.12.0
header:
   name: "Quad X"
   bitmap: "quad.png"
   labels: "Race,5inch"
timers:
   0:
      swtch: none
      mode: THR_REL
      name: Flight
      minuteBeep: 1
      countdownBeep: 2
      start: 600
      persistent: 1
      countdownStart: -1
      value: 0
`;

// ModelsList::save() の書き出し形式に倣った labels.yml フィクスチャ。
const LABELS_YML = `\
Labels:
  "Race":
  "5inch":
    selected: true
Sort: 1
Models:
  model00.yml:
    hash: "0123456789abcdef"
    name: "Quad X"
    labels: "Race,5inch"
    bitmap: "quad.png"
    lastopen: 1700000000
  model99.yml:
    hash: "deadbeefcafe"
    name: "Ghost"
    labels: ""
    bitmap: ""
    lastopen: 0
`;

const COLOR = limitsForDisplayClass('c480x272');
const MONO = limitsForDisplayClass('bw128x64');

describe('実テンプレートの読み込み', () => {
  test('ヘッダが読める: name / bitmap / labels キーの実在', () => {
    const loaded = loadModel(TEMPLATE_BYTES);
    expect(loaded.doc).not.toBeNull();
    expect(loaded.header).not.toBeNull();
    expect(loaded.header!.name).toBe('New Plane');
    expect(loaded.header!.hasBitmapKey).toBe(true);
    expect(loaded.header!.bitmap).toBe('');
    expect(loaded.header!.hasLabelsKey).toBe(true);
    expect(loaded.header!.labels).toEqual([]);
    // テンプレートには timers が無い
    expect(listTimers(loaded.doc!)).toEqual([]);
  });

  test('壊れた YAML は doc null + error', () => {
    const loaded = loadModel(enc('header: [unclosed\n'));
    expect(loaded.doc).toBeNull();
    expect(loaded.error).toBeTruthy();
    expect(loaded.header).toBeNull();
  });
});

describe('タイマーの読み取り', () => {
  test('実表記の timers から mode / start / persistent が読める', () => {
    const loaded = loadModel(enc(MODEL_WITH_TIMERS));
    const timers = listTimers(loaded.doc!);
    expect(timers.map((t) => t.index)).toEqual([0, 1]);
    expect(timers[0]).toMatchObject({ mode: 'ON', start: 300, persistent: 0, swtch: 'SA', name: 'Flight' });
    expect(timers[1]).toMatchObject({ mode: 'OFF', start: 0 });
  });

  test('formatTimerStart / parseTimerStart の往復', () => {
    expect(formatTimerStart(0)).toBe('0:00');
    expect(formatTimerStart(300)).toBe('5:00');
    expect(formatTimerStart(3725)).toBe('1:02:05');
    expect(parseTimerStart('5:00')).toBe(300);
    expect(parseTimerStart('1:02:05')).toBe(3725);
    expect(parseTimerStart('90')).toBe(90);
    expect(parseTimerStart('1:60')).toBeNull();
    expect(parseTimerStart('abc')).toBeNull();
    expect(parseTimerStart('')).toBeNull();
  });
});

describe('編集と保存（実テンプレート派生フィクスチャ）', () => {
  test('名前とタイマー開始値を編集 → 保存 → 再パースで編集箇所以外は深さ一致、コメント保持', () => {
    const loaded = loadModel(enc(MODEL_WITH_TIMERS));
    const doc = loaded.doc!;
    const before = structuredClone(doc.toJS()) as Record<string, unknown>;

    const { applied, rejected } = applyModelEdits(
      doc,
      { name: 'My Quad', timers: { 0: { start: 600 } } },
      COLOR,
    );
    expect(applied.sort()).toEqual(['header.name', 'timers.0.start']);
    expect(rejected).toEqual([]);

    // 差分は編集した 2 件ちょうど
    const changes = computeModelChanges(snapshotModelValues(loadModel(enc(MODEL_WITH_TIMERS)).doc!), doc);
    expect(changes.map((c) => c.path).sort()).toEqual(['header.name', 'timers.0.start']);
    const startChange = changes.find((c) => c.path === 'timers.0.start')!;
    expect(startChange.oldText).toContain('5:00');
    expect(startChange.newText).toContain('10:00');

    const saved = buildSavedModel(doc);
    expect(dec(saved.bytes)).toContain('# 手書きコメント（保持されること）');

    const after = parseDocument(dec(saved.bytes)).toJS() as Record<string, unknown>;
    // 編集箇所を取り除けば残りは完全一致
    const strip = (o: Record<string, unknown>) => {
      const copy = structuredClone(o);
      (copy.header as Record<string, unknown>).name = '';
      (((copy.timers as Record<string, unknown>)['0'] as Record<string, unknown>).start) = 0;
      return copy;
    };
    expect(strip(after)).toEqual(strip(before));
    expect((after.header as Record<string, unknown>).name).toBe('My Quad');
    expect(((after.timers as Record<string, unknown>)['0'] as Record<string, unknown>).start).toBe(600);
    expect(after.unknownFutureKey).toBe('keep-me');
  });

  test('モードと永続化も編集できる（実在フィールドのみ）', () => {
    const loaded = loadModel(enc(LABELED_MODEL));
    const doc = loaded.doc!;
    const snap = snapshotModelValues(doc);
    const { applied, rejected } = applyModelEdits(
      doc,
      { timers: { 0: { mode: 'THR_START', persistent: 2 } } },
      COLOR,
    );
    expect(applied.sort()).toEqual(['timers.0.mode', 'timers.0.persistent']);
    expect(rejected).toEqual([]);
    const changes = computeModelChanges(snap, doc);
    expect(changes.map((c) => c.path).sort()).toEqual(['timers.0.mode', 'timers.0.persistent']);
    const saved = buildSavedModel(doc);
    const re = loadModel(saved.bytes);
    expect(listTimers(re.doc!)[0]).toMatchObject({ mode: 'THR_START', persistent: 2, start: 600 });
  });

  test('存在しないタイマー・不正な値は適用されない', () => {
    const loaded = loadModel(enc(LABELED_MODEL));
    const doc = loaded.doc!;
    const { applied, rejected } = applyModelEdits(
      doc,
      {
        timers: {
          5: { start: 10 }, // 存在しないタイマー
          0: { mode: 'BOGUS', start: -1, persistent: 3 },
        },
      },
      COLOR,
    );
    expect(applied).toEqual([]);
    expect(rejected.sort()).toEqual([
      'timers.0.mode',
      'timers.0.persistent',
      'timers.0.start',
      'timers.5',
    ]);
    const t = listTimers(doc)[0];
    expect(t).toMatchObject({ mode: 'THR_REL', start: 600, persistent: 1 });
  });

  test('start の上限（359999 秒）を超える値は適用されない', () => {
    const loaded = loadModel(enc(LABELED_MODEL));
    const { applied, rejected } = applyModelEdits(
      loaded.doc!,
      { timers: { 0: { start: 360000 } } },
      COLOR,
    );
    expect(applied).toEqual([]);
    expect(rejected).toEqual(['timers.0.start']);
  });

  test('timers の無いテンプレートではタイマー編集は拒否される（キーを作らない）', () => {
    const loaded = loadModel(TEMPLATE_BYTES);
    const { applied, rejected } = applyModelEdits(
      loaded.doc!,
      { timers: { 0: { start: 60 } } },
      COLOR,
    );
    expect(applied).toEqual([]);
    expect(rejected).toEqual(['timers.0']);
    expect(loaded.doc!.has('timers')).toBe(false);
  });
});

describe('ヘッダ編集の検証', () => {
  test('モデル名: 機種クラスのバイト上限を超えると拒否（カラー15 / モノクロ10）', () => {
    const loaded = loadModel(enc(LABELED_MODEL));
    const longName = 'ABCDEFGHIJKLMNOP'; // 16 バイト
    expect(applyModelEdits(loaded.doc!, { name: longName }, COLOR).rejected).toEqual(['header.name']);
    const monoLoaded = loadModel(enc(LABELED_MODEL));
    expect(applyModelEdits(monoLoaded.doc!, { name: 'ABCDEFGHIJK' }, MONO).rejected).toEqual(['header.name']); // 11 バイト
    expect(applyModelEdits(monoLoaded.doc!, { name: 'ABCDEFGHIJ' }, MONO).applied).toEqual(['header.name']); // 10 バイト
  });

  test('bitmap: キーが無いモデル・モノクロでは適用されない', () => {
    // bitmap キーの無いヘッダ（128x64 形式）
    const monoModel = 'semver: 2.12.0\nheader:\n   name: "Mono"\n';
    const loaded = loadModel(enc(monoModel));
    expect(loaded.header!.hasBitmapKey).toBe(false);
    expect(applyModelEdits(loaded.doc!, { bitmap: 'x.bmp' }, COLOR).rejected).toEqual(['header.bitmap']);
    // キーがあってもモノクロ（bitmap 非対応クラス）では拒否
    const labeled = loadModel(enc(LABELED_MODEL));
    expect(applyModelEdits(labeled.doc!, { bitmap: 'a.png' }, MONO).rejected).toEqual(['header.bitmap']);
    // パス区切りを含む値は拒否
    const labeled2 = loadModel(enc(LABELED_MODEL));
    expect(applyModelEdits(labeled2.doc!, { bitmap: 'sub/a.png' }, COLOR).rejected).toEqual(['header.bitmap']);
  });

  test('labels: CSV の分解・結合、除外文字の検証', () => {
    expect(parseLabelsCsv('Race, 5inch ,')).toEqual(['Race', '5inch']);
    expect(formatLabelsCsv(['Race', '5inch'])).toBe('Race,5inch');
    expect(validateLabel('Race')).toBeNull();
    expect(validateLabel('My-Label')).toContain('-'); // ハイフンは除外文字
    expect(validateLabel('a:b')).toContain(':');
    expect(validateLabel('')).not.toBeNull();
  });

  test('labels 編集: 正常系は CSV で保存され、重複は除かれる', () => {
    const loaded = loadModel(enc(LABELED_MODEL));
    const doc = loaded.doc!;
    const { applied, rejected } = applyModelEdits(doc, { labels: ['Race', 'Race', 'Freestyle'] }, COLOR);
    expect(applied).toEqual(['header.labels']);
    expect(rejected).toEqual([]);
    expect(doc.getIn(['header', 'labels'])).toBe('Race,Freestyle');
    // 除外文字を含むラベルは丸ごと拒否
    const again = loadModel(enc(LABELED_MODEL));
    expect(applyModelEdits(again.doc!, { labels: ['Bad-Label'] }, COLOR).rejected).toEqual(['header.labels']);
  });
});

describe('labels.yml 索引', () => {
  test('パース: ラベル一覧・モデルエントリ・Sort が読める', () => {
    const index = parseLabelsIndex(enc(LABELS_YML))!;
    expect(index).not.toBeNull();
    expect(index.labels).toEqual(['Race', '5inch']);
    expect(index.sort).toBe(1);
    expect(index.entries.get('model00.yml')).toEqual({
      filename: 'model00.yml',
      name: 'Quad X',
      labels: ['Race', '5inch'],
      bitmap: 'quad.png',
    });
    expect(parseLabelsIndex(enc('::not yaml:: ['))).toBeNull();
  });

  test('不整合の検出: 未登録・孤児・キャッシュ相違', () => {
    const index = parseLabelsIndex(enc(LABELS_YML))!;
    const headerOf = (bytes: Uint8Array) => loadModel(bytes).header;
    const mismatches = computeIndexMismatches(index, [
      { filename: 'model00.yml', header: headerOf(enc(LABELED_MODEL)) },
      { filename: 'model01.yml', header: headerOf(TEMPLATE_BYTES) },
    ]);
    const kinds = mismatches.map((m) => `${m.kind}:${m.filename}`).sort();
    expect(kinds).toEqual(['missing-entry:model01.yml', 'orphan-entry:model99.yml']);
  });

  test('キャッシュ相違: モデル側の名前が変わっていれば stale-entry', () => {
    const index = parseLabelsIndex(enc(LABELS_YML))!;
    const renamed = LABELED_MODEL.replace('Quad X', 'Renamed');
    const mismatches = computeIndexMismatches(index, [
      { filename: 'model00.yml', header: loadModel(enc(renamed)).header },
    ]);
    const stale = mismatches.find((m) => m.filename === 'model00.yml');
    expect(stale?.kind).toBe('stale-entry');
    expect(stale?.detail).toContain('名前');
  });

  test('更新: 既存エントリは hash を保ったまま name/labels/bitmap が同期される', () => {
    const header = loadModel(enc(LABELED_MODEL.replace('Quad X', 'New Name'))).header!;
    const updated = updateLabelsIndexForModel(enc(LABELS_YML), 'model00.yml', header);
    const text = dec(updated);
    expect(text).toContain('hash: "0123456789abcdef"'); // 既存 hash は保持
    expect(text).toContain('Sort: 1');
    const index = parseLabelsIndex(updated)!;
    expect(index.entries.get('model00.yml')!.name).toBe('New Name');
    expect(index.entries.get('model00.yml')!.labels).toEqual(['Race', '5inch']);
    expect(index.entries.get('model99.yml')!.name).toBe('Ghost'); // 他エントリ不変
  });

  test('更新: 未登録モデルは hash 空のエントリとして追加される', () => {
    const header = loadModel(TEMPLATE_BYTES).header!;
    const updated = updateLabelsIndexForModel(enc(LABELS_YML), 'model01.yml', header);
    const index = parseLabelsIndex(updated)!;
    const entry = index.entries.get('model01.yml')!;
    expect(entry.name).toBe('New Plane');
    expect(dec(updated)).toContain('model01.yml');
  });
});

describe('新規作成・複製と番号付け', () => {
  test('nextModelFilename: 隙間を埋める（model00 + model02 → model01）', () => {
    expect(nextModelFilename(['model00.yml', 'model02.yml'], 'slots')).toEqual({
      filename: 'model01.yml', number: 1, padded: true,
    });
    expect(nextModelFilename(['model00.yml', 'model02.yml'], 'list')).toEqual({
      filename: 'model01.yml', number: 1, padded: true,
    });
  });

  test('nextModelFilename: 方式ごとの既定（空きなし・ゼロ埋め有無）', () => {
    expect(nextModelFilename([], 'slots')!.filename).toBe('model00.yml');
    expect(nextModelFilename([], 'list')!.filename).toBe('model1.yml'); // ファームウェアの DEFAULT_MODEL_FILENAME
    expect(nextModelFilename(['model1.yml', 'model2.yml'], 'list')!.filename).toBe('model3.yml');
    expect(nextModelFilename(['model1.yml', 'model3.yml'], 'list')!.filename).toBe('model2.yml'); // 隙間埋め
    const allSlots = Array.from({ length: 100 }, (_, i) => `model${String(i).padStart(2, '0')}.yml`);
    expect(nextModelFilename(allSlots, 'slots')).toBeNull();
  });

  test('buildNewModelBytes: テンプレートから名前だけ差し替えて作れる', () => {
    const bytes = buildNewModelBytes('First Quad', COLOR);
    const loaded = loadModel(bytes);
    expect(loaded.header!.name).toBe('First Quad');
    expect(loaded.doc!.get('semver')).toBe('2.12.0');
    expect(() => buildNewModelBytes('', COLOR)).toThrow();
    expect(() => buildNewModelBytes('12345678901', MONO)).toThrow(); // 11 バイト > モノクロ上限 10
  });

  test('buildDuplicateBytes: 内容を保ったまま名前を差し替える', () => {
    const bytes = buildDuplicateBytes(enc(LABELED_MODEL), 'Quad X2', COLOR);
    const loaded = loadModel(bytes);
    expect(loaded.header!.name).toBe('Quad X2');
    expect(loaded.header!.labels).toEqual(['Race', '5inch']);
    expect(listTimers(loaded.doc!)[0]).toMatchObject({ mode: 'THR_REL', start: 600 });
    expect(defaultDuplicateName('Quad X', COLOR)).toBe('Quad X copy');
    expect(modelNameProblem('ok name', COLOR)).toBeNull();
    expect(modelNameProblem('   ', COLOR)).not.toBeNull();
  });
});

describe('モデル一覧と現在のモデル', () => {
  test('isModelDataPath / modelSlotNumber', () => {
    expect(isModelDataPath('MODELS/model00.yml')).toBe(true);
    expect(isModelDataPath('MODELS/labels.yml')).toBe(false);
    expect(isModelDataPath('MODELS/models.yml')).toBe(false);
    expect(isModelDataPath('MODELS/sub/model00.yml')).toBe(false);
    expect(isModelDataPath('RADIO/radio.yml')).toBe(false);
    expect(modelSlotNumber('model07.yml')).toBe(7);
    expect(modelSlotNumber('notes.yml')).toBeNull();
  });

  test('listModels: スロット順に並び、索引ファイルは除外される', async () => {
    const raw: RawFile[] = [
      { path: 'MODELS/model02.yml', bytes: TEMPLATE_BYTES },
      { path: 'MODELS/labels.yml', bytes: enc(LABELS_YML) },
      { path: 'MODELS/model00.yml', bytes: enc(LABELED_MODEL) },
      { path: 'MODELS/notes.yml', bytes: enc('header:\n   name: "Memo"\n') },
      { path: 'IMAGES/quad.png', bytes: enc('PNG') },
      { path: 'RADIO/radio.yml', bytes: enc('semver: 2.12.0\n') },
    ];
    const inv = await createInventory(raw);
    const models = listModels(inv);
    expect(models.map((m) => m.filename)).toEqual(['model00.yml', 'model02.yml', 'notes.yml']);
    expect(models[0].header!.name).toBe('Quad X');
    expect(models[1].header!.name).toBe('New Plane');
    expect(models[2].slot).toBeNull(); // model<数字>.yml でない = 実機の走査対象外
    expect(listImageFiles(inv)).toEqual(['quad.png']);
  });

  test('currentModelRef: currModelFilename / currModel の両形式', async () => {
    const withName = await createInventory([
      { path: 'RADIO/radio.yml', bytes: enc('semver: 2.12.0\ncurrModelFilename: "model02.yml"\n') },
    ]);
    expect(currentModelRef(withName)).toEqual({ filename: 'model02.yml' });
    const withIdx = await createInventory([
      { path: 'RADIO/radio.yml', bytes: enc('semver: 2.12.0\ncurrModel: 3\n') },
    ]);
    expect(currentModelRef(withIdx)).toEqual({ slot: 3 });
    const empty = await createInventory([]);
    expect(currentModelRef(empty)).toBeNull();
  });
});
