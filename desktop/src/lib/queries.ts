import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";

import { usePlayer } from "../player/store";
import { api, type Track } from "./api";

export const useTracks = () => useQuery({ queryKey: ["tracks"], queryFn: api.tracks, staleTime: 60_000 });
export const useAlbums = () => useQuery({ queryKey: ["albums"], queryFn: api.albums, staleTime: 60_000 });
export const usePlaylists = () => useQuery({ queryKey: ["playlists"], queryFn: api.playlists });
export const usePlaylist = (id: string) => useQuery({ queryKey: ["playlist", id], queryFn: () => api.playlist(id) });

export function useTrackMap() {
  const { data } = useTracks();
  return useMemo(() => new Map((data ?? []).map((t) => [t.id, t])), [data]);
}

export function useLike() {
  const qc = useQueryClient();
  const patch = usePlayer((s) => s.patchTrack);
  return useMutation({
    mutationFn: ({ id, value }: { id: string; value: number }) => api.like(id, value),
    onMutate: ({ id, value }) => {
      qc.setQueryData<Track[]>(["tracks"], (old) => old?.map((t) => (t.id === id ? { ...t, liked: value } : t)));
      patch(id, { liked: value });
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["playlist"] }),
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
