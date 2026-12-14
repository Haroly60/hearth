// Play an album / artist straight from a card (hover ▶), without opening its page.
import { useCallback } from "react";

import { usePlayer } from "../player/store";
import { type Track } from "./api";
import { nameKey } from "./format";
import { useTracks } from "./queries";

export const albumOrder = (a: Track, b: Track) =>
  (a.disc_no ?? 1) - (b.disc_no ?? 1) || (a.track_no ?? 999) - (b.track_no ?? 999) || a.title.localeCompare(b.title);

/** an artist's library tracks in the order quick play uses: liked first, then newest */
export const artistTracks = (all: Track[], name: string) => {
  const k = nameKey(name);
  return all.filter((t) => t.artists.some((a) => nameKey(a) === k)).sort((a, b) => b.liked - a.liked || b.added_at - a.added_at);
};

export function useQuickPlay() {
  const { data } = useTracks();
  const playContext = usePlayer((s) => s.playContext);
  const album = useCallback(
    (id: string, title: string) => {
      const list = (data ?? []).filter((t) => t.album_id === id).sort(albumOrder);
      playContext(list, null, { source: "album", id, name: title });
    },
    [data, playContext],
  );
  const artist = useCallback(
    (name: string) => {
      playContext(artistTracks(data ?? [], name), null, { source: "artist", id: name, name });
    },
    [data, playContext],
  );
  return { album, artist };
}
