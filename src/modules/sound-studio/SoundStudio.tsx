import { useRef, useState } from 'react';
import {
  convertForEdgeTX,
  peakOf,
  EDGETX_SAMPLE_RATES,
  type EdgeTxSampleRate,
} from '../../core/audio/dsp';
import { decodeWav, encodeWav16, type DecodedAudio } from '../../core/audio/wav';
import type { SdInventory } from '../../core/file-system/inventory';

interface Props {
  inventory: SdInventory | null;
  onUpsertFile: (path: string, bytes: Uint8Array) => Promise<void>;
}

interface SoundItem {
  id: number;
  file: File;
  previewUrl: string;
  decoded?: DecodedAudio;
  error?: string;
  convertedPath?: string;
  convertedBytes?: Uint8Array;
}

let nextId = 1;
let sharedAudioContext: AudioContext | null = null;

/** ブラウザでデコードする。WAV は自前デコーダ（決定的）、それ以外は decodeAudioData。 */
async function decodeFile(file: File): Promise<DecodedAudio> {
  const buffer = await file.arrayBuffer();
  if (/\.wav$/i.test(file.name)) {
    try {
      return decodeWav(new Uint8Array(buffer));
    } catch {
      // 自前デコーダで読めない WAV（ADPCM 等）はブラウザに任せる
    }
  }
  if (!sharedAudioContext) {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    sharedAudioContext = new Ctor();
  }
  const audioBuffer = await sharedAudioContext.decodeAudioData(buffer.slice(0));
  const channels: Float32Array[] = [];
  for (let ch = 0; ch < audioBuffer.numberOfChannels; ch++) {
    channels.push(new Float32Array(audioBuffer.getChannelData(ch)));
  }
  return { sampleRate: audioBuffer.sampleRate, channels };
}

/** EdgeTX のファイル名に使える形へ寄せる（拡張子なしのベース名）。 */
function sanitizeBaseName(name: string): string {
  const base = name.replace(/\.[^.]*$/, '').replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '');
  return base || 'sound';
}

function sanitizeLang(lang: string): string {
  const cleaned = lang.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  return cleaned || 'en';
}

