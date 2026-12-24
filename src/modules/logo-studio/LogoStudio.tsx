import { useEffect, useMemo, useRef, useState } from 'react';
import type { SdInventory } from '../../core/file-system/inventory';
import type { DetectionResult } from '../../core/profiles/detect';
import { encodeBmp1bit, encodeBmp4bit } from '../../core/image/bmp';
import { computeFit, levelsToRgba, monoToRgba, type FitMode } from '../../core/image/fit';
import { floydSteinberg, quantize4bit, rgbaToGray, thresholdMono } from '../../core/image/mono';
import {
  DISPLAY_CLASSES,
  type DisplayClass,
  type DisplayClassId,
} from '../../data/device-profiles/targets';
import { profilesForClass, type LogoProfile } from './profiles';

interface Props {
  inventory: SdInventory | null;
  detection: DetectionResult | null;
  onUpsertFile: (path: string, bytes: Uint8Array) => Promise<void>;
}

function sanitizeName(name: string): string {
  const base = name.replace(/\.[^.]*$/, '').replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '');
  return base || 'model';
}

export default function LogoStudio({ inventory, detection, onUpsertFile }: Props) {
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [imgName, setImgName] = useState('');
  const [classId, setClassId] = useState<DisplayClassId>(
    () => detection?.displayClass ?? 'c480x272',
  );
  const [profileId, setProfileId] = useState<string>('');
  const [fitMode, setFitMode] = useState<FitMode>('cover');
  const [offsetX, setOffsetX] = useState(0); // -100..100 (%)
  const [offsetY, setOffsetY] = useState(0);
  const [monoMethod, setMonoMethod] = useState<'threshold' | 'floyd'>('floyd');
  const [threshold, setThreshold] = useState(128);
  const [modelName, setModelName] = useState('model');
  const [resultBytes, setResultBytes] = useState<Uint8Array | null>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // 判定でクラスが確定したら追従する
  useEffect(() => {
    if (detection?.displayClass) setClassId(detection.displayClass);
  }, [detection?.displayClass]);

  // 選択可能なクラス: 判定で確定していればそれだけ、カラー推定ならカラークラスのみ
  const allowedClasses: DisplayClass[] = useMemo(() => {
    const all = Object.values(DISPLAY_CLASSES);
    if (detection?.displayClass) return [DISPLAY_CLASSES[detection.displayClass]];
    if (detection?.color) return all.filter((c) => c.color);
    return all;
  }, [detection]);

  const displayClass = DISPLAY_CLASSES[classId] ?? allowedClasses[0];
  const profiles = useMemo(() => profilesForClass(displayClass), [displayClass]);
  const profile: LogoProfile = profiles.find((p) => p.id === profileId) ?? profiles[0];

  function handleImageFile(file: File) {
    setError('');
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      setImg(image);
      setImgName(file.name);
      setModelName(sanitizeName(file.name));
      setStatus('');
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      setError('画像を読み込めませんでした');
    };
    image.src = url;
  }

  // 画像・プロファイル・パラメータが変わるたびにターゲット解像度で再処理する
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !img || !profile) {
      setResultBytes(null);
      return;
    }
    let cancelled = false;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { width: W, height: H } = profile;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);
    const fit = computeFit(
      img.naturalWidth,
      img.naturalHeight,
      W,
      H,
      fitMode,
      offsetX / 100,
      offsetY / 100,
    );
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(img, fit.dx, fit.dy, fit.drawWidth, fit.drawHeight);

    if (profile.format === 'png') {
      canvas.toBlob((blob) => {
        if (cancelled || !blob) return;
        void blob.arrayBuffer().then((buf) => {
          if (!cancelled) setResultBytes(new Uint8Array(buf));
        });
      }, 'image/png');
      return () => {
        cancelled = true;
      };
    }

    const imageData = ctx.getImageData(0, 0, W, H);
    const gray = rgbaToGray(imageData.data, W, H);
    let bytes: Uint8Array;
    let preview: Uint8ClampedArray<ArrayBuffer>;
    if (profile.format === 'bmp1') {
      const mono =
        monoMethod === 'floyd' ? floydSteinberg(gray, W, H) : thresholdMono(gray, threshold);
      bytes = encodeBmp1bit(mono, W, H);
      preview = monoToRgba(mono);
    } else {
      const levels = quantize4bit(gray);
      bytes = encodeBmp4bit(levels, W, H);
      preview = levelsToRgba(levels);
    }
    ctx.putImageData(new ImageData(preview, W, H), 0, 0);
    setResultBytes(bytes);
    return () => {
      cancelled = true;
    };
  }, [img, profile, fitMode, offsetX, offsetY, monoMethod, threshold]);

  function download() {
    if (!resultBytes || !profile) return;
    const copy = new Uint8Array(resultBytes.length);
    copy.set(resultBytes);
    const type = profile.format === 'png' ? 'image/png' : 'image/bmp';
    const url = URL.createObjectURL(new Blob([copy.buffer], { type }));
    const a = document.createElement('a');
    a.href = url;
    a.download = profile.fileName(sanitizeName(modelName));
    a.click();
    URL.revokeObjectURL(url);
  }

  async function writeToSd() {
    if (!resultBytes || !profile?.sdPath || !inventory) return;
    const path = profile.sdPath(sanitizeName(modelName));
    await onUpsertFile(path, resultBytes);
    setStatus(`${path} を SD インベントリに書き込みました（ZIP 出力に含まれます）`);
  }

  const previewScale = profile.width >= 480 ? 1 : profile.width >= 192 ? 2 : 4;
  const isModelProfile = profile.id.startsWith('model');

  return (
    <section>
      <h2 className="text-base font-semibold">Logo Studio</h2>
      <p className="mt-2 text-sm text-zinc-400">
        画像を機種の画面仕様に合わせて変換します。カラー機は起動ロゴ／終了画像／モデル画像を
        SD の IMAGES へ、212×64 機はモデル画像 BMP を IMAGES へ書き込めます。128×64
        モノクロ機には SD の保存先がないため、ファームウェアパッチ用 BMP の
        ダウンロードのみ提供します。
      </p>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          onClick={() => fileInputRef.current?.click()}
          className="rounded bg-zinc-800 px-3 py-1.5 text-sm hover:bg-zinc-700"
        >
          画像を選ぶ（PNG / JPG / WebP / BMP）
        </button>
        <input
          ref={fileInputRef}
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

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <label className="text-sm text-zinc-300">
          対象クラス:
          <select
            value={displayClass.id}
            disabled={allowedClasses.length === 1}
            onChange={(e) => {
              setClassId(e.target.value as DisplayClassId);
              setProfileId('');
            }}
            className="ml-1 rounded bg-zinc-900 px-2 py-1 text-sm disabled:opacity-60"
          >
            {allowedClasses.map((c) => (
              <option key={c.id} value={c.id}>
                {c.id}（{c.width}×{c.height}・{c.color ? 'カラー' : 'モノクロ'}）
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm text-zinc-300">
          プロファイル:
          <select
            value={profile.id}
            onChange={(e) => setProfileId(e.target.value)}
            className="ml-1 rounded bg-zinc-900 px-2 py-1 text-sm"
          >
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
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
        {isModelProfile && (
          <label className="text-sm text-zinc-300">
            ファイル名:
            <input
              value={modelName}
              onChange={(e) => setModelName(e.target.value)}
              className="ml-1 w-32 rounded bg-zinc-900 px-2 py-1 text-sm"
            />
          </label>
        )}
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
        <label className="flex items-center gap-1 text-sm text-zinc-300">
          位置 X:
          <input
            type="range"
            min={-100}
            max={100}
            value={offsetX}
            onChange={(e) => setOffsetX(Number(e.target.value))}
            className="w-28"
          />
        </label>
        <label className="flex items-center gap-1 text-sm text-zinc-300">
          位置 Y:
          <input
            type="range"
            min={-100}
            max={100}
            value={offsetY}
            onChange={(e) => setOffsetY(Number(e.target.value))}
            className="w-28"
          />
        </label>
        {profile.format === 'bmp1' && (
          <>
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
              <label className="flex items-center gap-1 text-sm text-zinc-300">
                しきい値:
                <input
                  type="range"
                  min={0}
                  max={255}
                  value={threshold}
                  onChange={(e) => setThreshold(Number(e.target.value))}
                  className="w-28"
                />
                <span className="w-8">{threshold}</span>
              </label>
            )}
          </>
        )}
      </div>

      {profile.note && <p className="mt-2 text-sm text-amber-400">⚠ {profile.note}</p>}
      {error && <p role="alert" className="mt-2 text-sm text-red-400">{error}</p>}

      <div className="mt-4">
        <p className="text-sm text-zinc-400">
          プレビュー（実解像度 {profile.width}×{profile.height}、ドット表示）
        </p>
        <canvas
          ref={canvasRef}
          width={profile.width}
          height={profile.height}
          className="mt-1 border border-zinc-700 bg-black"
          style={{
            width: profile.width * previewScale,
            height: profile.height * previewScale,
            imageRendering: 'pixelated',
          }}
        />
        {!img && (
          <p className="mt-1 text-sm text-zinc-500">画像を選ぶとここにプレビューが出ます</p>
        )}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          onClick={download}
          disabled={!resultBytes}
          className="rounded bg-zinc-800 px-3 py-1.5 text-sm hover:bg-zinc-700 disabled:opacity-50"
        >
          ダウンロード（{profile.fileName(sanitizeName(modelName))}）
        </button>
        {profile.sdPath ? (
          <button
            onClick={() => void writeToSd()}
            disabled={!resultBytes || !inventory}
            className="rounded bg-emerald-800 px-3 py-1.5 text-sm hover:bg-emerald-700 disabled:opacity-50"
          >
            SD に書き込む（{profile.sdPath(sanitizeName(modelName))}）
          </button>
        ) : (
          <span className="text-sm text-zinc-400">
            このプロファイルはダウンロード専用です（SD に保存先がありません）
          </span>
        )}
        {profile.sdPath && !inventory && (
          <span className="text-sm text-amber-400">⚠ SD 未読み込みのため書き込めません</span>
        )}
      </div>
      {status && <p className="mt-2 text-sm text-emerald-400">{status}</p>}
    </section>
  );
}
