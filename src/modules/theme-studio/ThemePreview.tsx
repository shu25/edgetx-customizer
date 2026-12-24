import { colorToCss } from '../../core/themes/theme';

interface Props {
  /** 編集モデル（13 色すべてに値があること） */
  colors: Record<string, number>;
  themeName: string;
}

/**
 * カラー機の画面を模したモック UI。テーマ色だけで描画し、
 * 色の組み合わせ（背景/テキスト/フォーカス/警告など）を目視確認できるようにする。
 * 実機の画面レイアウトを再現するものではない。
 */
export default function ThemePreview({ colors, themeName }: Props) {
  const c = (key: string) => colorToCss(colors[key] ?? 0);
  return (
    <div
      className="w-full overflow-hidden rounded border border-zinc-700 text-[11px] leading-tight"
      style={{ backgroundColor: c('SECONDARY3'), color: c('PRIMARY1'), aspectRatio: '480 / 272' }}
    >
      {/* タイトルバー */}
      <div
        className="flex items-center justify-between px-2 py-1 font-semibold"
        style={{ backgroundColor: c('PRIMARY3'), color: c('PRIMARY2') }}
      >
        <span>EdgeTX</span>
        <span className="max-w-[40%] truncate font-normal">{themeName || 'テーマ名'}</span>
        <span>12:00 ▂▄▆ 98%</span>
      </div>

      <div className="flex gap-2 p-2">
        {/* メニューリスト */}
        <ul className="w-[38%] shrink-0 space-y-1">
          <li
            className="rounded px-2 py-1 font-semibold"
            style={{ backgroundColor: c('FOCUS'), color: c('PRIMARY2') }}
          >
            モデル設定
          </li>
          <li className="rounded px-2 py-1">ラジオ設定</li>
          <li className="rounded px-2 py-1">テレメトリ</li>
          <li className="rounded px-2 py-1" style={{ color: c('DISABLED') }}>
            無効な項目
          </li>
        </ul>

        {/* 設定パネル */}
        <div
          className="min-w-0 flex-1 rounded p-2"
          style={{ backgroundColor: c('PRIMARY2') }}
        >
          <div className="flex items-center justify-between">
            <span>受信機電圧</span>
            <span
              className="rounded border px-1.5 py-0.5 font-mono"
              style={{ borderColor: c('EDIT'), color: c('EDIT') }}
            >
              7.4V
            </span>
          </div>
          <p className="mt-1.5 font-semibold" style={{ color: c('WARNING') }}>
            ⚠ スロットルが下がっていません
          </p>
          {/* グラフ */}
          <svg viewBox="0 0 100 36" className="mt-1.5 h-9 w-full" aria-hidden>
            {[9, 18, 27].map((y) => (
              <line key={y} x1="0" y1={y} x2="100" y2={y} stroke={c('SECONDARY2')} strokeWidth="0.5" />
            ))}
            <polyline
              points="0,28 20,22 40,24 60,12 80,14 100,6"
              fill="none"
              stroke={c('FOCUS')}
              strokeWidth="1.8"
            />
          </svg>
          <div className="mt-1.5 flex items-center gap-1.5">
            <span
              className="rounded px-2 py-0.5 font-semibold"
              style={{ backgroundColor: c('SECONDARY1'), color: c('PRIMARY2') }}
            >
              OK
            </span>
            <span
              className="rounded px-2 py-0.5 font-semibold"
              style={{ backgroundColor: c('ACTIVE'), color: c('PRIMARY1') }}
            >
              有効
            </span>
            <span
              className="ml-auto rounded px-2 py-0.5"
              style={{ backgroundColor: c('QM_BG'), color: c('QM_FG') }}
            >
              QM (2.12+)
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
