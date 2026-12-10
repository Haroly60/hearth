import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";

import { usePlayer } from "../player/store";
import { onLike } from "./flow";
import { nameKey } from "./format";
import { api, type OrderScope, type Track } from "./api";

export const useTracks = () => useQuery({ queryKey: ["tracks"], queryFn: api.tracks, staleTime: 60_000 });
/** Track ids in the user's own order. Under ["tracks"]: whatever refreshes the library refreshes it too. */
export const useTrackOrder = (scope: OrderScope) =>
  useQuery({ queryKey: ["tracks", "order", scope], queryFn: () => api.trackOrder(scope), staleTime: 60_000 });
export const useAlbums = () => useQuery({ queryKey: ["albums"], queryFn: api.albums, staleTime: 60_000 });
export const usePlaylists = () => useQuery({ queryKey: ["playlists"], queryFn: api.playlists });
export const usePlaylist = (id: string) => useQuery({ queryKey: ["playlist", id], queryFn: () => api.playlist(id) });

export const useTrackStats = () => useQuery({ queryKey: ["track-stats"], queryFn: api.trackStats, staleTime: 60_000 });

export function useTrackMap() {
  const { data } = useTracks();
  return useMemo(() => new Map((data ?? []).map((t) => [t.id, t])), [data]);
}

/** Artist picture by nameKey: most common cover of their SOLO tracks (album tracks too), else of any track.
 *  Same rule as Core `dedup.artist_covers`. */
export function useArtistCovers() {
  const { data } = useTracks();
  return useMemo(() => {
    const solo = new Map<string, Map<string, number>>();
    const any = new Map<string, Map<string, number>>();
    const bump = (m: Map<string, Map<string, number>>, k: string, c: string) => {
      const e = m.get(k) ?? new Map<string, number>();
      e.set(c, (e.get(c) ?? 0) + 1);
      m.set(k, e);
    };
    for (const t of data ?? []) {
      if (!t.cover) continue;
      const keys = [...new Set(t.artists.map(nameKey))];
      for (const k of keys) {
        bump(any, k, t.cover);
        if (keys.length === 1) bump(solo, k, t.cover);
      }
    }
    const best = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1])[0][0];
    return new Map([...any].map(([k, m]) => [k, best(solo.get(k) ?? m)]));
  }, [data]);
}

export const useIngest = () =>
  useQuery({ queryKey: ["ingest"], queryFn: api.ingestList, refetchInterval: (q) => (q.state.data?.some((i) => ["queued", "resolving", "searching", "downloading"].includes(i.status)) ? 2000 : false) });

export const useSyncStatus = () =>
  useQuery({ queryKey: ["sync"], queryFn: api.syncStatus, refetchInterval: (q) => (q.state.data?.running ? 2000 : 30_000) });
export const useDedup = () => useQuery({ queryKey: ["dedup"], queryFn: api.dedup, staleTime: 30_000 });
export const useFavorites = () => useQuery({ queryKey: ["favorites"], queryFn: api.favorites });

/** [isFavourite, toggle] for an artist (by name) or album (by id). */
export function useFavorite(kind: "artist" | "album", key: string, name: string): [boolean, () => void] {
  const qc = useQueryClient();
  const { data } = useFavorites();
  const k = kind === "artist" ? key.trim().toLowerCase() : key;
  const on = !!data?.some((f) => f.kind === kind && f.key === k);
  const m = useMutation({
    mutationFn: (v: number) => api.setFavorite(kind, key, name, v),
    onSettled: () => qc.invalidateQueries({ queryKey: ["favorites"] }),
  });
  return [on, () => m.mutate(on ? 0 : 1)];
}

/** «Любимое» for one track (`id`) or for several at once (`ids`: a Ctrl-selection), the same way for both. */
export type LikeArgs = { id: string; value: number } | { ids: string[]; value: number };
const likeIds = (a: LikeArgs) => ("ids" in a ? a.ids : [a.id]);

export function useLike() {
  const qc = useQueryClient();
  const patch = usePlayer((s) => s.patchTrack);
  return useMutation({
    mutationFn: async (a: LikeArgs) => {
      for (const id of likeIds(a)) await api.like(id, a.value);
    },
    onMutate: (a) => {
      const ids = new Set(likeIds(a));
      const value = a.value;
      qc.setQueryData<Track[]>(["tracks"], (old) => old?.map((t) => (ids.has(t.id) ? { ...t, liked: value } : t)));
      for (const id of ids) {
        const t = usePlayer.getState().queue.find((q) => q.id === id);
        if (t) onLike(t, value);
        patch(id, { liked: value, ...(value > 0 && t?.preview ? { preview: false } : {}) });
      }
    },
    onSettled: () => {
      for (const k of ["playlist", "flow", "tracks", "albums", "favorites"]) qc.invalidateQueries({ queryKey: [k] });
    },
  });
}

/** «В библиотеку» for a «Поток» find (cached, not in the library yet). */
export function useAddFromFlow() {
  const qc = useQueryClient();
  const patch = usePlayer((s) => s.patchTrack);
  return useMutation({
    mutationFn: (id: string) => api.flowReact(id, "add"),
    onMutate: (id) => patch(id, { preview: false }),
    onSettled: () => {
      for (const k of ["tracks", "albums", "flow"]) qc.invalidateQueries({ queryKey: [k] });
    },
  });
}

export function useAddToPlaylist() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ playlistId, trackIds }: { playlistId: string; trackIds: string[] }) =>
      api.addToPlaylist(playlistId, trackIds),
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["playlist", v.playlistId] });
      qc.invalidateQueries({ queryKey: ["playlists"] });
    },
  });
}
