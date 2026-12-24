// ESC 識別＋設定バックアップの手順層（読み取り専用）。
//
// 流れ: MSP_SET_PASSTHROUGH で 4way パススルーへ移行 → インターフェース
// ハンドシェイク → ESC ごとに DeviceInitFlash で識別 → SiLabs 系で
// 署名表に載っている MCU だけ設定領域を読み取り → InterfaceExit で
// 終了 → MSP が再び応答することを確認する。
//
// 読み取り範囲の線引き（安全のため保守的に倒している）:
//   - Bluejay: レイアウトが公開資料で確認できたため主要項目までパース
//   - BLHeli_S: バージョン・文字列フィールドまで。詳細項目は未対応
//   - 署名が表に無い SiLabs: 設定アドレスが確定できないため読まない
//   - Atmel / ARM 系: レイアウト未検証のため識別のみ。特に ARM 系は
//     AM32 と BLHeli_32（プロプライエタリ）の誤認リスクがあるため
//     設定読み取りを行わない
// 書き込み系の 4way コマンドは fourway.ts の時点で定義していない。

import { MspCommand, parseApiVersion } from '../msp/messages';
import { MspSession } from '../msp/session';
import {
  FourWayClient,
  type DeviceInfo,
  type RawChannel,
} from './fourway';
import {
  BLHELI_S_LAYOUT_SIZE,
  BLUEJAY_LAYOUT_SIZE,
  SILABS_MCUS,
  interfaceModeName,
  isSilabsMode,
  looksLikeBluejayName,
  parseBluejaySettings,
  parseEscHeader,
  type EscFirmwareKind,
  type EscHeaderInfo,
  type ParsedEscSetting,
  type SilabsMcu,
} from './identify';

export interface EscInspection {
  /** ESC 番号（0 始まり）。 */
  index: number;
  /** DeviceInitFlash で署名が返ったか（false = その ESC は未接続）。 */
  connected: boolean;
  signature: number | null;
  /** DeviceInfo の input バイト（ブートローダ入力情報）。 */
  input: number | null;
  interfaceMode: number | null;
  interfaceModeName: string | null;
  /** 署名表で特定できた MCU（未確認の場合は null）。 */
  mcu: SilabsMcu | null;
  firmwareKind: EscFirmwareKind | null;
  /** バージョン・文字列フィールド（読めた場合）。 */
  header: EscHeaderInfo | null;
  /** パース済み設定（Bluejay のみ。それ以外は null）。 */
  settings: ParsedEscSetting[] | null;
  /** 設定領域の読み取り元アドレス（読んだ場合）。 */
  settingsAddress: number | null;
  /** 設定領域の raw バイト列（バックアップ用。読んだ場合）。 */
  settingsRaw: Uint8Array | null;
  /** 判定根拠や未対応理由の説明。 */
  note: string | null;
  /** この ESC で発生したエラー（他は続行する）。 */
  error: string | null;
}

