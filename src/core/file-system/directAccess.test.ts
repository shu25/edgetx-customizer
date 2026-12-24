import { describe, expect, test } from 'vitest';
import {
  createInventory,
  findFile,
  removeFile,
  sha256Hex,
  upsertFile,
  type RawFile,
} from './inventory';
import {
  applyWrittenFiles,
  importDirectory,
  isDirectAccessSupported,
  planWriteBack,
  readDirectoryTree,
  writeBackFiles,
  type FsDirectoryHandleLike,
  type FsFileHandleLike,
  type FsHandleLike,
  type FsWritableLike,
} from './directAccess';

// ---------- File System Access のインメモリ・フェイク ----------

class FakeWritable implements FsWritableLike {
  private staged: Uint8Array | null = null;
  constructor(private file: FakeFileHandle) {}
  async write(data: Uint8Array): Promise<void> {
    this.staged = new Uint8Array(data);
  }
  async close(): Promise<void> {
    if (this.staged) this.file.content = this.staged;
    this.staged = null;
  }
  async abort(): Promise<void> {
    this.staged = null;
  }
}

class FakeFileHandle implements FsFileHandleLike {
  kind = 'file' as const;
  content: Uint8Array;
  createWritableCalls = 0;
  failOnWrite = false;
  constructor(
    public name: string,
    bytes: Uint8Array,
  ) {
    this.content = new Uint8Array(bytes);
  }
  async getFile(): Promise<{ arrayBuffer(): Promise<ArrayBuffer> }> {
    const snapshot = new Uint8Array(this.content);
    return { arrayBuffer: async () => snapshot.buffer as ArrayBuffer };
  }
  async createWritable(): Promise<FsWritableLike> {
    this.createWritableCalls += 1;
    if (this.failOnWrite) throw new Error('書き込みに失敗しました（フェイク）');
    return new FakeWritable(this);
  }
}

class FakeDirectoryHandle implements FsDirectoryHandleLike {
  kind = 'directory' as const;
  children = new Map<string, FsHandleLike>();
  constructor(public name: string) {}
  async *values(): AsyncIterable<FsHandleLike> {
    for (const handle of this.children.values()) yield handle;
  }
  async getDirectoryHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<FsDirectoryHandleLike> {
    const existing = this.children.get(name);
    if (existing) {
      if (existing.kind !== 'directory') throw new Error(`"${name}" はファイルです`);
      return existing;
    }
    if (!options?.create) throw new Error(`"${name}" が見つかりません`);
    const created = new FakeDirectoryHandle(name);
    this.children.set(name, created);
    return created;
  }
  async getFileHandle(name: string, options?: { create?: boolean }): Promise<FsFileHandleLike> {
    const existing = this.children.get(name);
    if (existing) {
      if (existing.kind !== 'file') throw new Error(`"${name}" はディレクトリです`);
      return existing;
    }
    if (!options?.create) throw new Error(`"${name}" が見つかりません`);
    const created = new FakeFileHandle(name, new Uint8Array(0));
    this.children.set(name, created);
    return created;
  }
  /** テスト用: パスを指定してファイルを配置する。 */
  addFile(path: string, bytes: Uint8Array): FakeFileHandle {
    const segments = path.split('/');
    let dir: FakeDirectoryHandle = this;
    for (const seg of segments.slice(0, -1)) {
      let next = dir.children.get(seg) as FakeDirectoryHandle | undefined;
      if (!next) {
        next = new FakeDirectoryHandle(seg);
        dir.children.set(seg, next);
      }
      dir = next;
    }
    const file = new FakeFileHandle(segments[segments.length - 1], bytes);
    dir.children.set(file.name, file);
    return file;
  }
  /** テスト用: パスのファイルハンドルを引く（無ければ undefined）。 */
  fileAt(path: string): FakeFileHandle | undefined {
    const segments = path.split('/');
    let dir: FakeDirectoryHandle = this;
    for (const seg of segments.slice(0, -1)) {
      const next = dir.children.get(seg);
      if (!next || next.kind !== 'directory') return undefined;
      dir = next as FakeDirectoryHandle;
    }
    const leaf = dir.children.get(segments[segments.length - 1]);
    if (!leaf || leaf.kind !== 'file') return undefined;
    return leaf as FakeFileHandle;
  }
}

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

function sampleFiles(): RawFile[] {
  return [
    { path: 'RADIO/radio.yml', bytes: enc('checksum: 1\r\nversion: 1\n') },
    { path: 'MODELS/model01.yml', bytes: enc('header:\n   name: "M1"\n') },
    { path: 'SOUNDS/en/beep.wav', bytes: new Uint8Array([1, 2, 3, 4]) },
    { path: 'edgetx.sdcard.version', bytes: enc('2.12\n') },
  ];
}

function buildFakeSd(): { root: FakeDirectoryHandle; handles: Map<string, FakeFileHandle> } {
  const root = new FakeDirectoryHandle('SD');
  const handles = new Map<string, FakeFileHandle>();
  for (const f of sampleFiles()) handles.set(f.path, root.addFile(f.path, f.bytes));
  return { root, handles };
}

