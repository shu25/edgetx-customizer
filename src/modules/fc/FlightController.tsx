import { useEffect, useRef, useState } from 'react';
import {
  OSD_GRID_SIZES,
  describeTargetCapabilities,
  enabledWarningNames,
  osdItemName,
  osdStatName,
  pidEntryName,
} from '../../core/msp/messages';
import { MspSession, type FcInfo, type FcSetup } from '../../core/msp/session';
import { WebSerialTransport, isWebSerialSupported } from '../../core/msp/webSerial';
import OsdGridPreview from './OsdGridPreview';

type ConnState = 'disconnected' | 'connecting' | 'connected';
type FcTab = 'overview' | 'pid' | 'rates' | 'osd' | 'vtx';

function timestamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return (
    `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}` +
    `-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  );
}

function sanitizeFilePart(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9-_]+/g, '_').replace(/^_+|_+$/g, '');
  return cleaned;
}

function downloadText(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-4 border-b border-zinc-800/60 py-1.5 last:border-b-0">
      <span className="w-44 shrink-0 text-zinc-400">{label}</span>
      <span className="font-mono text-zinc-100">{value}</span>
    </div>
  );
}

function ReadOnlyBadge() {
  return (
    <span className="rounded border border-amber-800 bg-amber-950/50 px-2 py-0.5 text-xs font-semibold text-amber-300">
      読み取り専用
    </span>
  );
}

function SectionError({ message }: { message: string }) {
  return (
    <p className="rounded border border-red-900 bg-red-950/40 px-3 py-2 text-sm text-red-300">
      このセクションの取得に失敗しました: {message}
    </p>
  );
}

const thClass = 'px-2 py-1 text-left font-normal text-zinc-400';
const tdClass = 'px-2 py-1 font-mono text-zinc-100';

export default function FlightController() {
  const supported = isWebSerialSupported();
  const [conn, setConn] = useState<ConnState>('disconnected');
  const [info, setInfo] = useState<FcInfo | null>(null);
  const [setup, setSetup] = useState<FcSetup | null>(null);
  const [tab, setTab] = useState<FcTab>('overview');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [backupResult, setBackupResult] = useState('');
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

  async function handleConnect() {
    setError('');
    setBackupResult('');
    setConn('connecting');
    try {
      const transport = await WebSerialTransport.connect(115200);
      const session = new MspSession(transport);
      session.onLog = (line) => appendLog(`${line}\n`);
      session.onCliText = (text) => appendLog(text);
      sessionRef.current = session;
      setConn('connected');
      appendLog('接続しました。FC 情報を読み取ります…\n');
      setBusy(true);
      try {
        const fcInfo = await session.readInfo();
        setInfo(fcInfo);
        setSetup(await session.readSetup(fcInfo.apiVersion));
      } finally {
        setBusy(false);
      }
    } catch (e) {
      setConn('disconnected');
      sessionRef.current = null;
      setError(`接続に失敗しました: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async function handleRefresh() {
    const session = sessionRef.current;
    if (!session) return;
    setError('');
    setBusy(true);
    try {
      const fcInfo = await session.readInfo();
      setInfo(fcInfo);
      setSetup(await session.readSetup(fcInfo.apiVersion));
    } catch (e) {
      setError(`情報の読み取りに失敗しました: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleBackup() {
    const session = sessionRef.current;
    if (!session) return;
    setError('');
    setBackupResult('');
    setBusy(true);
    try {
      appendLog('CLI で diff all を取得します…\n');
      const text = await session.backupDiffAll();
      const craft = sanitizeFilePart(info?.craftName ?? '');
      const name = craft
        ? `betaflight-backup-${craft}-${timestamp()}.txt`
        : `betaflight-backup-${timestamp()}.txt`;
      downloadText(name, text);
      const lines = text === '' ? 0 : text.split('\n').length - 1;
      setBackupResult(
        `${name} を保存しました（${new TextEncoder().encode(text).length} バイト / ${lines} 行）。` +
          'このファイルが設定の完全バックアップです（リストア機能は未実装）。',
      );
    } catch (e) {
      setError(`バックアップに失敗しました: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleDisconnect() {
    setBusy(true);
    try {
      await sessionRef.current?.close();
    } finally {
      sessionRef.current = null;
      setConn('disconnected');
      setInfo(null);
      setSetup(null);
      setBackupResult('');
      setBusy(false);
      appendLog('切断しました。\n');
    }
  }

  const capabilities = info ? describeTargetCapabilities(info.board.targetCapabilities) : [];

  // OSD / VTX パネル用の派生値
  const osd = setup?.osd ?? null;
  const osdProfile = osd
    ? Math.min(osd.selectedProfile ?? 0, Math.max(0, (osd.profileCount ?? 1) - 1))
    : 0;
  const osdGrid = osd ? (OSD_GRID_SIZES[osd.videoSystem ?? 1] ?? OSD_GRID_SIZES[1]) : null;
  const osdVisibleItems = osd
    ? osd.items.filter((it) => it.visibleInProfiles[osdProfile] ?? it.visibleInProfiles[0])
    : [];
  const vtxBandEntry = setup?.vtx ? setup.vtxBands[setup.vtx.band] : undefined;
  const vtxPowerEntry = setup?.vtx ? setup.vtxPowerLevels[setup.vtx.power] : undefined;

  return (
    <section>
      <h2 className="text-base font-semibold">FC (Betaflight)</h2>
      <p className="mt-2 max-w-3xl text-sm text-amber-300">
        このモジュールは<strong>読み取り専用</strong>です。FC への設定書き込み（SET 系コマンド、
        EEPROM 書き込み、モーター系コマンド）は行いません。実行するのは識別情報と
        PID / Rates / OSD / VTX 設定の取得、および CLI{' '}
        <code className="font-mono">diff all</code> による完全バックアップの取得だけです。
      </p>

      {!supported && (
        <p className="mt-4 max-w-3xl rounded border border-red-900 bg-red-950/40 px-3 py-2 text-sm text-red-300">
          このブラウザでは WebSerial が利用できません。FC 接続には Chromium 系ブラウザ
          （Chrome / Edge 等）と HTTPS または localhost が必要です。
        </p>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {conn === 'disconnected' ? (
          <button
            onClick={() => void handleConnect()}
            disabled={!supported}
            className="rounded bg-sky-700 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-600 disabled:cursor-not-allowed disabled:bg-zinc-700 disabled:text-zinc-400"
          >
            FC に接続
          </button>
        ) : (
          <>
            <button
              onClick={() => void handleRefresh()}
              disabled={busy || conn !== 'connected'}
              className="rounded bg-zinc-700 px-4 py-2 text-sm text-white hover:bg-zinc-600 disabled:cursor-not-allowed disabled:opacity-50"
            >
              情報を再読み取り
            </button>
            <button
              onClick={() => void handleBackup()}
              disabled={busy || conn !== 'connected'}
              className="rounded bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-600 disabled:cursor-not-allowed disabled:opacity-50"
            >
              完全バックアップを取得 (diff all)
            </button>
            <button
              onClick={() => void handleDisconnect()}
              disabled={busy}
              className="rounded bg-zinc-800 px-4 py-2 text-sm text-zinc-200 hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              切断
            </button>
          </>
        )}
        <span className="text-sm text-zinc-400">
          状態:{' '}
          {conn === 'disconnected' ? '未接続' : conn === 'connecting' ? '接続中…' : '接続済み'}
          {busy && conn === 'connected' ? '（処理中…）' : ''}
        </span>
      </div>

      {error && <p role="alert" className="mt-3 text-sm text-red-400">{error}</p>}
      {backupResult && <p className="mt-3 text-sm text-emerald-300">{backupResult}</p>}

      {info && (
        <div className="mt-5 flex flex-wrap gap-1 border-b border-zinc-800">
          {(
            [
              ['overview', '概要'],
              ['pid', 'PID'],
              ['rates', 'Rates'],
              ['osd', 'OSD'],
              ['vtx', 'VTX'],
            ] as [FcTab, string][]
          ).map(([key, label]) => (
            <button
              key={key}
              onClick={() => setTab(key)}
              className={
                tab === key
                  ? 'rounded-t bg-zinc-800 px-4 py-1.5 text-sm font-semibold text-white'
                  : 'rounded-t px-4 py-1.5 text-sm text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200'
              }
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {info && tab === 'overview' && (
        <div className="mt-4 max-w-3xl rounded border border-zinc-800 bg-zinc-900/40 px-4 py-2 text-sm">
          <InfoRow label="FC バリアント" value={info.variant} />
          <InfoRow label="FC バージョン" value={info.fcVersion} />
          <InfoRow label="MSP API バージョン" value={info.apiVersion.text} />
          <InfoRow label="機体名 (Craft name)" value={info.craftName || '（未設定）'} />
          <InfoRow label="ボード識別子" value={info.board.boardIdentifier} />
          <InfoRow label="ボード名" value={info.board.boardName || '—'} />
          <InfoRow label="ターゲット名" value={info.board.targetName || '—'} />
          <InfoRow label="メーカー ID" value={info.board.manufacturerId || '—'} />
          <InfoRow label="ボードバージョン" value={String(info.board.boardVersion)} />
          <InfoRow
            label="ボードタイプ"
            value={
              info.board.boardType === 0
                ? '0 (FC)'
                : info.board.boardType === 2
                  ? '2 (FC / MAX7456 OSD 内蔵)'
                  : String(info.board.boardType)
            }
          />
          <InfoRow
            label="ターゲット機能"
            value={capabilities.length > 0 ? capabilities.join(', ') : 'なし'}
          />
          <InfoRow label="MCU タイプ ID" value={String(info.board.mcuTypeId)} />
          {info.board.sampleRateHz !== undefined && (
            <InfoRow label="サンプルレート" value={`${info.board.sampleRateHz} Hz`} />
          )}
          {info.board.configurationProblems !== undefined && (
            <InfoRow
              label="設定の問題フラグ"
              value={
                info.board.configurationProblems === 0
                  ? 'なし'
                  : `0x${info.board.configurationProblems.toString(16)}`
              }
            />
          )}
          <InfoRow label="サイクルタイム" value={`${info.status.cycleTime} µs`} />
          <InfoRow label="I2C エラー" value={String(info.status.i2cError)} />
          {info.status.cpuLoad !== undefined && (
            <InfoRow label="CPU 負荷" value={`${info.status.cpuLoad} %`} />
          )}
          {info.status.cpuTemp !== undefined && info.status.cpuTemp !== 0 && (
            <InfoRow label="CPU 温度" value={`${info.status.cpuTemp} °C`} />
          )}
          <InfoRow label="PID プロファイル" value={String(info.status.profile + 1)} />
          {info.status.armingDisableFlags !== undefined && (
            <InfoRow
              label="アーム不可フラグ"
              value={
                info.status.armingDisableFlags === 0
                  ? 'なし'
                  : `0x${info.status.armingDisableFlags.toString(16)}`
              }
            />
          )}
        </div>
      )}

      {info && tab === 'pid' && (
        <div className="mt-4 max-w-3xl text-sm">
          <div className="flex items-center gap-2">
            <h3 className="font-semibold text-zinc-200">
              PID（現在の PID プロファイル {info.status.profile + 1}）
            </h3>
            <ReadOnlyBadge />
          </div>
          <div className="mt-2">
            {setup?.errors.pid ? (
              <SectionError message={setup.errors.pid} />
            ) : setup?.pid ? (
              <table className="w-full border-collapse">
                <thead>
                  <tr className="border-b border-zinc-800">
                    <th className={thClass}>項目</th>
                    <th className={thClass}>P</th>
                    <th className={thClass}>I</th>
                    <th className={thClass}>D</th>
                  </tr>
                </thead>
                <tbody>
                  {setup.pid.map((entry) => (
                    <tr key={entry.index} className="border-b border-zinc-800/60">
                      <td className="px-2 py-1 text-zinc-300">
                        {pidEntryName(entry.index, setup.pidNames)}
                      </td>
                      <td className={tdClass}>{entry.p}</td>
                      <td className={tdClass}>{entry.i}</td>
                      <td className={tdClass}>{entry.d}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="text-zinc-400">未取得です。</p>
            )}
          </div>
          <p className="mt-2 text-xs text-zinc-500">
            項目名は FC が返す MSP_PIDNAMES の順序に従います（取れない場合は先頭 3 軸のみ
            ROLL / PITCH / YAW と表示）。項目数はファームウェア世代で異なります
            （現行 Betaflight は 5 項目: ROLL / PITCH / YAW / LEVEL / MAG）。
          </p>
        </div>
      )}

      {info && tab === 'rates' && (
        <div className="mt-4 max-w-3xl text-sm">
          <div className="flex items-center gap-2">
            <h3 className="font-semibold text-zinc-200">
              Rates（現在のレートプロファイル
              {info.status.rateProfile !== undefined ? ` ${info.status.rateProfile + 1}` : ''}）
            </h3>
            <ReadOnlyBadge />
          </div>
          <div className="mt-2">
            {setup?.errors.rcTuning ? (
              <SectionError message={setup.errors.rcTuning} />
            ) : setup?.rcTuning && !setup.rcTuning.supported ? (
              <p className="rounded border border-amber-800 bg-amber-950/40 px-3 py-2 text-amber-200">
                この FC の MSP API バージョン（{info.apiVersion.text}）の RC_TUNING
                レイアウトは未検証のため、解釈せず未対応としています（生ペイロード{' '}
                {setup.rcTuning.rawLength} バイト）。対応検証済みは API 1.41 以降です。
              </p>
            ) : setup?.rcTuning ? (
              <>
                <table className="w-full border-collapse">
                  <thead>
                    <tr className="border-b border-zinc-800">
                      <th className={thClass}>軸</th>
                      <th className={thClass}>RC Rate</th>
                      <th className={thClass}>RC Expo</th>
                      <th className={thClass}>Rate（生値）</th>
                      {setup.rcTuning.rateLimits && <th className={thClass}>Rate Limit (deg/s)</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {(['ROLL', 'PITCH', 'YAW'] as const).map((axis, i) => (
                      <tr key={axis} className="border-b border-zinc-800/60">
                        <td className="px-2 py-1 text-zinc-300">{axis}</td>
                        <td className={tdClass}>{setup.rcTuning!.rcRates![i].toFixed(2)}</td>
                        <td className={tdClass}>{setup.rcTuning!.rcExpos![i].toFixed(2)}</td>
                        <td className={tdClass}>{setup.rcTuning!.rates![i]}</td>
                        {setup.rcTuning!.rateLimits && (
                          <td className={tdClass}>
                            {setup.rcTuning!.rateLimits[i] === 0
                              ? '制限なし'
                              : setup.rcTuning!.rateLimits[i]}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div className="mt-3 rounded border border-zinc-800 bg-zinc-900/40 px-4 py-2">
                  {setup.rcTuning.ratesType && (
                    <InfoRow label="レートタイプ" value={setup.rcTuning.ratesType} />
                  )}
                  <InfoRow label="スロットル中央" value={setup.rcTuning.thrMid!.toFixed(2)} />
                  <InfoRow label="スロットル Expo" value={setup.rcTuning.thrExpo!.toFixed(2)} />
                  {setup.rcTuning.throttleHover !== undefined && (
                    <InfoRow
                      label="スロットルホバー (API 1.47+)"
                      value={setup.rcTuning.throttleHover.toFixed(2)}
                    />
                  )}
                  {setup.rcTuning.throttleLimitType && (
                    <InfoRow
                      label="スロットル制限"
                      value={`${setup.rcTuning.throttleLimitType}${
                        setup.rcTuning.throttleLimitType !== 'OFF'
                          ? ` (${setup.rcTuning.throttleLimitPercent}%)`
                          : ''
                      }`}
                    />
                  )}
                  {setup.rcTuning.dynThrPid !== undefined && (
                    <InfoRow
                      label="ダイナミック スロットル PID (API < 1.45)"
                      value={setup.rcTuning.dynThrPid.toFixed(2)}
                    />
                  )}
                  {setup.rcTuning.dynThrBreakpoint !== undefined && (
                    <InfoRow
                      label="TPA ブレークポイント (API < 1.45)"
                      value={String(setup.rcTuning.dynThrBreakpoint)}
                    />
                  )}
                </div>
              </>
            ) : (
              <p className="text-zinc-400">未取得です。</p>
            )}
          </div>
          <p className="mt-2 text-xs text-zinc-500">
            RC Rate / RC Expo は FC の保存値（/100）をそのまま表示しています。
            最大レート (deg/s) への換算表示は未実装です。TPA は API 1.45 以降
            PID プロファイル側の設定になりました（この応答には含まれません）。
          </p>
        </div>
      )}

      {info && tab === 'osd' && (
        <div className="mt-4 max-w-4xl text-sm">
          <div className="flex items-center gap-2">
            <h3 className="font-semibold text-zinc-200">OSD</h3>
            <ReadOnlyBadge />
          </div>
          <div className="mt-2">
            {setup?.errors.osd ? (
              <SectionError message={setup.errors.osd} />
            ) : osd ? (
              <>
                <div className="max-w-3xl rounded border border-zinc-800 bg-zinc-900/40 px-4 py-2">
                  <InfoRow
                    label="OSD ハードウェア"
                    value={[
                      osd.max7456Hardware ? 'MAX7456' : null,
                      osd.frskyOsdHardware ? 'FrSkyOSD' : null,
                      osd.mspDevice ? 'MSP デバイス' : null,
                      osd.deviceDetected ? '検出済み' : null,
                    ]
                      .filter(Boolean)
                      .join(', ') || 'なし'}
                  />
                  <InfoRow label="OSD 機能" value={osd.osdFeature ? '有効' : '無効 / 非搭載'} />
                  {osd.videoSystemName && <InfoRow label="ビデオ方式" value={osd.videoSystemName} />}
                  {osd.unitsName && <InfoRow label="単位系" value={osd.unitsName} />}
                  {osd.rssiAlarm !== undefined && (
                    <InfoRow label="RSSI アラーム" value={String(osd.rssiAlarm)} />
                  )}
                  {osd.capAlarm !== undefined && (
                    <InfoRow label="容量アラーム" value={`${osd.capAlarm} mAh`} />
                  )}
                  {osd.altAlarm !== undefined && (
                    <InfoRow label="高度アラーム" value={`${osd.altAlarm} m`} />
                  )}
                  {osd.linkQualityAlarm !== undefined && (
                    <InfoRow label="リンク品質アラーム" value={String(osd.linkQualityAlarm)} />
                  )}
                  {osd.rssiDbmAlarm !== undefined && (
                    <InfoRow label="RSSI dBm アラーム" value={`${osd.rssiDbmAlarm} dBm`} />
                  )}
                  {osd.profileCount !== undefined && (
                    <InfoRow
                      label="OSD プロファイル"
                      value={`${osd.profileCount} 個 / 選択中 ${osdProfile + 1}`}
                    />
                  )}
                  {osd.cameraFrameWidth !== undefined && (
                    <InfoRow
                      label="カメラフレーム"
                      value={`${osd.cameraFrameWidth} × ${osd.cameraFrameHeight}`}
                    />
                  )}
                  {osd.timers.map((timer, i) => (
                    <InfoRow
                      key={i}
                      label={`タイマ ${i + 1}`}
                      value={`${timer.sourceName} / 精度 ${timer.precisionName} / アラーム ${timer.alarm} 分`}
                    />
                  ))}
                  <InfoRow
                    label="有効な警告"
                    value={enabledWarningNames(osd.enabledWarnings).join(', ') || 'なし'}
                  />
                  <InfoRow
                    label="有効な統計項目"
                    value={
                      osd.statStates
                        .map((state, i) => (state !== 0 ? osdStatName(i) : null))
                        .filter(Boolean)
                        .join(', ') || 'なし'
                    }
                  />
                </div>

                {osdGrid && (
                  <div className="mt-4">
                    <h4 className="text-sm font-semibold text-zinc-300">
                      要素配置プレビュー（プロファイル {osdProfile + 1} で表示される要素）
                    </h4>
                    <div className="mt-2 max-w-3xl">
                      <OsdGridPreview
                        cols={osdGrid.cols}
                        rows={osdGrid.rows}
                        items={osdVisibleItems.map((it) => ({
                          name: osdItemName(it.index),
                          x: it.x,
                          y: it.y,
                        }))}
                      />
                    </div>
                    <p className="mt-1 max-w-3xl text-xs text-zinc-500">
                      グリッドは {osdGrid.cols} 列 × {osdGrid.rows} 行
                      {osd.videoSystem === 0
                        ? '（ビデオ方式が AUTO のため PAL グリッドで表示しています）'
                        : ''}
                      。座標は FC の設定値そのままの可視化で、実際の描画位置・見た目の
                      再現ではありません。画面中央固定の要素（クロスヘア等）も設定座標に
                      表示される場合があります。
                    </p>
                  </div>
                )}

                <div className="mt-4 overflow-x-auto">
                  <table className="w-full border-collapse">
                    <thead>
                      <tr className="border-b border-zinc-800">
                        <th className={thClass}>#</th>
                        <th className={thClass}>要素</th>
                        <th className={thClass}>表示（選択中プロファイル）</th>
                        <th className={thClass}>X</th>
                        <th className={thClass}>Y</th>
                        <th className={thClass}>Variant</th>
                      </tr>
                    </thead>
                    <tbody>
                      {osd.items.map((item) => (
                        <tr key={item.index} className="border-b border-zinc-800/60">
                          <td className={tdClass}>{item.index}</td>
                          <td className="px-2 py-1 text-zinc-300">{osdItemName(item.index)}</td>
                          <td className={tdClass}>
                            {item.visibleInProfiles[osdProfile] ?? item.visibleInProfiles[0]
                              ? '表示'
                              : '非表示'}
                          </td>
                          <td className={tdClass}>{item.x}</td>
                          <td className={tdClass}>{item.y}</td>
                          <td className={tdClass}>{item.variant}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="mt-2 text-xs text-zinc-500">
                  要素名の出典: Betaflight ファームウェア osd/osd.h の osd_items_e（4.5.1、
                  80 項目）。ファームウェア世代により項目の並びが変わる場合があり、
                  表の範囲外は #n と表示します。
                </p>
              </>
            ) : (
              <p className="text-zinc-400">未取得です。</p>
            )}
          </div>
        </div>
      )}

      {info && tab === 'vtx' && (
        <div className="mt-4 max-w-3xl text-sm">
          <div className="flex items-center gap-2">
            <h3 className="font-semibold text-zinc-200">VTX</h3>
            <ReadOnlyBadge />
          </div>
          <div className="mt-2">
            {setup?.errors.vtx ? (
              <SectionError message={setup.errors.vtx} />
            ) : setup?.vtx ? (
              <>
                <div className="rounded border border-zinc-800 bg-zinc-900/40 px-4 py-2">
                  <InfoRow label="デバイスタイプ" value={setup.vtx.deviceTypeName} />
                  <InfoRow label="デバイス準備完了" value={setup.vtx.deviceReady ? 'はい' : 'いいえ'} />
                  <InfoRow
                    label="バンド"
                    value={
                      vtxBandEntry
                        ? `${setup.vtx.band}（${vtxBandEntry.letter} / ${vtxBandEntry.name}）`
                        : String(setup.vtx.band)
                    }
                  />
                  <InfoRow
                    label="チャンネル"
                    value={
                      vtxBandEntry && vtxBandEntry.frequencies[setup.vtx.channel] !== undefined
                        ? `${setup.vtx.channel}（${vtxBandEntry.frequencies[setup.vtx.channel]} MHz）`
                        : String(setup.vtx.channel)
                    }
                  />
                  <InfoRow label="周波数" value={`${setup.vtx.frequency} MHz`} />
                  <InfoRow
                    label="パワー"
                    value={
                      vtxPowerEntry
                        ? `レベル ${setup.vtx.power}（${vtxPowerEntry.label} / ${vtxPowerEntry.valueMw} mW）`
                        : `レベル ${setup.vtx.power}`
                    }
                  />
                  <InfoRow label="ピットモード" value={setup.vtx.pitMode ? 'ON' : 'OFF'} />
                  {setup.vtx.pitModeFrequency !== undefined && (
                    <InfoRow label="ピットモード周波数" value={`${setup.vtx.pitModeFrequency} MHz`} />
                  )}
                  <InfoRow
                    label="ディスアーム時低出力"
                    value={setup.vtx.lowPowerDisarm === 0 ? 'OFF' : `ON (${setup.vtx.lowPowerDisarm})`}
                  />
                  <InfoRow
                    label="VTX テーブル"
                    value={
                      setup.vtx.tableAvailable
                        ? `あり（バンド ${setup.vtx.tableBands} / チャンネル ${setup.vtx.tableChannels} / パワーレベル ${setup.vtx.tablePowerLevels}）`
                        : 'なし'
                    }
                  />
                </div>
                <p className="mt-2 text-xs text-zinc-500">
                  バンド / チャンネル / パワーは FC の保存値（0 起点）です。
                </p>
                {setup.errors.vtxTable && (
                  <div className="mt-3">
                    <SectionError message={`VTX テーブルの一部: ${setup.errors.vtxTable}`} />
                  </div>
                )}
                {setup.vtxBands.length > 0 && (
                  <table className="mt-3 w-full border-collapse">
                    <thead>
                      <tr className="border-b border-zinc-800">
                        <th className={thClass}>バンド</th>
                        <th className={thClass}>名前</th>
                        <th className={thClass}>工場出荷</th>
                        <th className={thClass}>チャンネル周波数 (MHz)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {setup.vtxBands.map((band) => (
                        <tr key={band.band} className="border-b border-zinc-800/60">
                          <td className={tdClass}>{band.letter}</td>
                          <td className="px-2 py-1 text-zinc-300">{band.name}</td>
                          <td className={tdClass}>{band.isFactoryBand ? 'はい' : 'いいえ'}</td>
                          <td className={tdClass}>{band.frequencies.join(', ')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {setup.vtxPowerLevels.length > 0 && (
                  <table className="mt-3 w-full border-collapse">
                    <thead>
                      <tr className="border-b border-zinc-800">
                        <th className={thClass}>レベル</th>
                        <th className={thClass}>ラベル</th>
                        <th className={thClass}>出力 (mW)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {setup.vtxPowerLevels.map((level) => (
                        <tr key={level.level} className="border-b border-zinc-800/60">
                          <td className={tdClass}>{level.level - 1}</td>
                          <td className="px-2 py-1 text-zinc-300">{level.label}</td>
                          <td className={tdClass}>{level.valueMw}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </>
            ) : (
              <p className="text-zinc-400">未取得です。</p>
            )}
          </div>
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