export interface EscInspectOutcome {
  /** パススルー開始時に FC が報告した ESC 数。 */
  escCount: number;
  interfaceName: string | null;
  protocolVersion: number | null;
  interfaceVersion: { hi: number; lo: number } | null;
  escs: EscInspection[];
  /** InterfaceExit に ACK 応答があったか。 */
  exitAcknowledged: boolean;
  /** 終了後に MSP_API_VERSION が応答したか（MSP 復帰確認）。 */
  mspRestored: boolean;
  /** 手順全体のエラー（パススルー開始失敗など）。 */
  error: string | null;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export class EscInspector {
  /** 進捗ログ（UI のセッションログ用）。 */
  onLog: ((line: string) => void) | null = null;

  constructor(private readonly session: MspSession) {}

  private log(line: string): void {
    this.onLog?.(line);
  }

  /** パススルー開始から MSP 復帰確認までの一連の識別手順。 */
  async inspect(timeoutMs = 5000): Promise<EscInspectOutcome> {
    const outcome: EscInspectOutcome = {
      escCount: 0,
      interfaceName: null,
      protocolVersion: null,
      interfaceVersion: null,
      escs: [],
      exitAcknowledged: false,
      mspRestored: false,
      error: null,
    };

    let entered = false;
    let client: FourWayClient | null = null;
    try {
      outcome.escCount = await this.session.enterEscPassthrough(timeoutMs);
      entered = true;
      this.log(`パススルー開始: FC が報告した ESC 数は ${outcome.escCount}`);

      const channel: RawChannel = {
        write: (data) => this.session.rawWrite(data),
        subscribe: (listener) => {
          this.session.onRawChunk = listener;
          return () => {
            if (this.session.onRawChunk === listener) {
              this.session.onRawChunk = null;
            }
          };
        },
      };
      client = new FourWayClient(channel);

      // インターフェースのハンドシェイク（個別の失敗は記録に留めて続行）
      try {
        outcome.interfaceName = await client.getInterfaceName(timeoutMs);
        this.log(`インターフェース名: ${outcome.interfaceName}`);
      } catch (err) {
        this.log(`インターフェース名の取得に失敗: ${errorMessage(err)}`);
      }
      try {
        outcome.protocolVersion = await client.getProtocolVersion(timeoutMs);
      } catch {
        /* 記録なしで続行 */
      }
      try {
        outcome.interfaceVersion = await client.getInterfaceVersion(timeoutMs);
      } catch {
        /* 記録なしで続行 */
      }
      try {
        await client.testAlive(timeoutMs);
      } catch (err) {
        this.log(`TestAlive に失敗: ${errorMessage(err)}`);
      }

      for (let i = 0; i < outcome.escCount; i++) {
        outcome.escs.push(await this.inspectEsc(client, i, timeoutMs));
      }
    } catch (err) {
      outcome.error = errorMessage(err);
    } finally {
      if (entered) {
        // 終了手続きは必ず試みる（失敗しても MSP 復帰確認まで進む）
        if (client) {
          try {
            outcome.exitAcknowledged = await client.exit();
          } catch (err) {
            this.log(`InterfaceExit に失敗: ${errorMessage(err)}`);
          }
        }
        this.session.exitEscPassthrough();
        try {
          const api = parseApiVersion(
            await this.session.request(MspCommand.API_VERSION, undefined, timeoutMs),
          );
          outcome.mspRestored = true;
          this.log(`MSP 復帰を確認しました（API ${api.text}）`);
        } catch {
          outcome.mspRestored = false;
          this.log('MSP 復帰を確認できませんでした（FC の再接続が必要な場合があります）');
        }
      }
      client?.close();
    }
    return outcome;
  }

  private async inspectEsc(
    client: FourWayClient,
    index: number,
    timeoutMs: number,
  ): Promise<EscInspection> {
    const result: EscInspection = {
      index,
      connected: false,
      signature: null,
      input: null,
      interfaceMode: null,
      interfaceModeName: null,
      mcu: null,
      firmwareKind: null,
      header: null,
      settings: null,
      settingsAddress: null,
      settingsRaw: null,
      note: null,
      error: null,
    };
    try {
      this.log(`ESC ${index + 1} を識別します…`);
      const info: DeviceInfo = await client.initFlash(index, timeoutMs);
      result.signature = info.signature;
      result.input = info.input;
      result.interfaceMode = info.interfaceMode;
      result.interfaceModeName = interfaceModeName(info.interfaceMode);

      if (info.signature === 0) {
        result.note = '署名が 0 のため、この ESC は接続されていないと判断しました';
        return result;
      }
      result.connected = true;

      if (!isSilabsMode(info.interfaceMode)) {
        if (info.interfaceMode === 2 || info.interfaceMode === 3) {
          result.firmwareKind = 'atmel';
          result.note =
            'Atmel 系 BLHeli は設定レイアウトが未検証のため、識別のみで設定は読み取りません';
        } else if (info.interfaceMode === 4) {
          result.firmwareKind = 'arm';
          result.note =
            'ARM 系です。AM32 の可能性もありますが、判定を誤ると BLHeli_32（プロプライエタリ）' +
            'を取り違えるリスクがあるため、識別のみで設定は読み取りません';
        } else {
          result.firmwareKind = 'unknown-mode';
          result.note = `インターフェースモード ${info.interfaceMode} は未確認のため、識別のみです`;
        }
        return result;
      }

      // SiLabs 系
      const mcu = SILABS_MCUS.get(info.signature);
      if (!mcu) {
        result.firmwareKind = 'silabs-unknown';
        result.note =
          `署名 0x${info.signature.toString(16).toUpperCase()} は確認済み MCU 表に無いため未確認です。` +
          '設定領域のアドレスが確定できないので、設定は読み取りません';
        return result;
      }
      result.mcu = mcu;
      result.settingsAddress = mcu.eepromAddress;

      // まず BLHeli_S の範囲（0x70 バイト）を読み、NAME で Bluejay を判定する
      const head = await client.readFlash(
        mcu.eepromAddress,
        BLHELI_S_LAYOUT_SIZE,
        timeoutMs,
      );
      const header = parseEscHeader(head);
      result.header = header;

      if (looksLikeBluejayName(header.name)) {
        const full = await client.readFlash(
          mcu.eepromAddress,
          BLUEJAY_LAYOUT_SIZE,
          timeoutMs,
        );
        result.firmwareKind = 'bluejay';
        result.header = parseEscHeader(full);
        result.settingsRaw = full;
        result.settings = parseBluejaySettings(full);
        result.note =
          'NAME フィールドから Bluejay と判定し、レイアウト全体（0xFF バイト）を読み取りました';
      } else {
        result.firmwareKind = 'blheli_s';
        result.settingsRaw = head;
        result.note =
          'NAME フィールドから Bluejay ではないため BLHeli_S 系と推定しました。' +
          'BLHeli_S の詳細項目パースは未対応のため、バージョンと文字列フィールドのみ表示します' +
          '（全値は raw バックアップに含まれます）';
      }
    } catch (err) {
      result.error = errorMessage(err);
    }
    return result;
  }
}
