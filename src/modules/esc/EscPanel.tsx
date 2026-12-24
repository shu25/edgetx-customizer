import { useEffect, useRef, useState } from 'react';
import { FIRMWARE_KIND_LABELS } from '../../core/esc/identify';
import {
  EscInspector,
  type EscInspection,
  type EscInspectOutcome,
} from '../../core/esc/session';
import { MspSession } from '../../core/msp/session';
import { WebSerialTransport, isWebSerialSupported } from '../../core/msp/webSerial';

type ConnState = 'disconnected' | 'connecting' | 'inspecting' | 'done';

function timestamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return (
    `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}` +
    `-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  );
}

function downloadBytes(name: string, bytes: Uint8Array) {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  const url = URL.createObjectURL(new Blob([copy.buffer], { type: 'application/octet-stream' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

function downloadText(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

function hex(value: number, width = 4): string {
  return `0x${value.toString(16).toUpperCase().padStart(width, '0')}`;
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-4 border-b border-zinc-800/60 py-1.5 last:border-b-0">
      <span className="w-44 shrink-0 text-zinc-400">{label}</span>
      <span className="font-mono text-zinc-100">{value}</span>
    </div>
  );
}

const thClass = 'px-2 py-1 text-left font-normal text-zinc-400';
const tdClass = 'px-2 py-1 font-mono text-zinc-100';

function EscCard({
  esc,
  onDownloadRaw,
  onDownloadJson,
}: {
  esc: EscInspection;
  onDownloadRaw: (esc: EscInspection) => void;
  onDownloadJson: (esc: EscInspection) => void;
}) {
  return (
    <div className="rounded border border-zinc-800 bg-zinc-900/40 px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="font-semibold text-zinc-100">ESC {esc.index + 1}</h4>
        {esc.connected ? (
          <span className="rounded bg-emerald-950 px-2 py-0.5 text-xs font-semibold text-emerald-300">
            接続あり
          </span>
        ) : (
          <span className="rounded bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
            未接続 / 応答なし
          </span>
        )}
        {esc.firmwareKind && (
          <span className="rounded bg-sky-950 px-2 py-0.5 text-xs font-semibold text-sky-300">
            {FIRMWARE_KIND_LABELS[esc.firmwareKind]}
          </span>
        )}
      </div>

      {esc.error && <p className="mt-2 text-red-300">識別エラー: {esc.error}</p>}

      <div className="mt-1">
        {esc.signature !== null && (
          <InfoRow
            label="デバイス署名"
            value={
              esc.mcu
                ? `${hex(esc.signature)}（${esc.mcu.name}）`
                : `${hex(esc.signature)}（未確認）`
            }
          />
        )}
        {esc.interfaceModeName && (
          <InfoRow label="インターフェースモード" value={esc.interfaceModeName} />
        )}
        {esc.input !== null && <InfoRow label="ブートローダ input" value={String(esc.input)} />}
        {esc.mcu && (
          <>
            <InfoRow
              label="フラッシュ容量 / ページ"
              value={`${esc.mcu.flashSize} バイト / ${esc.mcu.pageSize} バイト`}
            />
            <InfoRow label="設定アドレス" value={hex(esc.mcu.eepromAddress)} />
          </>
        )}
        {esc.header && (
          <>
            <InfoRow label="FW バージョン" value={esc.header.version} />
            <InfoRow label="レイアウト リビジョン" value={String(esc.header.layoutRevision)} />
            <InfoRow label="ファームウェア名" value={esc.header.name || '（空）'} />
            <InfoRow label="ESC レイアウト" value={esc.header.layoutName || '（空）'} />
            <InfoRow label="MCU 文字列" value={esc.header.mcuString || '（空）'} />
          </>
        )}
      </div>

      {esc.note && <p className="mt-2 text-xs leading-relaxed text-zinc-400">{esc.note}</p>}

      {esc.settings && (
        <table className="mt-3 w-full border-collapse">
          <thead>
            <tr className="border-b border-zinc-800">
              <th className={thClass}>設定項目</th>
              <th className={thClass}>値</th>
              <th className={thClass}>生値</th>
            </tr>
          </thead>
          <tbody>
            {esc.settings.map((s) => (
              <tr key={s.key} className="border-b border-zinc-800/60">
                <td className="px-2 py-1 text-zinc-300">
                  {s.label}
                  <span className="ml-2 font-mono text-xs text-zinc-500">{s.key}</span>
                </td>
                <td className={tdClass}>{s.display}</td>
                <td className={tdClass}>{s.raw === null ? '—' : s.raw}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {(esc.settingsRaw || esc.settings) && (
        <div className="mt-3 flex flex-wrap gap-2">
          {esc.settingsRaw && (
            <button
              onClick={() => onDownloadRaw(esc)}
              className="rounded bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-600"
            >
              設定バックアップ (raw .bin)
            </button>
          )}
          {esc.settings && (
            <button
              onClick={() => onDownloadJson(esc)}
              className="rounded bg-zinc-700 px-3 py-1.5 text-xs text-white hover:bg-zinc-600"
            >
              パース結果 (.json)
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export default function EscPanel() {
  const supported = isWebSerialSupported();
  const [conn, setConn] = useState<ConnState>('disconnected');
  const [outcome, setOutcome] = useState<EscInspectOutcome | null>(null);
  const [error, setError] = useState('');
  const [log, setLog] = useState('');
  const sessionRef = useRef<MspSession | null>(null);
  const logRef = useRef<HTMLPreElement>(null);

  function appendLog(text: string) {
    setLog((prev) => (prev + text).slice(-20000));
  }

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [log]);

  // アンマウント時に接続を閉じる
  useEffect(() => {
    return () => {
      void sessionRef.current?.close();
      sessionRef.current = null;
    };
  }, []);

  async function handleInspect() {
    setError('');
    setOutcome(null);
    setConn('connecting');
    try {
      const transport = await WebSerialTransport.connect(115200);
      const session = new MspSession(transport);
      session.onLog = (line) => appendLog(`${line}\n`);
      sessionRef.current = session;
      setConn('inspecting');
      appendLog('接続しました。パススルーで ESC を識別します…\n');
      const inspector = new EscInspector(session);
      inspector.onLog = (line) => appendLog(`${line}\n`);
      const result = await inspector.inspect();
      setOutcome(result);
      if (result.error) setError(`識別手順が失敗しました: ${result.error}`);
      setConn('done');
    } catch (e) {
      setConn('disconnected');
      sessionRef.current = null;
      setError(`接続に失敗しました: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async function handleDisconnect() {
    try {
      await sessionRef.current?.close();
    } finally {
      sessionRef.current = null;
      setConn('disconnected');
      appendLog('切断しました。\n');
    }
  }

  function handleDownloadRaw(esc: EscInspection) {
    if (!esc.settingsRaw) return;
    downloadBytes(
      `esc${esc.index + 1}-settings-${timestamp()}.bin`,
      esc.settingsRaw,
    );
  }

  function handleDownloadJson(esc: EscInspection) {
    const data = {
      esc: esc.index + 1,
      signature:
        esc.signature !== null ? hex(esc.signature) : null,
      mcu: esc.mcu?.name ?? null,
      interfaceMode: esc.interfaceModeName,
      firmware: esc.firmwareKind,
      header: esc.header,
      settingsAddress:
        esc.settingsAddress !== null ? hex(esc.settingsAddress) : null,
      settings: esc.settings,
      note: esc.note,
    };
    downloadText(
      `esc${esc.index + 1}-settings-${timestamp()}.json`,
      JSON.stringify(data, null, 2),
    );
  }

  const busy = conn === 'connecting' || conn === 'inspecting';

  return (
    <section>
      <h2 className="text-base font-semibold">ESC</h2>
      <p className="mt-2 max-w-3xl text-sm text-zinc-300">
        FC 経由の BLHeli 4way パススルーで ESC を識別し、設定を読み取って
        バックアップします。このセクションは FC セクションとは別に、
        専用の接続を開きます（同じポートを同時に開くことはできません）。
      </p>

      <div className="mt-3 max-w-3xl rounded border border-red-900 bg-red-950/40 px-4 py-3 text-sm text-red-200">
        <p className="font-semibold">安全のための注意（作業前に必ず確認）</p>
        <ul className="mt-1 list-disc space-y-1 pl-5">
          <li>
            <strong>プロペラは必ず外してください。</strong>
            バッテリーを接続した状態で FC / ESC を扱う場合は特に注意してください。
          </li>
          <li>
            このモジュールは<strong>読み取り専用</strong>です。設定の書き込み・
            ファームウェア書き込みの機能は無く、書き込み系コマンドは
            実装自体に含まれていません。
          </li>
          <li>
            パススルー中は FC の通常機能が止まります。終了後は MSP 通信が
            復帰したかを確認し、結果に表示します。
          </li>
          <li>
            ARM 系 ESC は AM32 と BLHeli_32（プロプライエタリ）の誤認を避けるため
            識別のみとし、設定は読み取りません。
          </li>
        </ul>
      </div>

      {!supported && (
        <p className="mt-4 max-w-3xl rounded border border-red-900 bg-red-950/40 px-3 py-2 text-sm text-red-300">
          このブラウザでは WebSerial が利用できません。ESC 接続には Chromium 系ブラウザ
          （Chrome / Edge 等）と HTTPS または localhost が必要です。
        </p>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {conn === 'disconnected' || conn === 'done' ? (
          <button
            onClick={() => void handleInspect()}
            disabled={!supported}
            className="rounded bg-sky-700 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-600 disabled:cursor-not-allowed disabled:bg-zinc-700 disabled:text-zinc-400"
          >
            {conn === 'done' ? '再接続して識別' : 'FC に接続して ESC を識別'}
          </button>
        ) : null}
        {conn !== 'disconnected' && (
          <button
            onClick={() => void handleDisconnect()}
            disabled={busy}
            className="rounded bg-zinc-800 px-4 py-2 text-sm text-zinc-200 hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            切断
          </button>
        )}
        <span className="text-sm text-zinc-400">
          状態:{' '}
          {conn === 'disconnected'
            ? '未接続'
            : conn === 'connecting'
              ? '接続中…'
              : conn === 'inspecting'
                ? '識別中…'
                : '識別完了（接続中）'}
        </span>
      </div>

      {error && <p role="alert" className="mt-3 text-sm text-red-400">{error}</p>}

      {outcome && (
        <div className="mt-5 max-w-3xl space-y-3">
          <div className="rounded border border-zinc-800 bg-zinc-900/40 px-4 py-2 text-sm">
            <InfoRow
              label="4way インターフェース"
              value={outcome.interfaceName ?? '（取得失敗）'}
            />
            <InfoRow
              label="プロトコルバージョン"
              value={
                outcome.protocolVersion !== null
                  ? String(outcome.protocolVersion)
                  : '（取得失敗）'
              }
            />
            <InfoRow
              label="インターフェースバージョン"
              value={
                outcome.interfaceVersion
                  ? `${outcome.interfaceVersion.hi}.${outcome.interfaceVersion.lo}`
                  : '（取得失敗）'
              }
            />
            <InfoRow label="FC が報告した ESC 数" value={String(outcome.escCount)} />
            <InfoRow
              label="パススルー終了 (InterfaceExit)"
              value={outcome.exitAcknowledged ? 'ACK 応答あり' : '応答なし（タイムアウト）'}
            />
            <InfoRow
              label="MSP 復帰確認"
              value={
                outcome.mspRestored
                  ? '復帰を確認'
                  : '確認できず（FC の再接続が必要な場合があります）'
              }
            />
          </div>

          {outcome.escs.map((esc) => (
            <EscCard
              key={esc.index}
              esc={esc}
              onDownloadRaw={handleDownloadRaw}
              onDownloadJson={handleDownloadJson}
            />
          ))}
        </div>
      )}

      <h3 className="mt-6 text-sm font-semibold text-zinc-300">セッションログ</h3>
      <pre
        ref={logRef}
        className="mt-2 h-56 overflow-auto whitespace-pre-wrap rounded border border-zinc-800 bg-black/50 p-3 font-mono text-xs text-zinc-300"
      >
        {log || '（まだログがありません）'}
      </pre>
    </section>
  );
}
