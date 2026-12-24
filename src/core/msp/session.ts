// MSP セッション層: トランスポート上で要求/応答を対応付けし、
// FC 情報の読み取りと CLI バックアップ（diff all）を実行する。
// さらに ESC モジュール用に、MSP_SET_PASSTHROUGH で 4way パススルーへ
// 移行し生バイト列をやり取りする raw モードを持つ（src/core/esc/ が使う）。
//
// このスライスは読み取り専用。FC 設定の書き込み系コマンド
// （SET 系・EEPROM_WRITE・モーター系）は一切送らない
// （コマンド定義にも含めていない。SET_PASSTHROUGH は移行合図専用）。

import { MspFrameParser, encodeRequest, type MspFrame } from './codec';
import {
  MspCommand,
  commandName,
  parseApiVersion,
  parseBoardInfo,
  parseCraftName,
  parseFcVariant,
  parseFcVersion,
  parseOsdConfig,
  parsePid,
  parsePidNames,
  parseRcTuning,
  parseStatus,
  parseStatusEx,
  parseVtxConfig,
  parseVtxTableBand,
  parseVtxTablePowerLevel,
  type ApiVersion,
  type BoardInfo,
  type FcStatus,
  type OsdConfig,
  type PidEntry,
  type RcTuning,
  type VtxConfig,
  type VtxTableBand,
  type VtxTablePowerLevel,
} from './messages';
import type { ChunkListener, Transport } from './transport';

export class MspTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MspTimeoutError';
  }
}

/** FC が '$M!' エラー応答を返した。 */
export class MspCommandError extends Error {
  constructor(public readonly code: number) {
    super(`FC がコマンド ${commandName(code)} (${code}) にエラー応答を返しました`);
    this.name = 'MspCommandError';
  }
}

export class MspClosedError extends Error {
  constructor() {
    super('MSP セッションは閉じられています');
    this.name = 'MspClosedError';
  }
}

export interface FcInfo {
  apiVersion: ApiVersion;
  variant: string;
  fcVersion: string;
  board: BoardInfo;
  craftName: string;
  status: FcStatus;
}

/** 第 2 スライスの読み取り結果（PID / Rates / OSD / VTX）。 */
export interface FcSetup {
  pid: PidEntry[] | null;
  /** MSP_PIDNAMES の結果。取れなかった場合は null（表示名はフォールバック）。 */
  pidNames: string[] | null;
  rcTuning: RcTuning | null;
  osd: OsdConfig | null;
  vtx: VtxConfig | null;
  vtxBands: VtxTableBand[];
  vtxPowerLevels: VtxTablePowerLevel[];
  /** セクション単位の取得失敗理由（成功したものは含まない）。 */
  errors: Partial<Record<'pid' | 'rcTuning' | 'osd' | 'vtx' | 'vtxTable', string>>;
}

