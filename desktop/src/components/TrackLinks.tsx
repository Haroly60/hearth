// The track that plays, by name: the title leads to its album, each artist to their page, a right click opens the menu of what is under it.
// One for the player bar, the full-screen player and the queue.
import { Fragment } from "react";

import type { Track } from "../lib/api";
import type { Credits } from "../lib/credits";
import { useNav } from "../lib/nav";
import { useMenu } from "./ContextMenu";
import { CreditTitle } from "./CreditTitle";

/** Any page change folds the full-screen player (lib/nav.ts). */
export function TitleLink({ t, c, className = "" }: { t: Track; c: Credits; className?: string }) {
  const onContextMenu = (e: React.MouseEvent) => useMenu.getState().show(e, [t]);
  if (!t.album_id)
    return (
      <span className={className} onContextMenu={onContextMenu}>
        <CreditTitle c={c} />
      </span>
    );
  return (
    <button className={`${className} title-link`} title={t.album ? `К альбому «${t.album}»` : undefined} onClick={() => useNav.getState().go({ page: "album", id: t.album_id! })} onContextMenu={onContextMenu}>
      <CreditTitle c={c} />
    </button>
  );
}

/** Each artist is a link of its own (a feat used to lead only to the first one). `rowMenu`: the right click is the row's (several are selected). */
export function ArtistLinks({ artists, rowMenu }: { artists: string[]; rowMenu?: boolean }) {
  return artists.map((a, k) => (
    <Fragment key={a}>
      {k > 0 && ", "}
      <button data-hit className="hover:text-fg hover:underline" onClick={() => useNav.getState().go({ page: "artist", name: a })} onContextMenu={rowMenu ? undefined : (e) => useMenu.getState().showArtist(e, a)}>
        {a}
      </button>
    </Fragment>
  ));
}
