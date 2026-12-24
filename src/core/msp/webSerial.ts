// WebSerial トランスポート（Chromium 系ブラウザ専用）。
// @types/w3c-web-serial が無いので、使う範囲だけの最小の構造型をここで定義する。

import type { ChunkListener, Transport } from './transport';

interface SerialPortLike {
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
}

interface SerialLike {
  requestPort(): Promise<SerialPortLike>;
}

function getSerial(): SerialLike | null {
  if (typeof navigator === 'undefined') return null;
  const nav = navigator as Navigator & { serial?: SerialLike };
  return nav.serial ?? null;
}

/** WebSerial が使えるブラウザかどうか（UI の出し分け用）。 */
export function isWebSerialSupported(): boolean {
  return getSerial() !== null;
}

export class WebSerialTransport implements Transport {
  private readonly listeners = new Set<ChunkListener>();
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private closedFlag = false;

  private constructor(private readonly port: SerialPortLike) {}

  /** ポート選択ダイアログ（ユーザー操作必須）を開いて接続する。 */
  static async connect(baudRate = 115200): Promise<WebSerialTransport> {
    const serial = getSerial();
    if (!serial) {
      throw new Error('WebSerial はこのブラウザで利用できません（Chromium 系ブラウザが必要です）');
    }
    const port = await serial.requestPort();
    await port.open({ baudRate });
    const transport = new WebSerialTransport(port);
    transport.startReading();
    return transport;
  }

  private startReading(): void {
    const readable = this.port.readable;
    if (!readable) return;
    this.reader = readable.getReader();
    const reader = this.reader;
    void (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value) {
            for (const listener of this.listeners) listener(value);
          }
        }
      } catch {
        // 切断・クローズ時は読み取りループを静かに終える
      }
    })();
  }

  async write(data: Uint8Array): Promise<void> {
    if (this.closedFlag) throw new Error('シリアルポートは閉じられています');
    if (!this.writer) {
      const writable = this.port.writable;
      if (!writable) throw new Error('シリアルポートが書き込み可能ではありません');
      this.writer = writable.getWriter();
    }
    await this.writer.write(data);
  }

  subscribe(listener: ChunkListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async close(): Promise<void> {
    if (this.closedFlag) return;
    this.closedFlag = true;
    try {
      await this.reader?.cancel();
    } catch {
      /* noop */
    }
    try {
      this.reader?.releaseLock();
    } catch {
      /* noop */
    }
    this.reader = null;
    try {
      await this.writer?.close();
    } catch {
      /* noop */
    }
    try {
      this.writer?.releaseLock();
    } catch {
      /* noop */
    }
    this.writer = null;
    await this.port.close();
  }
}
