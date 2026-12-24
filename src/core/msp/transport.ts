// MSP セッションが依存するバイト列トランスポートの抽象。
// 実体は WebSerial（webSerial.ts）だが、テストではインメモリの疑似 FC に
// 差し替えられるようインターフェースだけをここで定義する。

/** 受信チャンクを受け取るリスナ。チャンク境界は不定（1 バイトずつの場合もある）。 */
export type ChunkListener = (chunk: Uint8Array) => void;

export interface Transport {
  /** バイト列を送信する。 */
  write(data: Uint8Array): Promise<void>;
  /** 受信リスナを登録し、解除関数を返す。 */
  subscribe(listener: ChunkListener): () => void;
  /** 接続を閉じる。以後の write は失敗してよい。 */
  close(): Promise<void>;
}
