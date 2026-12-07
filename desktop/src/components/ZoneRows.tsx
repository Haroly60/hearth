// The blocks of a page whose layout has pairs («Главная», «Поток»): one under another, two of a pair side by side. Each half
// is a container of its own, so a block inside lays itself out by the half's width. A half with nothing to show gives
// its place to the other; a narrow page puts them one under another again.
import { Fragment } from "react";

import type { Item } from "../lib/layout";

/** `gap`: between the two when they stand one under another (blocks without a margin of their own) */
export function ZoneRows({ rows, render, gap = "" }: { rows: Item[][]; render: (i: Item) => React.ReactNode; gap?: string }) {
  return rows.map((r) =>
    r.length === 1 ? (
      <Fragment key={r[0].id}>{render(r[0])}</Fragment>
    ) : (
      // the padding: a block narrower than 700 px has smaller margins, the edges stay in line with the whole-width ones
      <div key={r[0].id} data-pair className={`flex items-start @max-[1416px]:px-2 @max-[700px]:flex-col @max-[700px]:px-0 ${gap}`}>
        {r.map((i) => (
          <div key={i.id} className="@container min-w-0 flex-1 empty:hidden @max-[700px]:w-full @max-[700px]:flex-none">
            {render(i)}
          </div>
        ))}
      </div>
    ),
  );
}
