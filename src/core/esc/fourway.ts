// BLHeli 4way インターフェースプロトコルのクライアント（独立実装）。
//
// プロトコル事実の出典（2026-11-11 に一次資料で確認）:
//   - Betaflight ファームウェア src/main/io/serial_4way.c
//     … FC 側 4way 処理の実装そのもの。フレーム構造・コマンド・ACK・
//       CRC の定義がコメントと実装の両方で確認できる
//   - esc-configurator（AGPL-3.0）の FourWay.js / FourWayConstants.js
//     … コードは流用せず、フレーム構築の実務上の約束（パラメータが
//       空のコマンドは [0] を 1 バイト送る、等）の照合にのみ使用
//
// フレーム形式:
//   要求: 0x2F CMD ADDR_H ADDR_L PARAM_LEN PARAM[PARAM_LEN] CRC_H CRC_L
//   応答: 0x2E CMD ADDR_H ADDR_L PARAM_LEN PARAM[PARAM_LEN] ACK CRC_H CRC_L
//   PARAM_LEN = 0 は 256 バイトを意味する。
//   CRC は CRC-16/XMODEM（多項式 0x1021、初期値 0）で、先頭バイトから
//   PARAM 末尾（応答では ACK を含む）までにかかり、上位バイト先行。
//
// このスライスは読み取り専用のため、書き込み系コマンド
// （DeviceWrite / DeviceWriteEEprom / DeviceEraseAll / DevicePageErase /
// DeviceVerify）と、デバイスの状態を変える DeviceReset / DeviceC2CK_LOW /
// InterfaceSetMode は定数として定義しない。送信し得るコマンドは
// FourWayCommand の集合だけである（テストがこれを検証する）。

/** 生バイト列チャネル（MspSession の raw モードを適合させるための最小抽象）。 */
export interface RawChannel {
  write(data: Uint8Array): Promise<void>;
  subscribe(listener: (chunk: Uint8Array) => void): () => void;
}

export const FourWayCommand = {
  /** インターフェースの生存確認。接続中デバイスへ keep-alive も送られる。 */
  INTERFACE_TEST_ALIVE: 0x30,
  /** プロトコルバージョン（Betaflight 実装では 108）。 */
  PROTOCOL_GET_VERSION: 0x31,
  /** インターフェース名（Betaflight 実装では "m4wFCIntf"）。 */
  INTERFACE_GET_NAME: 0x32,
  /** インターフェースバージョン 2 バイト (HI, LO)。 */
  INTERFACE_GET_VERSION: 0x33,
  /** パススルー終了。FC は ACK を返してから通常の MSP 処理へ戻る。 */
  INTERFACE_EXIT: 0x34,
  /** フラッシュアクセス初期化。param = ESC 番号（0 始まり）。応答 param は DeviceInfo 4 バイト。 */
  DEVICE_INIT_FLASH: 0x37,
  /** フラッシュ読み取り。アドレスはフレームのアドレス欄、param = [読み取りバイト数]。 */
  DEVICE_READ: 0x3a,
} as const;

export type FourWayCommandCode = (typeof FourWayCommand)[keyof typeof FourWayCommand];

export const FourWayAck = {
  OK: 0x00,
  I_UNKNOWN_ERROR: 0x01,
  I_INVALID_CMD: 0x02,
  I_INVALID_CRC: 0x03,
  I_VERIFY_ERROR: 0x04,
  D_INVALID_COMMAND: 0x05,
  D_COMMAND_FAILED: 0x06,
  D_UNKNOWN_ERROR: 0x07,
  I_INVALID_CHANNEL: 0x08,
  I_INVALID_PARAM: 0x09,
  D_GENERAL_ERROR: 0x0f,
} as const;

/** ACK コードの表示名。未知のコードは `ACK 0xNN`。 */
export function fourWayAckName(ack: number): string {
  for (const [name, value] of Object.entries(FourWayAck)) {
    if (value === ack) return `ACK_${name}`;
  }
  return `ACK 0x${ack.toString(16).toUpperCase()}`;
}