interface PendingRequest {
  resolve: (payload: Uint8Array) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface CliWaiter {
  predicate: (buffer: string) => boolean;
  resolve: (buffer: string) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** 行頭プロンプト "# " でバッファが終わっているか（CLI の応答完了印）。 */
const PROMPT_AT_END = /(?:^|\n)# $/;

export class MspSession {
  /** UI のセッションログ用（送受信フレームや状態変化を 1 行ずつ通知）。 */
  onLog: ((line: string) => void) | null = null;
  /** CLI の生テキスト（エコー・出力）をそのまま流す。 */
  onCliText: ((text: string) => void) | null = null;
  /** 4way パススルー中の生受信チャンク（ESC モジュールが差し込む）。 */
  onRawChunk: ChunkListener | null = null;

  private readonly parser = new MspFrameParser();
  private readonly pending = new Map<number, PendingRequest[]>();
  private cliMode = false;
  private rawPassthrough = false;
  private cliBuffer = '';
  private cliWaiters: CliWaiter[] = [];
  private readonly cliDecoder = new TextDecoder();
  private closed = false;
  private readonly unsubscribe: () => void;

  constructor(private readonly transport: Transport) {
    this.unsubscribe = transport.subscribe((chunk) => this.onChunk(chunk));
  }

  get inCliMode(): boolean {
    return this.cliMode;
  }

  get inPassthrough(): boolean {
    return this.rawPassthrough;
  }

  private log(line: string): void {
    this.onLog?.(line);
  }

  private onChunk(chunk: Uint8Array): void {
    if (this.rawPassthrough) {
      // パススルー中は MSP フレームとして解釈せず、生バイト列のまま渡す
      this.onRawChunk?.(chunk);
      return;
    }
    if (this.cliMode) {
      const text = this.cliDecoder.decode(chunk, { stream: true });
      if (text.length === 0) return;
      this.cliBuffer += text;
      this.onCliText?.(text);
      const waiters = this.cliWaiters;
      this.cliWaiters = [];
      for (const w of waiters) {
        if (w.predicate(this.cliBuffer)) {
          clearTimeout(w.timer);
          w.resolve(this.cliBuffer);
        } else {
          this.cliWaiters.push(w);
        }
      }
      return;
    }
    for (const frame of this.parser.push(chunk)) this.routeFrame(frame);
  }

  private routeFrame(frame: MspFrame): void {
    const queue = this.pending.get(frame.code);
    if (!queue || queue.length === 0) {
      this.log(`← ${commandName(frame.code)}（要求なし・破棄）`);
      return;
    }
    const entry = queue.shift()!;
    if (queue.length === 0) this.pending.delete(frame.code);
    clearTimeout(entry.timer);
    if (frame.direction === 'error') {
      this.log(`← ! ${commandName(frame.code)}（FC エラー応答）`);
      entry.reject(new MspCommandError(frame.code));
    } else {
      this.log(`← ${commandName(frame.code)}（${frame.payload.length} バイト）`);
      entry.resolve(frame.payload);
    }
  }

  /** 1 コマンド分の要求/応答。エラー応答・タイムアウトは例外になる。 */
  async request(
    code: number,
    payload: Uint8Array = new Uint8Array(0),
    timeoutMs = 2000,
  ): Promise<Uint8Array> {
    if (this.closed) throw new MspClosedError();
    if (this.cliMode) throw new Error('CLI モード中は MSP リクエストを実行できません');
    if (this.rawPassthrough) {
      throw new Error('4way パススルー中は MSP リクエストを実行できません');
    }
    let entry!: PendingRequest;
    const result = new Promise<Uint8Array>((resolve, reject) => {
      entry = {
        resolve,
        reject,
        timer: setTimeout(() => {
          const queue = this.pending.get(code);
          if (queue) {
            const idx = queue.indexOf(entry);
            if (idx >= 0) queue.splice(idx, 1);
            if (queue.length === 0) this.pending.delete(code);
          }
          reject(
            new MspTimeoutError(
              `${commandName(code)} (${code}) の応答が ${timeoutMs} ms 以内にありませんでした`,
            ),
          );
        }, timeoutMs),
      };
      const queue = this.pending.get(code) ?? [];
      queue.push(entry);
      this.pending.set(code, queue);
    });
    this.log(`→ ${commandName(code)} (${code})`);
    try {
      await this.transport.write(encodeRequest(code, payload));
    } catch (err) {
      const queue = this.pending.get(code);
      if (queue) {
        const idx = queue.indexOf(entry);
        if (idx >= 0) queue.splice(idx, 1);
        if (queue.length === 0) this.pending.delete(code);
      }
      clearTimeout(entry.timer);
      entry.reject(err instanceof Error ? err : new Error(String(err)));
      throw err;
    }
    return result;
  }

  /** 識別情報一式を順に読み取る（全て読み取りコマンド）。 */
  async readInfo(timeoutMs = 2000): Promise<FcInfo> {
    const apiVersion = parseApiVersion(await this.request(MspCommand.API_VERSION, undefined, timeoutMs));
    const variant = parseFcVariant(await this.request(MspCommand.FC_VARIANT, undefined, timeoutMs));
    const fcVersion = parseFcVersion(await this.request(MspCommand.FC_VERSION, undefined, timeoutMs));
    const board = parseBoardInfo(await this.request(MspCommand.BOARD_INFO, undefined, timeoutMs));
    const craftName = parseCraftName(await this.request(MspCommand.NAME, undefined, timeoutMs));
    let status: FcStatus;
    try {
      status = parseStatusEx(await this.request(MspCommand.STATUS_EX, undefined, timeoutMs));
    } catch (err) {
      if (err instanceof MspCommandError || err instanceof MspTimeoutError) {
        // STATUS_EX に応答しない古い実装向けフォールバック
        status = parseStatus(await this.request(MspCommand.STATUS, undefined, timeoutMs));
      } else {
        throw err;
      }
    }
    return { apiVersion, variant, fcVersion, board, craftName, status };
  }

  /**
   * PID / Rates / OSD / VTX を読み取る（全て読み取りコマンド）。
   * セクション単位で失敗を許容し、失敗理由を errors に記録する
   * （1 つのセクションの失敗で全体を落とさない）。
   * RC_TUNING の解釈は readInfo で得た API バージョンでゲートする。
   * VTX テーブルがある場合はバンド/パワーレベルを 1 起点インデックスで
   * 順に取得する（MSP_VTXTABLE_BAND / MSP_VTXTABLE_POWERLEVEL）。
   */
  async readSetup(apiVersion: ApiVersion, timeoutMs = 2000): Promise<FcSetup> {
    const setup: FcSetup = {
      pid: null,
      pidNames: null,
      rcTuning: null,
      osd: null,
      vtx: null,
      vtxBands: [],
      vtxPowerLevels: [],
      errors: {},
    };
    const api = { major: apiVersion.major, minor: apiVersion.minor };

    try {
      setup.pid = parsePid(await this.request(MspCommand.PID, undefined, timeoutMs));
    } catch (err) {
      setup.errors.pid = errorMessage(err);
    }
    if (setup.pid) {
      try {
        setup.pidNames = parsePidNames(await this.request(MspCommand.PIDNAMES, undefined, timeoutMs));
      } catch {
        // 名前が取れなくても PID 値自体は表示できる（フォールバック名を使う）
        setup.pidNames = null;
      }
    }
    try {
      setup.rcTuning = parseRcTuning(await this.request(MspCommand.RC_TUNING, undefined, timeoutMs), api);
    } catch (err) {
      setup.errors.rcTuning = errorMessage(err);
    }
    try {
      setup.osd = parseOsdConfig(await this.request(MspCommand.OSD_CONFIG, undefined, timeoutMs));
    } catch (err) {
      setup.errors.osd = errorMessage(err);
    }
    try {
      setup.vtx = parseVtxConfig(await this.request(MspCommand.VTX_CONFIG, undefined, timeoutMs));
    } catch (err) {
      setup.errors.vtx = errorMessage(err);
    }

    const vtx = setup.vtx;
    if (vtx?.tableAvailable && vtx.tableBands !== undefined && vtx.tablePowerLevels !== undefined) {
      const tableErrors: string[] = [];
      for (let band = 1; band <= vtx.tableBands; band++) {
        try {
          setup.vtxBands.push(
            parseVtxTableBand(await this.request(MspCommand.VTXTABLE_BAND, new Uint8Array([band]), timeoutMs)),
          );
        } catch (err) {
          tableErrors.push(`バンド ${band}: ${errorMessage(err)}`);
        }
      }
      for (let level = 1; level <= vtx.tablePowerLevels; level++) {
        try {
          setup.vtxPowerLevels.push(
            parseVtxTablePowerLevel(
              await this.request(MspCommand.VTXTABLE_POWERLEVEL, new Uint8Array([level]), timeoutMs),
            ),
          );
        } catch (err) {
          tableErrors.push(`パワーレベル ${level}: ${errorMessage(err)}`);
        }
      }
      if (tableErrors.length > 0) setup.errors.vtxTable = tableErrors.join(' / ');
    }
    return setup;
  }

  // ---- CLI ----

  private waitForCli(predicate: (buffer: string) => boolean, timeoutMs: number, what: string): Promise<string> {
    if (this.closed) return Promise.reject(new MspClosedError());
    if (predicate(this.cliBuffer)) return Promise.resolve(this.cliBuffer);
    return new Promise<string>((resolve, reject) => {
      const waiter: CliWaiter = {
        predicate,
        resolve,
        reject,
        timer: setTimeout(() => {
          this.cliWaiters = this.cliWaiters.filter((w) => w !== waiter);
          reject(new MspTimeoutError(`${what} が ${timeoutMs} ms 以内に完了しませんでした`));
        }, timeoutMs),
      };
      this.cliWaiters.push(waiter);
    });
  }

  /** '#' を送って CLI モードに入り、プロンプトを待つ。 */
  async enterCli(timeoutMs = 5000): Promise<void> {
    if (this.closed) throw new MspClosedError();
    if (this.rawPassthrough) {
      throw new Error('4way パススルー中は CLI モードへ移行できません');
    }
    if (this.cliMode) return;
    this.cliMode = true;
    this.cliBuffer = '';
    this.log('CLI モードへ移行します（# 送信）');
    await this.transport.write(new TextEncoder().encode('#'));
    await this.waitForCli((buf) => PROMPT_AT_END.test(buf), timeoutMs, 'CLI プロンプト');
    this.cliBuffer = '';
  }

  /**
   * CLI コマンドを 1 つ実行し、出力テキストを返す。
   * 先頭のエコー行と末尾のプロンプトは取り除き、改行は \n に正規化する。
   */
  async runCliCommand(command: string, timeoutMs = 30000): Promise<string> {
    if (!this.cliMode) throw new Error('CLI モードではありません');
    this.cliBuffer = '';
    await this.transport.write(new TextEncoder().encode(`${command}\n`));
    const raw = await this.waitForCli((buf) => PROMPT_AT_END.test(buf), timeoutMs, `CLI コマンド "${command}"`);
    this.cliBuffer = '';
    return cleanCliOutput(raw, command);
  }

  /** 'exit' を送って MSP モードへ戻る。 */
  async exitCli(): Promise<void> {
    if (!this.cliMode) return;
    try {
      await this.transport.write(new TextEncoder().encode('exit\n'));
    } finally {
      this.cliMode = false;
      this.cliBuffer = '';
      this.log('CLI モードを終了しました（MSP モードへ復帰）');
    }
  }

  /** 完全バックアップ = CLI `diff all` のテキストを取得する。 */
  async backupDiffAll(diffTimeoutMs = 60000): Promise<string> {
    await this.enterCli();
    try {
      return await this.runCliCommand('diff all', diffTimeoutMs);
    } finally {
      await this.exitCli();
    }
  }

  // ---- ESC 4way パススルー（raw モード） ----

  /**
   * MSP_SET_PASSTHROUGH（ペイロードなし = legacy 形式）を送って
   * ESC 4way パススルーへ移行し、見つかった ESC 数を返す。
   *
   * 形式の出典: Betaflight msp.c の mspFcSetPassthroughCommand
   * （データ長 0 → MSP_PASSTHROUGH_ESC_4WAY、応答は esc4wayInit() の
   * 戻り値 = ESC 数 1 バイト）。esc-configurator も同じ空ペイロードで
   * 開始し、応答 1 バイトを接続 ESC 数として読む。
   * 移行後の受信バイトは MSP として解釈せず onRawChunk へ流れる。
   */
  async enterEscPassthrough(timeoutMs = 3000): Promise<number> {
    if (this.closed) throw new MspClosedError();
    if (this.cliMode) throw new Error('CLI モード中はパススルーへ移行できません');
    if (this.rawPassthrough) throw new Error('既にパススルー中です');
    const resp = await this.request(
      MspCommand.SET_PASSTHROUGH,
      new Uint8Array(0),
      timeoutMs,
    );
    const escCount = resp.length > 0 ? resp[0] : 0;
    this.rawPassthrough = true;
    this.log(`4way パススルーへ移行しました（ESC 数: ${escCount}）`);
    return escCount;
  }

  /**
   * raw モードを終え、MSP フレーム解釈へ戻す。
   * FC 側の終了手続き（4way の InterfaceExit 送信と応答確認）は
   * 呼び出し側（src/core/esc/）が先に済ませること。
   */
  exitEscPassthrough(): void {
    if (!this.rawPassthrough) return;
    this.rawPassthrough = false;
    this.log('4way パススルーを終了しました（MSP モードへ復帰）');
  }

  /** パススルー中のみ有効な生バイト送信。 */
  async rawWrite(data: Uint8Array): Promise<void> {
    if (this.closed) throw new MspClosedError();
    if (!this.rawPassthrough) throw new Error('パススルー中ではありません');
    await this.transport.write(data);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.rawPassthrough = false;
    for (const queue of this.pending.values()) {
      for (const entry of queue) {
        clearTimeout(entry.timer);
        entry.reject(new MspClosedError());
      }
    }
    this.pending.clear();
    for (const w of this.cliWaiters) {
      clearTimeout(w.timer);
      w.reject(new MspClosedError());
    }
    this.cliWaiters = [];
    this.unsubscribe();
    await this.transport.close();
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** CLI の生出力からエコー行・末尾プロンプトを除き、改行を \n に統一する。 */
export function cleanCliOutput(raw: string, command: string): string {
  let text = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  text = text.replace(/(?:^|\n)# $/, '');
  const lines = text.split('\n');
  // 先頭の空行を落とす
  while (lines.length > 0 && lines[0] === '') lines.shift();
  // エコー行（コマンドそのもの）を落とす
  if (lines.length > 0 && lines[0].trim() === command) lines.shift();
  // 末尾の空行を落として単一の改行で終える
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines.length === 0 ? '' : lines.join('\n') + '\n';
}