describe('importDirectory / readDirectoryTree', () => {
  test('フェイク SD のツリーをそのままインベントリ化できる', async () => {
    const { root } = buildFakeSd();
    const raw = await readDirectoryTree(root);
    expect(raw.map((f) => f.path).sort()).toEqual(sampleFiles().map((f) => f.path).sort());
    const inv = await importDirectory(root);
    const expected = await createInventory(sampleFiles());
    expect(inv.files.map((f) => [f.path, f.sha256])).toEqual(
      expected.files.map((f) => [f.path, f.sha256]),
    );
    expect(inv.changedCount).toBe(0);
  });

  test('Node 環境（window なし）では直接アクセス非対応と判定する', () => {
    expect(isDirectAccessSupported()).toBe(false);
  });
});

describe('planWriteBack / writeBackFiles / applyWrittenFiles', () => {
  test('変更・新規だけが書き戻され、未変更ファイルは書き込み用に開かれない', async () => {
    const { root, handles } = buildFakeSd();
    const cardState = await importDirectory(root);

    // 編集: radio.yml を変更、深い新規ファイルを追加、beep.wav はバイト同一で無変更
    let current = await upsertFile(cardState, 'RADIO/radio.yml', enc('checksum: 2\r\nversion: 2\n'));
    current = await upsertFile(current, 'SCRIPTS/TOOLS/new.lua', enc('print("hi")'));
    const beep = findFile(cardState, 'SOUNDS/en/beep.wav')!;
    current = await upsertFile(current, 'SOUNDS/en/beep.wav', new Uint8Array(beep.bytes));

    const plan = planWriteBack(cardState, current);
    expect(plan.map((t) => t.path)).toEqual(['RADIO/radio.yml', 'SCRIPTS/TOOLS/new.lua']);

    const results = await writeBackFiles(root, plan);
    expect(results).toEqual([
      { path: 'RADIO/radio.yml', ok: true, verified: true },
      { path: 'SCRIPTS/TOOLS/new.lua', ok: true, verified: true },
    ]);

    // カード上の実内容がインベントリと一致する
    expect(handles.get('RADIO/radio.yml')!.content).toEqual(enc('checksum: 2\r\nversion: 2\n'));
    const newFile = root.fileAt('SCRIPTS/TOOLS/new.lua');
    expect(newFile).toBeDefined();
    expect(newFile!.content).toEqual(enc('print("hi")'));
    expect(await sha256Hex(newFile!.content)).toBe(findFile(current, 'SCRIPTS/TOOLS/new.lua')!.sha256);

    // 未変更ファイルは書き込み用に一切開かれていない
    expect(handles.get('SOUNDS/en/beep.wav')!.createWritableCalls).toBe(0);
    expect(handles.get('MODELS/model01.yml')!.createWritableCalls).toBe(0);
    expect(handles.get('edgetx.sdcard.version')!.createWritableCalls).toBe(0);
    expect(handles.get('RADIO/radio.yml')!.createWritableCalls).toBe(1);

    // 成功分をカード状態へ反映すると、次の計画は空になる
    const nextCardState = applyWrittenFiles(
      cardState,
      current,
      results.filter((r) => r.ok).map((r) => r.path),
    );
    expect(planWriteBack(nextCardState, current)).toEqual([]);
  });

  test('1 件の書き込み失敗は結果に残り、他は成功し、再計画に失敗分だけ残る', async () => {
    const { root, handles } = buildFakeSd();
    const cardState = await importDirectory(root);
    handles.get('MODELS/model01.yml')!.failOnWrite = true;

    let current = await upsertFile(cardState, 'MODELS/model01.yml', enc('header:\n   name: "M2"\n'));
    current = await upsertFile(current, 'RADIO/radio.yml', enc('checksum: 9\r\nversion: 9\n'));

    const results = await writeBackFiles(root, planWriteBack(cardState, current));
    const model = results.find((r) => r.path === 'MODELS/model01.yml')!;
    expect(model.ok).toBe(false);
    expect(model.verified).toBe(false);
    expect(model.error).toContain('フェイク');
    expect(results.find((r) => r.path === 'RADIO/radio.yml')!.ok).toBe(true);
    // 失敗したファイルのカード内容は元のまま
    expect(handles.get('MODELS/model01.yml')!.content).toEqual(enc('header:\n   name: "M1"\n'));

    const nextCardState = applyWrittenFiles(
      cardState,
      current,
      results.filter((r) => r.ok).map((r) => r.path),
    );
    expect(planWriteBack(nextCardState, current).map((t) => t.path)).toEqual([
      'MODELS/model01.yml',
    ]);
  });

  test('インベントリから外れたファイルは書き戻し計画に含まれない（カードで削除しない）', async () => {
    const { root } = buildFakeSd();
    const cardState = await importDirectory(root);
    const current = removeFile(cardState, 'MODELS/model01.yml');
    expect(planWriteBack(cardState, current)).toEqual([]);
    expect(root.fileAt('MODELS/model01.yml')).toBeDefined();
  });
});