/** コマンドコードの表示名。未知のコードは `CMD 0xNN`。 */
export function fourWayCommandName(code: number): string {
  for (const [name, value] of Object.entries(FourWayCommand)) {
    if (value === code) return `cmd_${name}`;
  }
  return `CMD 0x${code.toString(16).toUpperCase()}`;
}

export class FourWayTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FourWayTimeoutError';
  }
}

/** FC（4way インターフェース）が ACK_OK 以外を返した。 */
export class FourWayAckError extends Error {
  constructor(
    public readonly command: number,
    public readonly ack: number,
  ) {
    super(
      `${fourWayCommandName(command)} に対して ${fourWayAckName(ack)} が返されました`,
    );
    this.name = 'FourWayAckError';
  }
}

// ---- CRC-16/XMODEM ----

/** CRC-16/XMODEM の 1 バイト更新（多項式 0x1021）。 */
export function crc16XmodemUpdate(crc: number, byte: number): number {
  let c = (crc ^ ((byte & 0xff) << 8)) & 0xffff;
  for (let i = 0; i < 8; i++) {
    c = (c & 0x8000) !== 0 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
  }
  return c;
}

export function crc16Xmodem(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let crc = 0;
  for (let i = start; i < end; i++) crc = crc16XmodemUpdate(crc, bytes[i]);
  return crc;
}

// ---- フレーム組み立て ----

const LOCAL_ESCAPE = 0x2f; // '/' ホスト→FC
const REMOTE_ESCAPE = 0x2e; // '.' FC→ホスト

/**
 * 要求フレームを組み立てる。
 * パラメータが空の場合は [0] を 1 バイト送る（4way の実務上の約束。
 * FC 側の受信処理はパラメータ長 0 のとき最低 1 バイトを読みに行く
 * 実装になっており、0 バイトではフレームが成立しない）。
 * パラメータ 256 バイトは長さ欄 0 で符号化する。
 */
export function encodeFourWayRequest(
  command: number,
  params: Uint8Array = new Uint8Array(0),
  address = 0,
): Uint8Array {
  const effective = params.length === 0 ? new Uint8Array([0]) : params;
  if (effective.length > 256) {
    throw new Error(`4way のパラメータ上限超過です: ${effective.length}`);
  }
  const frame = new Uint8Array(7 + effective.length);
  frame[0] = LOCAL_ESCAPE;
  frame[1] = command & 0xff;
  frame[2] = (address >> 8) & 0xff;
  frame[3] = address & 0xff;
  frame[4] = effective.length === 256 ? 0 : effective.length;
  frame.set(effective, 5);
  const crc = crc16Xmodem(frame, 0, 5 + effective.length);
  frame[5 + effective.length] = (crc >> 8) & 0xff;
  frame[6 + effective.length] = crc & 0xff;
  return frame;
}

export interface FourWayFrame {
  command: number;
  address: number;
  params: Uint8Array;
  ack: number;
}

/**
 * 応答フレームのストリーミングパーサ。
 * 0x2E から始まる候補を集め、CRC が一致したものだけをフレームとして返す。
 * CRC 不一致の候補は破棄して次の 0x2E から再同期する。
 */
export class FourWayFrameParser {
  private buffer: number[] = [];
  /** CRC 不一致で破棄した候補フレーム数（診断用）。 */
  droppedFrames = 0;

  push(chunk: Uint8Array): FourWayFrame[] {
    for (const b of chunk) this.buffer.push(b);
    const frames: FourWayFrame[] = [];
    for (;;) {
      const frame = this.tryParse();
      if (!frame) break;
      frames.push(frame);
    }
    return frames;
  }

  private tryParse(): FourWayFrame | null {
    // 先頭の 0x2E までを捨てる
    while (this.buffer.length > 0 && this.buffer[0] !== REMOTE_ESCAPE) {
      this.buffer.shift();
    }
    if (this.buffer.length < 5) return null;
    const paramLen = this.buffer[4] === 0 ? 256 : this.buffer[4];
    const total = 5 + paramLen + 1 + 2;
    if (this.buffer.length < total) return null;
    const candidate = this.buffer.slice(0, total);
    const expectedCrc = (candidate[total - 2] << 8) | candidate[total - 1];
    const actualCrc = crc16Xmodem(new Uint8Array(candidate), 0, total - 2);
    if (actualCrc !== expectedCrc) {
      // 候補全体ではなく先頭の 0x2E だけを捨てて再試行する。
      // ゴミバイト中に 0x2E が混じっていた場合でも、本物のフレーム
      // 先頭までずらして再同期できるようにするため。
      this.droppedFrames++;
      this.buffer.shift();
      return this.tryParse();
    }
    this.buffer.splice(0, total);
    return {
      command: candidate[1],
      address: (candidate[2] << 8) | candidate[3],
      params: new Uint8Array(candidate.slice(5, 5 + paramLen)),
      ack: candidate[5 + paramLen],
    };
  }
}

