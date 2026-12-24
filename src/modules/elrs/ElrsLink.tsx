import { useEffect, useMemo, useRef, useState } from 'react';
import { uidFromBindingPhrase } from '../../core/elrs/md5';
import {
  locateElrsOptions,
  patchElrsOptions,
  type ElrsOptionEdits,
  type ElrsPatchResult,
} from '../../core/elrs/optionsPatch';
import {
  ARTIFACTORY_INDEX_URL,
  extractElrsBin,
  listElrsBinsInZip,
  looksLikeZip,
  type ElrsZipEntry,
} from '../../core/elrs/source';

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

function fmtVal(v: unknown): string {
  if (v === undefined) return '（なし）';
  if (Array.isArray(v)) return `[${v.join(', ')}]`;
  return String(v);
}

function slugify(phrase: string): string {
  const s = phrase
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  return s || 'custom';
}

/** 空欄なら undefined、それ以外は整数として解釈する（失敗時は例外）。 */
function parseOptInt(label: string, s: string): number | undefined {
  const t = s.trim();
  if (t === '') return undefined;
  const n = Number(t);
  if (!Number.isInteger(n)) throw new Error(`${label} は整数で入力してください`);
  return n;
}

interface LoadedBin {
  bytes: Uint8Array;
  name: string;
  /** ZIP から取り込んだ場合のみ分かる地域（= 規制ドメイン）。 */
  region: string | null;
}

