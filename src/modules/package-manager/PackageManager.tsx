import { useState } from 'react';
import type { SdInventory } from '../../core/file-system/inventory';
import {
  loadInstallRecords,
  uninstallPackage,
  type InstallRecord,
} from '../../core/packages/installer';
import { browserStore } from '../../core/packages/storage';

interface Props {
  inventory: SdInventory | null;
  onReplaceInventory: (next: SdInventory) => void;
}

const TYPE_LABEL: Record<InstallRecord['type'], string> = {
  lua: 'Lua',
  theme: 'テーマ',
  sound: '音声',
  image: '画像',
  model: 'モデル',
  other: 'その他',
};

export default function PackageManager({ inventory, onReplaceInventory }: Props) {
  const [records, setRecords] = useState<InstallRecord[]>(() =>
    loadInstallRecords(browserStore),
  );
  const [busyName, setBusyName] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  async function doUninstall(record: InstallRecord) {
    if (!inventory) return;
    setBusyName(record.name);
    setError('');
    setMessage('');
    try {
      const { inventory: next } = await uninstallPackage(
        { store: browserStore },
        record.name,
        inventory,
      );
      onReplaceInventory(next);
      setRecords(loadInstallRecords(browserStore));
      setMessage(
        `${record.name} をアンインストールしました（上書きされていたファイルは元の内容に復元されます）`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyName(null);
    }
  }

  return (
    <section>
      <h2 className="text-base font-semibold">Package Manager</h2>
      <p className="mt-1 text-sm text-zinc-400">
        Customizer のマニフェスト経由でインストールしたパッケージの一覧です。
        テーマや音声パックも、対応するマニフェストが用意されればここに表示されます。
      </p>

      {!inventory && (
        <p className="mt-3 text-sm text-amber-400">
          ⚠ SD カードが読み込まれていません。アンインストール（ファイルの撤去・復元）には
          SD カードの読み込みが必要です
        </p>
      )}
      {message && <p className="mt-3 text-sm text-emerald-400">{message}</p>}
      {error && <p role="alert" className="mt-3 text-sm text-red-400">{error}</p>}

      {records.length === 0 ? (
        <p className="mt-6 text-sm text-zinc-500">
          インストール済みパッケージはありません（Lua Library からインストールできます）
        </p>
      ) : (
        <div className="mt-4 space-y-3">
          {records.map((record) => (
            <article
              key={record.name}
              className="rounded border border-zinc-800 bg-zinc-950 p-4"
            >
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h3 className="text-sm font-semibold">{record.name}</h3>
                <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-xs">
                  {TYPE_LABEL[record.type]}
                </span>
                <span className="text-xs text-zinc-400">v{record.version}</span>
                <span className="text-xs text-zinc-500">
                  {new Date(record.installedAt).toLocaleString('ja-JP')} にインストール
                </span>
              </div>
              <dl className="mt-2 space-y-0.5 text-xs text-zinc-400">
                <div>作者: {record.author}</div>
                <div>ライセンス: {record.license}</div>
                <div>
                  配布元:{' '}
                  <a
                    href={record.source}
                    target="_blank"
                    rel="noreferrer"
                    className="text-sky-400 underline"
                  >
                    {record.source}
                  </a>
                </div>
                <div>ファイル: {record.files.length} 件</div>
              </dl>
              <ul className="mt-1 list-inside list-disc text-xs text-zinc-500">
                {record.files.map((f) => (
                  <li key={f.dest}>
                    {f.dest}
                    {f.backupBase64 !== null && '（上書き・バックアップあり）'}
                  </li>
                ))}
              </ul>
              <button
                onClick={() => void doUninstall(record)}
                disabled={!inventory || busyName !== null}
                className="mt-3 rounded bg-zinc-800 px-3 py-1.5 text-sm hover:bg-zinc-700 disabled:opacity-50"
              >
                {busyName === record.name ? '処理中…' : 'アンインストール'}
              </button>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