// ---- DeviceInfo（DeviceInitFlash の応答） ----

export interface DeviceInfo {
  /** デバイス署名（params[0..1] のリトルエンディアン）。0 は未接続を意味する。 */
  signature: number;
  /** ブートローダの入力チャンネル情報（params[2]）。意味はファームウェア系統に依存。 */
  input: number;
  /** インターフェースモード（params[3]）: 0=SiLC2, 1=SiLBLB, 2=AtmBLB, 3=AtmSK, 4=ARMBLB。 */
  interfaceMode: number;
  raw: Uint8Array;
}

export function parseDeviceInfo(params: Uint8Array): DeviceInfo {
  if (params.length < 4) {
    throw new Error(`DeviceInfo が短すぎます: ${params.length} バイト`);
  }
  return {
    signature: params[0] | (params[1] << 8),
    input: params[2],
    interfaceMode: params[3],
    raw: params.slice(0, 4),
  };
}

// ---- クライアント ----

interface PendingWaiter {
  command: number;
  resolve: (frame: FourWayFrame) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * 4way クライアント。要求/応答は逐次処理のみ（同時に 1 つまで）で、
 * 呼び出しは内部で直列化される。
 */
export class FourWayClient {
  private readonly parser = new FourWayFrameParser();
  private waiter: PendingWaiter | null = null;
  private queue: Promise<void> = Promise.resolve();
  private readonly unsubscribe: () => void;
  private closed = false;

  constructor(private readonly channel: RawChannel) {
    this.unsubscribe = channel.subscribe((chunk) => this.onChunk(chunk));
  }

  /** CRC 不一致で破棄した応答フレーム数（診断用）。 */
  get droppedFrames(): number {
    return this.parser.droppedFrames;
  }

