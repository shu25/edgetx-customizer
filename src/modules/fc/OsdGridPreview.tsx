// OSD グリッドプレビュー: FC から読み取った要素位置を、ビデオ方式ごとの
// グリッド（PAL 30×16 / NTSC 30×13 / HD 53×20）に配置して表示する。
// あくまで設定値の可視化であり、実際の OSD 描画の再現ではない。
// 同一セルに複数要素が重なる場合は先頭要素名 + 件数を表示し、
// title 属性に全要素名を出す。

export interface OsdGridItem {
  name: string;
  x: number;
  y: number;
}

export default function OsdGridPreview({
  cols,
  rows,
  items,
}: {
  cols: number;
  rows: number;
  items: OsdGridItem[];
}) {
  const cells = new Map<number, string[]>();
  let outOfBounds = 0;
  for (const item of items) {
    if (item.x < 0 || item.x >= cols || item.y < 0 || item.y >= rows) {
      outOfBounds++;
      continue;
    }
    const key = item.y * cols + item.x;
    const list = cells.get(key) ?? [];
    list.push(item.name);
    cells.set(key, list);
  }
  return (
    <div>
      <div
        className="grid w-full gap-px rounded border border-zinc-700 bg-zinc-800 p-px"
        style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
      >
        {Array.from({ length: cols * rows }, (_, i) => {
          const names = cells.get(i);
          return (
            <div
              key={i}
              title={names ? names.join(', ') : undefined}
              className={
                names
                  ? 'flex h-4 items-center justify-center overflow-hidden bg-sky-900/70 px-px text-[7px] leading-none text-sky-100'
                  : 'h-4 bg-zinc-950/80'
              }
            >
              {names ? (names.length > 1 ? `${names[0]} +${names.length - 1}` : names[0]) : ''}
            </div>
          );
        })}
      </div>
      {outOfBounds > 0 && (
        <p className="mt-1 text-xs text-amber-300">
          グリッド範囲外の座標を持つ要素が {outOfBounds} 件あります（下の表で座標を確認できます）。
        </p>
      )}
    </div>
  );
}