export default function SoundStudio({ inventory, onUpsertFile }: Props) {
  const [items, setItems] = useState<SoundItem[]>([]);
  const [lang, setLang] = useState('en');
  const [rate, setRate] = useState<EdgeTxSampleRate>(32000);
  const [trim, setTrim] = useState(false);
  const [normalize, setNormalize] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  async function handleFiles(files: FileList) {
    const added: SoundItem[] = [];
    for (const file of Array.from(files)) {
      const item: SoundItem = {
        id: nextId++,
        file,
        previewUrl: URL.createObjectURL(file),
      };
      added.push(item);
      try {
        item.decoded = await decodeFile(file);
      } catch (e) {
        item.error = `デコード失敗: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
    setItems((prev) => [...prev, ...added]);
  }

  function removeItem(id: number) {
    setItems((prev) => {
      const target = prev.find((i) => i.id === id);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((i) => i.id !== id);
    });
  }

  async function convertAll() {
    setBusy(true);
    setStatus('');
    const outLang = sanitizeLang(lang);
    const usedPaths = new Set<string>();
    let okCount = 0;
    const updates = new Map<number, { path: string; bytes: Uint8Array }>();
    for (const item of items) {
      if (!item.decoded) continue;
      const converted = convertForEdgeTX(item.decoded, { targetRate: rate, trim, normalize });
      const bytes = encodeWav16(converted);
      let base = sanitizeBaseName(item.file.name);
      let path = `SOUNDS/${outLang}/${base}.wav`;
      let n = 2;
      while (usedPaths.has(path)) {
        path = `SOUNDS/${outLang}/${base}_${n}.wav`;
        n++;
      }
      usedPaths.add(path);
      if (inventory) await onUpsertFile(path, bytes);
      updates.set(item.id, { path, bytes });
      okCount++;
    }
    setItems((prev) =>
      prev.map((i) => {
        const u = updates.get(i.id);
        return u ? { ...i, convertedPath: u.path, convertedBytes: u.bytes } : i;
      }),
    );
    setBusy(false);
    setStatus(
      inventory
        ? `${okCount} 件を変換して SD インベントリに書き込みました`
        : `${okCount} 件を変換しました（SD 未読み込みのため、各ファイルのダウンロードのみ可能です）`,
    );
  }

  function download(item: SoundItem) {
    if (!item.convertedBytes || !item.convertedPath) return;
    const copy = new Uint8Array(item.convertedBytes.length);
    copy.set(item.convertedBytes);
    const url = URL.createObjectURL(new Blob([copy.buffer], { type: 'audio/wav' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = item.convertedPath.split('/').pop() ?? 'sound.wav';
    a.click();
    URL.revokeObjectURL(url);
  }

  const readyCount = items.filter((i) => i.decoded).length;

  return (
    <section>
      <h2 className="text-base font-semibold">Sound Studio</h2>
      <p className="mt-2 text-sm text-zinc-400">
        音声ファイルを EdgeTX 用 WAV（モノラル / 16-bit PCM）に変換します。ファームウェアは
        32000 Hz 固定再生で、32000 を割り切るレートしか正しく再生できないため、変換先は
        32000 / 16000 / 8000 Hz から選びます（標準は 32000 Hz）。
      </p>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          onClick={() => fileInputRef.current?.click()}
          className="rounded bg-zinc-800 px-3 py-1.5 text-sm hover:bg-zinc-700"
        >
          音声ファイルを追加
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".wav,.mp3,.ogg,.oga,.flac,audio/*"
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) void handleFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <label className="text-sm text-zinc-300">
          言語フォルダ:
          <input
            value={lang}
            onChange={(e) => setLang(e.target.value)}
            className="ml-1 w-16 rounded bg-zinc-900 px-2 py-1 text-sm"
          />
        </label>
        <label className="text-sm text-zinc-300">
          変換先レート:
          <select
            value={rate}
            onChange={(e) => setRate(Number(e.target.value) as EdgeTxSampleRate)}
            className="ml-1 rounded bg-zinc-900 px-2 py-1 text-sm"
          >
            {EDGETX_SAMPLE_RATES.map((r) => (
              <option key={r} value={r}>
                {r} Hz
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-1 text-sm text-zinc-300">
          <input type="checkbox" checked={trim} onChange={(e) => setTrim(e.target.checked)} />
          無音トリミング
        </label>
        <label className="flex items-center gap-1 text-sm text-zinc-300">
          <input
            type="checkbox"
            checked={normalize}
            onChange={(e) => setNormalize(e.target.checked)}
          />
          ノーマライズ
        </label>
        <button
          onClick={() => void convertAll()}
          disabled={busy || readyCount === 0}
          className="rounded bg-emerald-800 px-3 py-1.5 text-sm hover:bg-emerald-700 disabled:opacity-50"
        >
          変換{inventory ? 'して SD に書き込む' : 'する'}
        </button>
        {busy && <span className="text-sm text-zinc-400">変換中…</span>}
      </div>
      {status && <p className="mt-2 text-sm text-emerald-400">{status}</p>}
      {!inventory && (
        <p className="mt-2 text-sm text-amber-400">
          ⚠ SD が読み込まれていません。変換結果はダウンロードのみ可能です。
        </p>
      )}

      {items.length > 0 && (
        <table className="mt-4 w-full table-auto text-left text-sm">
          <thead>
            <tr className="border-b border-zinc-800 text-zinc-400">
              <th className="py-1 pr-2 font-medium">ファイル</th>
              <th className="py-1 pr-2 font-medium">形式</th>
              <th className="py-1 pr-2 font-medium">プレビュー</th>
              <th className="py-1 font-medium">変換結果</th>
              <th className="py-1" />
            </tr>
          </thead>
          <tbody>
            {items.map((item) => {
              const d = item.decoded;
              const frames = d && d.channels.length > 0 ? d.channels[0].length : 0;
              return (
                <tr key={item.id} className="border-b border-zinc-900 align-top">
                  <td className="break-all py-2 pr-2 font-mono text-xs">{item.file.name}</td>
                  <td className="whitespace-nowrap py-2 pr-2">
                    {item.error ? (
                      <span className="text-red-400">{item.error}</span>
                    ) : d ? (
                      <>
                        {d.sampleRate} Hz / {d.channels.length} ch /{' '}
                        {(frames / d.sampleRate).toFixed(2)} 秒 / ピーク{' '}
                        {d.channels.length > 0 ? peakOf(d.channels[0]).toFixed(2) : '—'}
                      </>
                    ) : (
                      '読み込み中…'
                    )}
                  </td>
                  <td className="py-2 pr-2">
                    {/* 元ファイルのプレビュー再生 */}
                    <audio controls src={item.previewUrl} className="h-8 w-56" />
                  </td>
                  <td className="py-2 pr-2">
                    {item.convertedPath ? (
                      <span className="break-all font-mono text-xs">
                        {inventory ? item.convertedPath : item.convertedPath.split('/').pop()}
                        <button
                          onClick={() => download(item)}
                          className="ml-2 rounded bg-zinc-800 px-2 py-0.5 text-xs hover:bg-zinc-700"
                        >
                          ダウンロード
                        </button>
                      </span>
                    ) : (
                      <span className="text-zinc-500">未変換</span>
                    )}
                  </td>
                  <td className="py-2">
                    <button
                      onClick={() => removeItem(item.id)}
                      className="rounded bg-zinc-900 px-2 py-0.5 text-xs text-zinc-400 hover:bg-zinc-800"
                    >
                      削除
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}