  private onChunk(chunk: Uint8Array): void {
    for (const frame of this.parser.push(chunk)) {
      const waiter = this.waiter;
      if (!waiter) continue;
      if (frame.command !== waiter.command) {
        // 要求と無関係な応答（遅延応答など）は無視して待ち続ける
        continue;
      }
      this.waiter = null;
      clearTimeout(waiter.timer);
      if (frame.ack !== FourWayAck.OK) {
        waiter.reject(new FourWayAckError(frame.command, frame.ack));
      } else {
        waiter.resolve(frame);
      }
    }
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** 1 コマンド分の要求/応答。ACK エラー・タイムアウトは例外になる。 */
  async command(
    code: number,
    params: Uint8Array = new Uint8Array(0),
    address = 0,
    timeoutMs = 3000,
  ): Promise<FourWayFrame> {
    if (this.closed) throw new Error('4way クライアントは閉じられています');
    return this.enqueue(async () => {
      const result = new Promise<FourWayFrame>((resolve, reject) => {
        const waiter: PendingWaiter = {
          command: code,
          resolve,
          reject,
          timer: setTimeout(() => {
            if (this.waiter === waiter) this.waiter = null;
            reject(
              new FourWayTimeoutError(
                `${fourWayCommandName(code)} の応答が ${timeoutMs} ms 以内にありませんでした`,
              ),
            );
          }, timeoutMs),
        };
        this.waiter = waiter;
      });
      try {
        await this.channel.write(encodeFourWayRequest(code, params, address));
      } catch (err) {
        if (this.waiter) {
          clearTimeout(this.waiter.timer);
          this.waiter = null;
        }
        throw err;
      }
      return result;
    });
  }

  /** インターフェースの生存確認。 */
  async testAlive(timeoutMs = 3000): Promise<void> {
    await this.command(FourWayCommand.INTERFACE_TEST_ALIVE, undefined, 0, timeoutMs);
  }

  /** プロトコルバージョン（Betaflight 実装では 108）。 */
  async getProtocolVersion(timeoutMs = 3000): Promise<number> {
    const frame = await this.command(
      FourWayCommand.PROTOCOL_GET_VERSION,
      undefined,
      0,
      timeoutMs,
    );
    if (frame.params.length < 1) throw new Error('プロトコルバージョン応答が空です');
    return frame.params[0];
  }

  /** インターフェース名（Betaflight 実装では "m4wFCIntf"）。 */
  async getInterfaceName(timeoutMs = 3000): Promise<string> {
    const frame = await this.command(
      FourWayCommand.INTERFACE_GET_NAME,
      undefined,
      0,
      timeoutMs,
    );
    let name = '';
    for (const b of frame.params) name += String.fromCharCode(b);
    return name;
  }

  /** インターフェースバージョン（HI, LO の 2 バイト）。 */
  async getInterfaceVersion(
    timeoutMs = 3000,
  ): Promise<{ hi: number; lo: number }> {
    const frame = await this.command(
      FourWayCommand.INTERFACE_GET_VERSION,
      undefined,
      0,
      timeoutMs,
    );
    if (frame.params.length < 2) throw new Error('インターフェースバージョン応答が短すぎます');
    return { hi: frame.params[0], lo: frame.params[1] };
  }

  /**
   * 指定 ESC（0 始まり）へのフラッシュアクセスを開始し、
   * DeviceInfo（署名・入力・インターフェースモード）を返す。
   * 署名 0 は「その ESC が接続されていない」ことを意味する。
   */
  async initFlash(escIndex: number, timeoutMs = 5000): Promise<DeviceInfo> {
    const frame = await this.command(
      FourWayCommand.DEVICE_INIT_FLASH,
      new Uint8Array([escIndex & 0xff]),
      0,
      timeoutMs,
    );
    return parseDeviceInfo(frame.params);
  }

  /**
   * フラッシュ領域を読み取る。1 回の DeviceRead は最大 255 バイトに
   * 分割する（長さ 256 の符号化（長さ欄 0）は FC 側の応答生成に
   * 実装上の癖があるため使わない）。
   */
  async readFlash(address: number, length: number, timeoutMs = 5000): Promise<Uint8Array> {
    if (length <= 0) throw new Error('読み取り長は 1 バイト以上が必要です');
    const out = new Uint8Array(length);
    let done = 0;
    while (done < length) {
      const chunkLen = Math.min(255, length - done);
      const chunkAddress = address + done;
      const frame = await this.command(
        FourWayCommand.DEVICE_READ,
        new Uint8Array([chunkLen]),
        chunkAddress,
        timeoutMs,
      );
      if (frame.address !== chunkAddress) {
        throw new Error(
          `DeviceRead のアドレス応答が一致しません: 要求 0x${chunkAddress.toString(16)} / 応答 0x${frame.address.toString(16)}`,
        );
      }
      if (frame.params.length < chunkLen) {
        throw new Error(
          `DeviceRead の応答が短すぎます: 要求 ${chunkLen} バイト / 応答 ${frame.params.length} バイト`,
        );
      }
      out.set(frame.params.subarray(0, chunkLen), done);
      done += chunkLen;
    }
    return out;
  }

  /**
   * InterfaceExit を送ってパススルーを終了する。
   * Betaflight 実装は ACK を返してから MSP 処理へ戻るが、応答を
   * 返さない実装もあり得るため、タイムアウトは例外にせず
   * 「応答があったか」を真偽で返す。
   */
  async exit(timeoutMs = 1500): Promise<boolean> {
    try {
      await this.command(FourWayCommand.INTERFACE_EXIT, undefined, 0, timeoutMs);
      return true;
    } catch (err) {
      if (err instanceof FourWayTimeoutError) return false;
      throw err;
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.waiter) {
      clearTimeout(this.waiter.timer);
      this.waiter.reject(new Error('4way クライアントが閉じられました'));
      this.waiter = null;
    }
    this.unsubscribe();
  }
}