export default function ElrsLink() {
  const [bin, setBin] = useState<LoadedBin | null>(null);
  const [zipBytes, setZipBytes] = useState<Uint8Array | null>(null);
  const [zipEntries, setZipEntries] = useState<ElrsZipEntry[]>([]);
  const [zipName, setZipName] = useState('');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState<ElrsPatchResult | null>(null);
  const [outName, setOutName] = useState('');

  // フォーム（読み込んだ options の現在値で初期化される）
  const [phrase, setPhrase] = useState('');
  const [clearBinding, setClearBinding] = useState(false);
  const [wifiInterval, setWifiInterval] = useState('');
  const [wifiSsid, setWifiSsid] = useState('');
  const [wifiPassword, setWifiPassword] = useState('');
  const [tlmInterval, setTlmInterval] = useState('');
  const [fanRuntime, setFanRuntime] = useState('');
  const [unlockHigherPower, setUnlockHigherPower] = useState(false);
  const [rcvrBaud, setRcvrBaud] = useState('');
  const [lockOnFirst, setLockOnFirst] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const locate = useMemo(() => (bin ? locateElrsOptions(bin.bytes) : null), [bin]);

  // 新しい .bin を読み込んだらフォームを現在値で初期化し、生成結果を破棄する
  useEffect(() => {
    setResult(null);
    setPhrase('');
    setClearBinding(false);
    if (locate?.ok) {
      const o = locate.location.options;
      setWifiInterval(typeof o['wifi-on-interval'] === 'number' ? String(o['wifi-on-interval']) : '');
      setWifiSsid(typeof o['wifi-ssid'] === 'string' ? o['wifi-ssid'] : '');
      setWifiPassword(typeof o['wifi-password'] === 'string' ? o['wifi-password'] : '');
      setTlmInterval(typeof o['tlm-interval'] === 'number' ? String(o['tlm-interval']) : '');
      setFanRuntime(typeof o['fan-runtime'] === 'number' ? String(o['fan-runtime']) : '');
      setUnlockHigherPower(o['unlock-higher-power'] === true);
      setRcvrBaud(typeof o['rcvr-uart-baud'] === 'number' ? String(o['rcvr-uart-baud']) : '');
      setLockOnFirst(o['lock-on-first-connection'] === true);
    } else {
      setWifiInterval('');
      setWifiSsid('');
      setWifiPassword('');
      setTlmInterval('');
      setFanRuntime('');
      setUnlockHigherPower(false);
      setRcvrBaud('');
      setLockOnFirst(false);
    }
  }, [locate]);

  const phraseUid = useMemo(
    () => (phrase !== '' ? Array.from(uidFromBindingPhrase(phrase)) : null),
    [phrase],
  );

  async function handleFile(file: File) {
    setError('');
    setStatus('');
    setBin(null);
    setZipBytes(null);
    setZipEntries([]);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (looksLikeZip(bytes)) {
        const entries = await listElrsBinsInZip(bytes);
        if (entries.length === 0) {
          throw new Error(
            'ZIP 内に firmware/<地域>/<ターゲット>/firmware.bin 形式のファイルが見つかりません（公式 firmware.zip か確認してください）',
          );
        }
        setZipBytes(bytes);
        setZipEntries(entries);
        setZipName(file.name);
        setStatus(
          `${file.name}: ${entries.length} 件の候補があります。地域（ドメイン）とターゲットを選んでください`,
        );
      } else {
        setBin({ bytes, name: file.name, region: null });
      }
    } catch (e) {
      setError(`ファイルの読み込みに失敗しました: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async function handlePickEntry(entry: ElrsZipEntry) {
    if (!zipBytes) return;
    setError('');
    try {
      const bytes = await extractElrsBin(zipBytes, entry.path);
      setBin({ bytes, name: entry.path.split('/').pop() ?? 'firmware.bin', region: entry.region });
      setStatus(`${entry.region} / ${entry.targetDir} を読み込みました`);
    } catch (e) {
      setError(`ZIP からの抽出に失敗しました: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  function handleGenerate() {
    if (!bin || !locate?.ok) return;
    setError('');
    try {
      const loc = locate.location;
      const edits: ElrsOptionEdits = {};
      if (phrase !== '') {
        edits.uid = Array.from(uidFromBindingPhrase(phrase));
      } else if (clearBinding) {
        edits.uid = null;
      }
      const wi = parseOptInt('WiFi 自動起動', wifiInterval);
      if (wi !== undefined) edits.wifiOnInterval = wi;
      // SSID 欄は現在値で初期化されているため、そのまま渡す（空にすれば削除）
      edits.wifiSsid = wifiSsid;
      if (wifiSsid !== '') edits.wifiPassword = wifiPassword;
      if (loc.deviceType === 'TX') {
        const ti = parseOptInt('テレメトリ間隔', tlmInterval);
        if (ti !== undefined) edits.tlmInterval = ti;
        const fr = parseOptInt('ファン最小動作時間', fanRuntime);
        if (fr !== undefined) edits.fanRuntime = fr;
        edits.unlockHigherPower = unlockHigherPower;
      } else {
        const rb = parseOptInt('UART ボーレート', rcvrBaud);
        if (rb !== undefined) edits.rcvrUartBaud = rb;
        edits.lockOnFirstConnection = lockOnFirst;
      }
      const patched = patchElrsOptions(bin.bytes, {
        edits,
        // 公式 Web Flasher と同じ範囲の乱数で flash-discriminator を更新する
        flashDiscriminator: Math.floor(Math.random() * (2 ** 31 - 2) + 1),
      });
      setResult(patched);
      setOutName(
        `${loc.targetName}-${phrase !== '' ? slugify(phrase) : 'configured'}.bin`,
      );
      setStatus('設定を埋め込みました。内容を確認してダウンロードしてください');
    } catch (e) {
      setResult(null);
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  const loc = locate?.ok ? locate.location : null;
  const currentUid = loc && Array.isArray(loc.options['uid']) ? (loc.options['uid'] as number[]) : null;

  return (
    <section>
      <h2 className="text-base font-semibold">Link (ExpressLRS)</h2>
      <p className="mt-2 text-sm text-zinc-400">
        公式ファームウェア .bin にバインドフレーズ等の設定を埋め込み、書き込み用 .bin を生成します。
        設定は ESP 系 Unified ファームウェア末尾の設定ブロック（options JSON）だけを書き換え、
        それ以外のバイトは変更しません。このツールからの直接書き込み（esptool）は
        <span className="text-zinc-200">未実装</span>です。
      </p>

      <div className="mt-4 space-y-1 rounded border border-amber-900 bg-amber-950/30 p-3 text-sm text-amber-200/90">
        <p>
          ⚠ 規制ドメイン（FCC / LBT 等）は<strong>この画面では変更しません</strong>。
          読み込んだファイルの地域がそのまま適用されます（ZIP の場合は選択した地域ディレクトリ）。
        </p>
        <p>
          ⚠ ExpressLRS 機器の多くは日本の技術基準適合証明（技適）を取得していません。
          日本国内での使用可否はご自身で確認してください。
        </p>
        <p>⚠ バインドフレーズは TX と RX の両方に同じものを設定してください。片方だけ変えるとリンクできなくなります。</p>
      </div>

      <h3 className="mt-6 text-sm font-semibold">1. 公式ファームウェアの入手と読み込み</h3>
      <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-zinc-400">
        <li>
          公式配布インデックス{' '}
          <a className="text-sky-400 underline" href={ARTIFACTORY_INDEX_URL} target="_blank" rel="noreferrer">
            artifactory.expresslrs.org/ExpressLRS/index.json
          </a>{' '}
          で使いたい版数のタグに対応するハッシュを確認し、
          <code className="text-zinc-300"> https://artifactory.expresslrs.org/ExpressLRS/&lt;ハッシュ&gt;/firmware.zip</code>{' '}
          をダウンロードする（ブラウザから直接取得は CORS のためできないので、この手順になります）
        </li>
        <li>ダウンロードした firmware.zip のまま、または解凍した firmware.bin を下のボタンで選ぶ</li>
        <li>ZIP の場合は地域（ドメイン）とターゲットの一覧から対象を 1 つ選ぶ（自動では決めません）</li>
      </ol>
      <div className="mt-3">
        <button
          className="rounded bg-zinc-800 px-3 py-2 text-sm hover:bg-zinc-700"
          onClick={() => fileInputRef.current?.click()}
        >
          .bin / firmware.zip を選択
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".bin,.zip,application/octet-stream,application/zip"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void handleFile(f);
            e.target.value = '';
          }}
        />
        {bin && <span className="ml-3 text-sm text-zinc-300">{bin.name}</span>}
      </div>

      {zipEntries.length > 0 && (
        <div className="mt-4">
          <p className="text-sm text-zinc-300">
            {zipName} の候補（地域 / ターゲット）:
          </p>
          <div className="mt-2 grid max-h-64 gap-1 overflow-y-auto pr-1">
            {zipEntries.map((entry) => (
              <button
                key={entry.path}
                className="rounded bg-zinc-900 px-3 py-1.5 text-left text-sm text-zinc-300 hover:bg-zinc-800"
                onClick={() => void handlePickEntry(entry)}
              >
                <span className="font-semibold text-zinc-100">{entry.region}</span>
                {' / '}
                {entry.targetDir}
              </button>
            ))}
          </div>
        </div>
      )}

      {status && <p className="mt-3 text-sm text-emerald-400">{status}</p>}
      {error && <p role="alert" className="mt-3 text-sm text-red-400">{error}</p>}

      {bin && locate && !locate.ok && (
        <p className="mt-4 rounded border border-red-900 bg-red-950/30 p-3 text-sm text-red-300">
          設定ブロックを特定できません: {locate.detail}
          <br />
          対象は ESP 系（ESP32 / ESP32-C3 / ESP32-S3 / ESP8285）の Unified 公式ファームウェアのみです。
          STM32 機やデバイス別ビルドには対応していません。
        </p>
      )}

      {loc && (
        <>
          <h3 className="mt-6 text-sm font-semibold">2. 現在の設定（{bin?.name}）</h3>
          <dl className="mt-2 grid grid-cols-[10rem_1fr] gap-y-1 text-sm">
            <dt className="text-zinc-500">ターゲット</dt>
            <dd>
              {loc.targetName}（{loc.deviceType} / {loc.platform === 'esp32' ? 'ESP32 系' : 'ESP8285'}）
            </dd>
            <dt className="text-zinc-500">地域（ドメイン）</dt>
            <dd>
              {bin?.region ?? 'このファイルからは判定不可（ZIP のパスからのみ分かります）'}
              {' — options の domain 値: '}
              {fmtVal(loc.options['domain'])}（この画面では変更しません）
            </dd>
            <dt className="text-zinc-500">製品 / デバイス名</dt>
            <dd>
              {loc.productName} / {loc.deviceName}
            </dd>
            <dt className="text-zinc-500">設定ブロック位置</dt>
            <dd>
              イメージ終端 0x{loc.firmwareEnd.toString(16)}（options は +144 の位置から 512 バイト）
            </dd>
            <dt className="text-zinc-500">現在のバインド UID</dt>
            <dd>{currentUid ? fmtVal(currentUid) : '未設定（バインドフレーズなし）'}</dd>
          </dl>
          <details className="mt-2">
            <summary className="cursor-pointer text-sm text-zinc-400">現在の options JSON 全体</summary>
            <pre className="mt-2 overflow-x-auto rounded bg-zinc-900 p-3 text-xs text-zinc-300">
              {JSON.stringify(loc.options, null, 2)}
            </pre>
          </details>

          <h3 className="mt-6 text-sm font-semibold">3. 設定の編集</h3>
          <div className="mt-3 space-y-4">
            <div>
              <label className="text-sm text-zinc-300">バインドフレーズ</label>
              <input
                type="text"
                value={phrase}
                onChange={(e) => setPhrase(e.target.value)}
                placeholder="空欄なら現在のバインドを維持"
                className="mt-1 block w-full max-w-md rounded bg-zinc-900 px-3 py-2 text-sm outline-none ring-zinc-700 focus:ring-1"
              />
              {phraseUid && (
                <p className="mt-1 text-sm text-zinc-400">
                  UID: [{phraseUid.join(', ')}]（MD5 導出、公式ツールと同一式）
                </p>
              )}
              {currentUid && phrase === '' && (
                <label className="mt-2 flex items-center gap-2 text-sm text-zinc-300">
                  <input
                    type="checkbox"
                    checked={clearBinding}
                    onChange={(e) => setClearBinding(e.target.checked)}
                  />
                  バインドを解除する（uid を削除）
                </label>
              )}
            </div>

            <div className="grid max-w-md gap-3">
              <label className="text-sm text-zinc-300">
                WiFi 自動起動までの時間（秒、-1 = 自動起動しない、空欄 = 維持）
                <input
                  type="text"
                  inputMode="numeric"
                  value={wifiInterval}
                  onChange={(e) => setWifiInterval(e.target.value)}
                  className="mt-1 block w-full rounded bg-zinc-900 px-3 py-2 text-sm outline-none ring-zinc-700 focus:ring-1"
                />
              </label>
              <label className="text-sm text-zinc-300">
                自宅 WiFi の SSID（任意、空にすると WiFi 情報ごと削除）
                <input
                  type="text"
                  value={wifiSsid}
                  onChange={(e) => setWifiSsid(e.target.value)}
                  className="mt-1 block w-full rounded bg-zinc-900 px-3 py-2 text-sm outline-none ring-zinc-700 focus:ring-1"
                />
              </label>
              <label className="text-sm text-zinc-300">
                自宅 WiFi のパスワード（.bin 内に平文で保存されます）
                <input
                  type="password"
                  value={wifiPassword}
                  onChange={(e) => setWifiPassword(e.target.value)}
                  className="mt-1 block w-full rounded bg-zinc-900 px-3 py-2 text-sm outline-none ring-zinc-700 focus:ring-1"
                />
              </label>
            </div>

            {loc.deviceType === 'TX' ? (
              <div className="grid max-w-md gap-3">
                <label className="text-sm text-zinc-300">
                  テレメトリ送信間隔（ms、空欄 = 維持）
                  <input
                    type="text"
                    inputMode="numeric"
                    value={tlmInterval}
                    onChange={(e) => setTlmInterval(e.target.value)}
                    className="mt-1 block w-full rounded bg-zinc-900 px-3 py-2 text-sm outline-none ring-zinc-700 focus:ring-1"
                  />
                </label>
                <label className="text-sm text-zinc-300">
                  ファン最小動作時間（秒、空欄 = 維持）
                  <input
                    type="text"
                    inputMode="numeric"
                    value={fanRuntime}
                    onChange={(e) => setFanRuntime(e.target.value)}
                    className="mt-1 block w-full rounded bg-zinc-900 px-3 py-2 text-sm outline-none ring-zinc-700 focus:ring-1"
                  />
                </label>
                <label className="flex items-center gap-2 text-sm text-zinc-300">
                  <input
                    type="checkbox"
                    checked={unlockHigherPower}
                    onChange={(e) => setUnlockHigherPower(e.target.checked)}
                  />
                  高出力をアンロックする（unlock-higher-power）
                </label>
              </div>
            ) : (
              <div className="grid max-w-md gap-3">
                <label className="text-sm text-zinc-300">
                  FC 接続用 UART ボーレート（空欄 = 維持）
                  <input
                    type="text"
                    inputMode="numeric"
                    value={rcvrBaud}
                    onChange={(e) => setRcvrBaud(e.target.value)}
                    className="mt-1 block w-full rounded bg-zinc-900 px-3 py-2 text-sm outline-none ring-zinc-700 focus:ring-1"
                  />
                </label>
                <label className="flex items-center gap-2 text-sm text-zinc-300">
                  <input
                    type="checkbox"
                    checked={lockOnFirst}
                    onChange={(e) => setLockOnFirst(e.target.checked)}
                  />
                  初回接続時に RF モードを固定する（lock-on-first-connection）
                </label>
              </div>
            )}
          </div>

          <h3 className="mt-6 text-sm font-semibold">4. 生成</h3>
          <button
            className="mt-2 rounded bg-sky-800 px-4 py-2 text-sm font-semibold hover:bg-sky-700"
            onClick={handleGenerate}
          >
            設定を埋め込んだ .bin を生成
          </button>
          <p className="mt-2 text-sm text-zinc-500">
            生成時に flash-discriminator は新しい値へ更新されます（再書き込みをデバイスに検出させるため、公式ツールと同じ動作）。
            options JSON 以外の領域（製品名・ハードウェア定義・domain を含む）は変更しません。
          </p>

          {result && (
            <div className="mt-4 rounded border border-zinc-800 p-3">
              <p className="text-sm font-semibold">パッチ結果</p>
              <ul className="mt-2 space-y-1 text-sm text-zinc-300">
                {result.changes.map((c) => (
                  <li key={c.key}>
                    <code className="text-zinc-100">{c.key}</code>: {fmtVal(c.before)} → {fmtVal(c.after)}
                  </li>
                ))}
                {result.changes.length === 0 && <li>変更なし（flash-discriminator を除く）</li>}
              </ul>
              <p className="mt-2 text-sm text-zinc-400">
                検証: サイズ不変 {result.verification.sizeUnchanged ? '✓' : '✗'} / options
                領域外の変更なし {result.verification.outsideIdentical ? '✓' : '✗'} / 再特定・再パース{' '}
                {result.verification.relocateOk ? '✓' : '✗'}
              </p>
              <button
                className="mt-3 rounded bg-zinc-800 px-3 py-2 text-sm hover:bg-zinc-700"
                onClick={() => downloadBytes(outName, result.bytes)}
              >
                {outName} をダウンロード
              </button>
              <div className="mt-3 text-sm text-zinc-400">
                <p className="font-semibold text-zinc-300">書き込み方法（このツールでは書き込めません）</p>
                <ul className="mt-1 list-disc space-y-1 pl-5">
                  <li>
                    WiFi 経由: デバイスの WebUI（WiFi AP「ExpressLRS TX / RX」、パスワード expresslrs、
                    http://10.0.0.1/）の Firmware Update からこの .bin をアップロード
                  </li>
                  <li>USB 経由: ExpressLRS Configurator でローカルファイルを指定して書き込み</li>
                  <li>書き込み前に TX / RX 両方へ同じフレーズの .bin を用意すること</li>
                </ul>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
