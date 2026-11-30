export interface Track {
  id: string;
  title: string;
  artists: string[];
  album_id: string | null;
  album: string | null;
  album_artists: string[];
  year: number | null;
  cover: string | null;
  track_no: number | null;
  disc_no: number | null;
  duration_ms: number;
  genre: string | null;
  isrc: string | null;
  explicit: boolean | null;
  version_type: string;
  palette: string[] | null;
  replaygain: number | null;
  loudness: number | null;
  match_status: string;
  match_confidence: number | null;
  added_at: number;
  format: string | null;
  bitrate: number | null;
  lossless: boolean;
  sample_rate: number | null;
  liked: number;
  lyrics: string | null;
}

export interface PlaylistItem extends Track {
  item_id: string;
}

export interface Album {
  id: string;
  title: string;
  artists: string[];
  year: number | null;
  cover: string | null;
  track_count: number;
}

export interface PlaylistSummary {
  id: string;
  name: string;
  description: string;
  cover: string | null;
  count: number;
}

export interface PlaylistFull {
  id: string;
  name: string;
  description: string;
  cover: string | null;
  items: PlaylistItem[];
}

export interface ReviewTrack extends Track {
  proposal: {
    source?: string;
    title?: string;
    artists?: string[];
    album?: string;
    duration_ms?: number;
    reasons?: string[];
  } | null;
}

export interface Job {
  id: string;
  kind: string;
  status: "queued" | "running" | "done" | "error";
  done: number;
  total: number;
  message: string;
}

export interface LibraryInfo {
  library_bytes: number;
  disk_free: number;
  disk_total: number;
  low_space: boolean;
  library_root: string;
  match: Record<string, number>;
  issues: number;
}

export const CORE: string = window.hearth?.coreUrl ?? "http://127.0.0.1:47800";

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(CORE + path, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
  return r.json() as Promise<T>;
}

export const api = {
  health: () => req<{ status: string; version: string; role: string }>("GET", "/health"),
  tracks: () => req<Track[]>("GET", "/library/tracks"),
  albums: () => req<Album[]>("GET", "/library/albums"),
  info: () => req<LibraryInfo>("GET", "/library/info"),
  patchTrack: (id: string, body: Partial<Pick<Track, "title" | "artists" | "genre" | "track_no" | "explicit">>) =>
    req("PATCH", `/tracks/${id}`, body),
  deleteTrack: (id: string) => req("DELETE", `/tracks/${id}`),
  like: (id: string, value: number) => req("PUT", `/likes/${id}`, { value }),
  lyrics: (id: string) =>
    req<{ kind: string; text: string; offset_ms: number; source: string | null }>("GET", `/lyrics/${id}`),
  lyricsOffset: (id: string, offset_ms: number) => req("PUT", `/lyrics/${id}/offset`, { offset_ms }),
  filePath: (id: string) => req<{ path: string | null }>("GET", `/library/file/${id}`),
  playlists: () => req<PlaylistSummary[]>("GET", "/playlists"),
  playlist: (id: string) => req<PlaylistFull>("GET", `/playlists/${id}`),
  createPlaylist: (name: string) => req<{ id: string }>("POST", "/playlists", { name }),
  updatePlaylist: (id: string, body: { name?: string; description?: string }) => req("PATCH", `/playlists/${id}`, body),
  deletePlaylist: (id: string) => req("DELETE", `/playlists/${id}`),
  addToPlaylist: (id: string, track_ids: string[]) => req("POST", `/playlists/${id}/items`, { track_ids }),
  removeFromPlaylist: (id: string, itemId: string) => req("DELETE", `/playlists/${id}/items/${itemId}`),
  movePlaylistItem: (id: string, itemId: string, to_index: number) =>
    req("POST", `/playlists/${id}/items/${itemId}/move`, { to_index }),
  review: () => req<ReviewTrack[]>("GET", "/review"),
  reviewAccept: (id: string) => req("POST", `/review/${id}/accept`),
  reviewKeep: (id: string) => req("POST", `/review/${id}/keep`),
  importFolder: (path: string) => req<{ job_id: string }>("POST", "/library/import", { path }),
  jobs: () => req<Job[]>("GET", "/jobs"),
  playEvent: (ev: {
    track_id: string;
    started_at: number;
    listened_ms: number;
    duration_ms: number;
    end_reason: "finished" | "skipped" | "stopped" | "next_auto";
    source: string;
    context_id: string | null;
  }) => req("POST", "/play_events", ev),
};

export const streamUrl = (id: string) => `${CORE}/stream/${id}`;
export const coverUrl = (hash: string | null | undefined, size?: number) =>
  hash ? `${CORE}/covers/${hash}${size ? `?size=${size}` : ""}` : null;
