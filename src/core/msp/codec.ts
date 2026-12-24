// MSP v1 フレームのコーデック（独立実装）。
//
// フレーム形式（MultiWii Serial Protocol v1、Betaflight の msp_protocol.h が
// 公開するプロトコル仕様に基づく）:
//   '$' 'M' <dir> <size:u8> <command:u8> <payload[size]> <checksum:u8>
//   dir: '<' = ホスト→FC（要求）、'>' = FC→ホスト（応答）、'!' = FC→ホスト（エラー応答）
//   checksum: size ^ command ^ payload[0] ^ ... ^ payload[size-1]（XOR）
//
// このパーサは FC→ホスト方向（'>' と '!'）だけを解釈する。ストリームの
// 途中からでも '$' を探して再同期し、チェックサム不一致フレームは捨てる。

export type MspFrameDirection = 'response' | 'error';

export interface MspFrame {
  direction: MspFrameDirection;
  code: number;
  payload: Uint8Array;
}

const DOLLAR = 0x24; // '$'
const M_CHAR = 0x4d; // 'M'
const DIR_REQUEST = 0x3c; // '<'
const DIR_RESPONSE = 0x3e; // '>'
const DIR_ERROR = 0x21; // '!'

/** 要求フレーム（ホスト→FC、'$M<'）を組み立てる。ペイロードは最大 255 バイト。 */
export function encodeRequest(code: number, payload: Uint8Array = new Uint8Array(0)): Uint8Array {
  if (code < 0 || code > 255) throw new Error(`MSP v1 のコマンド範囲外です: ${code}`);
  if (payload.length > 255) throw new Error(`MSP v1 のペイロード上限超過です: ${payload.length}`);
  const frame = new Uint8Array(6 + payload.length);
  frame[0] = DOLLAR;
  frame[1] = M_CHAR;
  frame[2] = DIR_REQUEST;
  frame[3] = payload.length;
  frame[4] = code;
  frame.set(payload, 5);
  let checksum = payload.length ^ code;
  for (const b of payload) checksum ^= b;
  frame[5 + payload.length] = checksum;
  return frame;
}

/** 応答フレーム（テスト用フェイク FC 等が使う。実運用では FC 側が生成する）。 */
export function encodeResponse(
  code: number,
  payload: Uint8Array = new Uint8Array(0),
  isError = false,
): Uint8Array {
  const frame = encodeRequest(code, payload);
  frame[2] = isError ? DIR_ERROR : DIR_RESPONSE;
  return frame;
}

type ParserState = 'sync' | 'header' | 'direction' | 'size' | 'code' | 'payload' | 'checksum';

/**
 * ストリーミングパーサ。push() に受信チャンクを順に渡すと、完成した
 * フレームの配列が返る。分割到着・ゴミバイト混入に耐える。
 */
export class MspFrameParser {
  private state: ParserState = 'sync';
  private direction: MspFrameDirection = 'response';
  private size = 0;
  private code = 0;
  private payload = new Uint8Array(0);
  private payloadPos = 0;
  private checksum = 0;
  /** チェックサム不一致で破棄したフレーム数（診断用）。 */
  droppedFrames = 0;

  push(chunk: Uint8Array): MspFrame[] {
    const frames: MspFrame[] = [];
    for (const byte of chunk) {
      const frame = this.feed(byte);
      if (frame) frames.push(frame);
    }
    return frames;
  }

  private feed(byte: number): MspFrame | null {
    switch (this.state) {
      case 'sync':
        if (byte === DOLLAR) this.state = 'header';
        return null;
      case 'header':
        if (byte === M_CHAR) this.state = 'direction';
        else this.state = byte === DOLLAR ? 'header' : 'sync';
        return null;
      case 'direction':
        if (byte === DIR_RESPONSE) {
          this.direction = 'response';
          this.state = 'size';
        } else if (byte === DIR_ERROR) {
          this.direction = 'error';
          this.state = 'size';
        } else {
          // 要求フレーム '<' や想定外バイトは受信対象外として再同期
          this.state = byte === DOLLAR ? 'header' : 'sync';
        }
        return null;
      case 'size':
        this.size = byte;
        this.checksum = byte;
        this.state = 'code';
        return null;
      case 'code':
        this.code = byte;
        this.checksum ^= byte;
        this.payload = new Uint8Array(this.size);
        this.payloadPos = 0;
        this.state = this.size === 0 ? 'checksum' : 'payload';
        return null;
      case 'payload':
        this.payload[this.payloadPos++] = byte;
        this.checksum ^= byte;
        if (this.payloadPos >= this.size) this.state = 'checksum';
        return null;
      case 'checksum': {
        this.state = 'sync';
        if (byte !== this.checksum) {
          this.droppedFrames++;
          return null;
        }
        return { direction: this.direction, code: this.code, payload: this.payload };
      }
    }
  }
}
