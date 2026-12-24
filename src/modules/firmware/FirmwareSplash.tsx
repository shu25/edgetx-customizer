import { useEffect, useMemo, useRef, useState } from 'react';
import type { DetectionResult } from '../../core/profiles/detect';
import { computeFit, monoToRgba, type FitMode } from '../../core/image/fit';
import { floydSteinberg, rgbaToGray, thresholdMono } from '../../core/image/mono';
import {
  RELEASES_PAGE_URL,
  SPLASH_PATCH_TARGETS,
  extractTargetBin,
  fetchLatestVersion,
  firmwareZipName,
  firmwareZipUrl,
  normalizeVersion,
} from '../../core/firmware/firmwareSource';
import {
  SPLASH_HEIGHT,
  SPLASH_PAYLOAD_BYTES,
  SPLASH_WIDTH,
  decodeSplashLbm,
  encodeSplashLbm,
  locateSplash,
  patchSplash,
  type SplashPatchResult,
} from '../../core/firmware/splashPatch';

interface Props {
  detection: DetectionResult | null;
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

export default function FirmwareSplash({ detection }: Props) {
  const initialTarget = useMemo(() => {
    const matched = detection?.matchedTarget;
    if (matched && matched.displayClass === 'bw128x64') return matched.firmwarePrefix;
    return 'pocket-';
  }, [detection]);

  const [targetPrefix, setTargetPrefix] = useState(initialTarget);
  const [version, setVersion] = useState('');
  const [fwBytes, setFwBytes] = useState<Uint8Array | null>(null);
  const [fwName, setFwName] = useState('');
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [imgName, setImgName] = useState('');
  const [fitMode, setFitMode] = useState<FitMode>('cover');
  const [offsetX, setOffsetX] = useState(0);
  const [offsetY, setOffsetY] = useState(0);
  const [monoMethod, setMonoMethod] = useState<'threshold' | 'floyd'>('floyd');
  const [threshold, setThreshold] = useState(128);
  const [customPixels, setCustomPixels] = useState<Uint8Array | null>(null);
  const [patched, setPatched] = useState<SplashPatchResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');

  const fwInputRef = useRef<HTMLInputElement>(null);
  const imgInputRef = useRef<HTMLInputElement>(null);
  const currentCanvasRef = useRef<HTMLCanvasElement>(null);
  const customCanvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    setTargetPrefix(initialTarget);
  }, [initialTarget]);

  const target = SPLASH_PATCH_TARGETS.find((t) => t.firmwarePrefix === targetPrefix);

  const locate = useMemo(() => (fwBytes ? locateSplash(fwBytes) : null), [fwBytes]);

  const validVersion = useMemo(() => {
    try {
      return normalizeVersion(version);
    } catch {
      return null;
    }
  }, [version]);

  // 画像や対象が変わったらパッチ結果は破棄する
  useEffect(() => {
    setPatched(null);
  }, [fwBytes, customPixels, targetPrefix]);

  // 現在のスプラッシュ（ファームウェアから抽出）のプレビュー
  useEffect(() => {
    const canvas = currentCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    if (locate?.ok) {
      const pixels = decodeSplashLbm(locate.location.lbm);
      ctx.putImageData(new ImageData(monoToRgba(pixels), SPLASH_WIDTH, SPLASH_HEIGHT), 0, 0);
    } else {
      ctx.fillStyle = '#18181b';
      ctx.fillRect(0, 0, SPLASH_WIDTH, SPLASH_HEIGHT);
    }
  }, [locate]);

  // カスタム画像の変換（Logo Studio と同じ変換コア: fit → グレースケール → 2値化）
  useEffect(() => {
    const canvas = customCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    if (!img) {
      setCustomPixels(null);
      ctx.fillStyle = '#18181b';
      ctx.fillRect(0, 0, SPLASH_WIDTH, SPLASH_HEIGHT);
      return;
    }
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, SPLASH_WIDTH, SPLASH_HEIGHT);
    const fit = computeFit(
      img.naturalWidth,
      img.naturalHeight,
      SPLASH_WIDTH,
      SPLASH_HEIGHT,
      fitMode,
      offsetX / 100,
      offsetY / 100,
    );
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(img, fit.dx, fit.dy, fit.drawWidth, fit.drawHeight);
    const imageData = ctx.getImageData(0, 0, SPLASH_WIDTH, SPLASH_HEIGHT);
    const gray = rgbaToGray(imageData.data, SPLASH_WIDTH, SPLASH_HEIGHT);
    const mono =
      monoMethod === 'floyd' ? floydSteinberg(gray, SPLASH_WIDTH, SPLASH_HEIGHT)
        : thresholdMono(gray, threshold);
    setCustomPixels(mono);
    ctx.putImageData(new ImageData(monoToRgba(mono), SPLASH_WIDTH, SPLASH_HEIGHT), 0, 0);
  }, [img, fitMode, offsetX, offsetY, monoMethod, threshold]);

  async function handleLatestVersion() {
    setBusy(true);
    setError('');
    try {
      const v = await fetchLatestVersion();
      setVersion(v);
      setStatus(`最新リリースは v${v} です`);
    } catch (e) {
      setError(
        `最新版の取得に失敗しました: ${e instanceof Error ? e.message : String(e)}。バージョンを手入力してください`,
      );
    } finally {
      setBusy(false);
    }
  }

  async function loadBin(name: string, bytes: Uint8Array, note: string) {
    setFwBytes(bytes);
    setFwName(name);
    // ファイル名が別の対象機種を示していれば選択を合わせる
    const byName = SPLASH_PATCH_TARGETS.find(
      (t) => name.startsWith(t.firmwarePrefix) && t.firmwarePrefix !== targetPrefix,
    );
    if (byName) {
      setTargetPrefix(byName.firmwarePrefix);
      setStatus(`${note}（ファイル名から対象を ${byName.name} に合わせました）`);
    } else {
      setStatus(note);
    }
  }

  async function handleFirmwareFile(file: File) {
    setBusy(true);
    setError('');
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const isZip = bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
      if (isZip) {
        const extracted = await extractTargetBin(bytes, targetPrefix);
        await loadBin(
          extracted.name,
          extracted.bytes,
          `${file.name} から ${extracted.name} を抽出しました`,
        );
      } else {
        await loadBin(file.name, bytes, `${file.name} を読み込みました`);
      }
    } catch (e) {
      setError(`ファームウェアの読み込みに失敗しました: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleAutoFetch() {
    if (!validVersion) {
      setError('先にバージョンを指定してください（「最新版を取得」か手入力）');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await fetch(firmwareZipUrl(validVersion));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      const extracted = await extractTargetBin(bytes, targetPrefix);
      await loadBin(
        extracted.name,
        extracted.bytes,
        `公式 ZIP (v${validVersion}) から ${extracted.name} を自動取得しました`,
      );
    } catch (e) {
      setError(
        `自動取得に失敗しました: ${e instanceof Error ? e.message : String(e)}。` +
          'GitHub の配布サーバは CORS ヘッダを返さないため、ブラウザから直接取得できない場合があります。' +
          '下の「公式 ZIP をダウンロード」で保存してから、ファイル選択で読み込んでください',
      );
    } finally {
      setBusy(false);
    }
  }

  function handleImageFile(file: File) {
    setError('');
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      setImg(image);
      setImgName(file.name);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      setError('画像を読み込めませんでした');
    };
    image.src = url;
  }

  function handlePatch() {
    if (!fwBytes || !customPixels) return;
    setError('');
    try {
      const result = patchSplash(fwBytes, encodeSplashLbm(customPixels));
      setPatched(result);
      setStatus(
        `パッチ適用済み: オフセット ${result.location.payloadOffset} の ${SPLASH_PAYLOAD_BYTES} バイトだけを差し替えました`,
      );
    } catch (e) {
      setPatched(null);
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  const outputName = `${targetPrefix.replace(/-$/, '')}-splash.bin`;

  return (
    <section>
      <h2 className="text-base font-semibold">Firmware（スプラッシュ書き換え）</h2>
      <p className="mt-2 text-sm text-zinc-400">
        128×64 モノクロ機の起動スプラッシュは SD ではなくファームウェアに埋め込まれています。
        公式ファームウェア内のスプラッシュ領域（マーカー
        <code className="mx-1 rounded bg-zinc-800 px-1">SPS…SPE</code>
        で挟まれた {SPLASH_PAYLOAD_BYTES} バイト）を特定し、そこだけをカスタム画像に差し替えた
        .bin を生成します。特定できないファームウェアにはパッチしません（オフセットの推測はしません）。
        212×64 機・カラー機は対象外です（カラー機のスプラッシュは Logo Studio で SD へ）。
      </p>

      {/* 1. 対象と入手 */}
      <h3 className="mt-5 text-sm font-semibold">1. 対象機種と公式ファームウェアの入手</h3>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
        <label className="text-sm text-zinc-300">
          対象機種:
          <select
            value={targetPrefix}
            onChange={(e) => setTargetPrefix(e.target.value)}
            className="ml-1 rounded bg-zinc-900 px-2 py-1 text-sm"
          >
            {SPLASH_PATCH_TARGETS.map((t) => (
              <option key={t.firmwarePrefix} value={t.firmwarePrefix}>
                {t.name}（{t.firmwarePrefix}*.bin）
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm text-zinc-300">
          バージョン:
          <input
            value={version}
            onChange={(e) => setVersion(e.target.value)}
            placeholder="例: 2.11.8"
            className="ml-1 w-24 rounded bg-zinc-900 px-2 py-1 text-sm"
          />
        </label>
        <button
          onClick={() => void handleLatestVersion()}
          disabled={busy}
          className="rounded bg-zinc-800 px-3 py-1.5 text-sm hover:bg-zinc-700 disabled:opacity-50"
        >
          最新版を取得
        </button>
        <a
          href={RELEASES_PAGE_URL}
          target="_blank"
          rel="noreferrer"
          className="text-sm text-sky-400 underline"
        >
          公式リリースページ
        </a>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {validVersion ? (
          <a
            href={firmwareZipUrl(validVersion)}
            className="rounded bg-zinc-800 px-3 py-1.5 text-sm hover:bg-zinc-700"
          >
            公式 ZIP をダウンロード（{firmwareZipName(validVersion)}、約 28 MB）
          </a>
        ) : (
          <span className="text-sm text-zinc-500">
            バージョンを指定すると公式 ZIP のダウンロードリンクが有効になります
          </span>
        )}
        <button
          onClick={() => void handleAutoFetch()}
          disabled={busy || !validVersion}
          className="rounded bg-zinc-800 px-3 py-1.5 text-sm hover:bg-zinc-700 disabled:opacity-50"
        >
          自動取得を試す
        </button>
        <button
          onClick={() => fwInputRef.current?.click()}
          disabled={busy}
          className="rounded bg-zinc-800 px-3 py-1.5 text-sm hover:bg-zinc-700 disabled:opacity-50"
        >
          ファームウェアを選ぶ（.bin / 公式 ZIP）
        </button>
        <input
          ref={fwInputRef}
          type="file"
          accept=".bin,.zip,application/octet-stream,application/zip"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void handleFirmwareFile(f);
            e.target.value = '';
          }}
        />
        {fwName && (
          <span className="text-sm text-zinc-300">
            {fwName}
            {fwBytes ? `（${fwBytes.length.toLocaleString()} バイト）` : ''}
            {target ? ` / 対象: ${target.name}` : ''}
          </span>
        )}
      </div>

      {/* 2. 特定結果と現在のスプラッシュ */}
      {fwBytes && (
        <div className="mt-4">
          {locate?.ok ? (
            <p className="text-sm text-emerald-400">
              ✓ スプラッシュを特定しました（方式:{' '}
              {locate.location.strategy === 'stock'
                ? '公式パターン完全一致'
                : 'マーカー＋形式検証'}
              、ペイロード オフセット {locate.location.payloadOffset}）
            </p>
          ) : (
            <p role="alert" className="text-sm text-red-400">
              ✗ スプラッシュを特定できないため、このファームウェアにはパッチできません：
              {locate && !locate.ok ? locate.detail : ''}
            </p>
          )}
          <div className="mt-2">
            <p className="text-xs text-zinc-500">現在のスプラッシュ（ファームウェアから抽出）</p>
            <canvas
              ref={currentCanvasRef}
              width={SPLASH_WIDTH}
              height={SPLASH_HEIGHT}
              style={{ width: 256, height: 128, imageRendering: 'pixelated' }}
              className="mt-1 rounded border border-zinc-800 bg-white"
            />
          </div>
        </div>
      )}

      {/* 3. カスタム画像 */}
      <h3 className="mt-5 text-sm font-semibold">2. カスタム画像（128×64 に変換）</h3>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button
          onClick={() => imgInputRef.current?.click()}
          className="rounded bg-zinc-800 px-3 py-1.5 text-sm hover:bg-zinc-700"
        >
          画像を選ぶ（PNG / JPG / WebP / BMP）
        </button>
        <input
          ref={imgInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/bmp"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) handleImageFile(f);
            e.target.value = '';
          }}
        />
        {imgName && (
          <span className="text-sm text-zinc-300">
            {imgName}（{img?.naturalWidth}×{img?.naturalHeight}）
          </span>
        )}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
        <label className="text-sm text-zinc-300">
          リサイズ:
          <select
            value={fitMode}
            onChange={(e) => setFitMode(e.target.value as FitMode)}
            className="ml-1 rounded bg-zinc-900 px-2 py-1 text-sm"
          >
            <option value="cover">cover（切り抜き）</option>
            <option value="contain">contain（全体を収める）</option>
          </select>
        </label>
        <label className="text-sm text-zinc-300">
          位置 X:
          <input
            type="range"
            min={-100}
            max={100}
            value={offsetX}
            onChange={(e) => setOffsetX(Number(e.target.value))}
            className="ml-1 align-middle"
          />
        </label>
        <label className="text-sm text-zinc-300">
          位置 Y:
          <input
            type="range"
            min={-100}
            max={100}
            value={offsetY}
            onChange={(e) => setOffsetY(Number(e.target.value))}
            className="ml-1 align-middle"
          />
        </label>
        <label className="text-sm text-zinc-300">
          2値化:
          <select
            value={monoMethod}
            onChange={(e) => setMonoMethod(e.target.value as 'threshold' | 'floyd')}
            className="ml-1 rounded bg-zinc-900 px-2 py-1 text-sm"
          >
            <option value="floyd">ディザリング（Floyd–Steinberg）</option>
            <option value="threshold">しきい値</option>
          </select>
        </label>
        {monoMethod === 'threshold' && (
          <label className="text-sm text-zinc-300">
            しきい値:
            <input
              type="range"
              min={0}
              max={255}
              value={threshold}
              onChange={(e) => setThreshold(Number(e.target.value))}
              className="ml-1 align-middle"
            />
            <span className="ml-1 w-8">{threshold}</span>
          </label>
        )}
      </div>
      <div className="mt-2">
        <p className="text-xs text-zinc-500">変換後プレビュー（実解像度 128×64 を 2 倍表示）</p>
        <canvas
          ref={customCanvasRef}
          width={SPLASH_WIDTH}
          height={SPLASH_HEIGHT}
          style={{ width: 256, height: 128, imageRendering: 'pixelated' }}
          className="mt-1 rounded border border-zinc-800 bg-white"
        />
      </div>

      {/* 4. パッチと書き込み手順 */}
      <h3 className="mt-5 text-sm font-semibold">3. パッチ適用と書き込み</h3>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button
          onClick={handlePatch}
          disabled={!fwBytes || !locate?.ok || !customPixels || busy}
          className="rounded bg-zinc-800 px-3 py-1.5 text-sm hover:bg-zinc-700 disabled:opacity-50"
        >
          パッチを適用する
        </button>
        {patched && (
          <button
            onClick={() => downloadBytes(outputName, patched.bytes)}
            className="rounded bg-emerald-900 px-3 py-1.5 text-sm hover:bg-emerald-800"
          >
            {outputName} をダウンロード
          </button>
        )}
      </div>
      {patched && (
        <ul className="mt-2 space-y-0.5 text-sm text-zinc-300">
          <li>✓ ファイルサイズ不変（{patched.bytes.length.toLocaleString()} バイト）</li>
          <li>✓ 差し替え領域が新しい画像と一致</li>
          <li>✓ 領域外のバイトは無変更</li>
          <li>✓ 公式スプラッシュパターンは残っていない（＝実際に差し替わった）</li>
          <li>✓ 前後マーカー健在</li>
        </ul>
      )}
      {status && <p className="mt-2 text-sm text-zinc-300">{status}</p>}
      {error && <p role="alert" className="mt-2 text-sm text-red-400">{error}</p>}

      <div className="mt-4 rounded border border-zinc-800 p-3 text-sm text-zinc-400">
        <p className="font-semibold text-zinc-300">書き込み手順（ブートローダ方式）</p>
        <ol className="mt-1 list-decimal space-y-0.5 pl-5">
          <li>
            ダウンロードした {outputName} を、プロポの SD カードの
            <code className="mx-1 rounded bg-zinc-800 px-1">/FIRMWARE</code>
            フォルダにコピーする
          </li>
          <li>
            プロポの電源を切り、左右の水平トリムを内側に倒しながら電源を入れてブートローダを起動する
          </li>
          <li>「Write Firmware」を選び、{outputName} を選択して書き込む</li>
          <li>完了後に再起動し、起動スプラッシュが変わっていることを確認する</li>
        </ol>
        <p className="mt-2 text-amber-400">
          注意: これは公式ファームウェアの改変です。対象機種が一致するファイルだけを使い、
          書き込み中は電源を切らないでください。元に戻せるよう、公式 .bin
          は必ず手元に残しておいてください。WebUSB / DFU での直接書き込みには対応していません。
        </p>
      </div>
    </section>
  );
}
