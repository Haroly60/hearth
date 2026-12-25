import type { FlowSeed } from "./flow";

/** «Найти оригинал»: the catalog's release for a re-uploaded track */
export interface OriginalPick {
  source: string;
  id: string;
  title: string;
  artists: string[];
  album: string | null;
  year: number | null;
  duration_ms: number;
  isrc: string | null;
  explicit: boolean | null;
  cover_url: string | null;
  score: number;
  reasons: string[];
}
export interface OriginalRow {
  track_id: string;
  title: string;
  artists: string[];
  duration_ms: number;
  candidate: OriginalPick | null;
}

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
  /** the file is a sped-up upload: played at this speed, pitch with it (Core: ingest/speedcheck.py) */
  play_rate?: number | null;
  /** …sped up with the pitch kept: Core streams a copy stretched by this (library/tempofix.py); the player sees nothing */
  play_tempo?: number | null;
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
  /** «Предпрослушивание»: downloaded for «Поток», not in the library yet */
  preview?: boolean;
  /** from a YouTube video, still tied to its uploader's channel (the album offers «Найти оригинал») */
  yt?: boolean;
  /** file hash prefix: part of the stream URL */
  file?: string | null;
}

export interface DedupArtistGroup {
  key: string;
  suggested: string;
  variants: { name: string; count: number }[];
}

export interface DedupTrack {
  id: string;
  title: string;
  artists: string[];
  album: string | null;
  duration_ms: number;
  format: string | null;
  bitrate: number | null;
  lossless: boolean;
  path: string | null;
  liked: number;
  match_status: string;
}

export interface DedupInfo {
  artists: DedupArtistGroup[];
  tracks: { key: string; keep: string; tracks: DedupTrack[] }[];
  aliases: { key: string; name: string; variants: string[] }[];
  albums: {
    key: string;
    target: string;
    albums: { id: string; title: string; artists: string[]; year: number | null; cover: string | null; tracks: number }[];
  }[];
}

export interface SyncStatus {
  role: "hub" | "node";
  device_name: string;
  running: boolean;
  listening: boolean;
  listen_error: string | null;
  sync_port: number;
  addresses: string[];
  /** the program file the Windows firewall asks about */
  program: string;
  hubs: { device_id: string; name: string; url: string; online: boolean | null; last_sync_at: number | null; last_error: string | null }[];
  devices: { device_id: string; name: string; last_seen_at: number | null }[];
  last_report: { pushed: number; pulled: number; downloaded: number; uploaded: number; removed: number; errors: string[] } | null;
}

export interface PairRequest {
  id: string;
  kind: "device" | "friend";
  name: string;
  platform: string;
  address: string;
}

export interface FriendOptions {
  enabled: boolean;
  /** upload speed outside the local network, KB/s; 0 = no limit */
  limit_kb: number;
  battery_pause: boolean;
  cpu_pause: boolean;
  cpu_pct: number;
}

export interface FriendsStatus extends FriendOptions {
  paused: "battery" | "cpu" | null;
  friends: { device_id: string; name: string; online: boolean; denied: boolean; last_seen_at: number | null; got: number; given: number }[];
}

/** tracks a friend sent («Отправить другу»): taken only after a yes */
export interface FriendOffer {
  id: string;
  from: string;
  status: "waiting" | "loading" | "done" | "failed";
  done: number;
  total: number;
  size: number;
  error: string | null;
  tracks: { title: string; artists: string[]; album: string | null; duration_ms: number }[];
}

export interface RegroupAlbum {
  deezer_id: number;
  title: string;
  artist: string;
  record_type: string;
  year: number | null;
  cover_url: string | null;
  already: number;
  moves: { track_id: string; title: string; from_album: string | null; track_no: number | null }[];
}

export interface Discovery {
  deezer_id: number;
  title: string;
  artist: string;
  album: string | null;
  cover: string | null;
  duration_ms: number;
  score: number;
  why: string[];
}

export interface FlowStatus {
  /** a mood wave waits for the library to be measured: [done, enough] */
  listening?: [number, number] | null;
  buffer: number; // unheard finds in the cache
  target: number;
  cached: number;
  bytes: number;
  limit_bytes: number;
  loading: number;
  filling_here: boolean;
  /** human message («Не удалось подготовить…»); the raw exception is only in error_detail */
  error: string | null;
  error_detail: string | null;
  /** seconds to the next automatic try */
  retry_in: number | null;
}

/** A Deezer album / release (not necessarily in the library): «послушать альбом, не скачивая». */
/** lists with the user's own order: «Треки» and «Любимые» */
export type OrderScope = "library" | "liked";

export interface ArtistAbout {
  id: number;
  name: string;
  url: string;
  bio: string[];
  links: { label: string; url: string }[];
  image: string | null;
  header: string | null;
  aliases: string[];
}

/** Genius did not answer a moment ago: why, and in how many seconds it is asked again */
export interface GeniusDown {
  down: string;
  retry_in: number;
}

export interface DzAlbumCard {
  /** the album's id in its source (Deezer album / SoundCloud set) */
  deezer_id: number;
  /** shared: a list from a friend, the ids are its own */
  source?: "soundcloud" | "shared";
  url?: string | null;
  title: string;
  artist: string;
  cover: string | null;
  cover_small: string | null;
  release_date: string | null;
  record_type: string | null;
  nb_tracks: number | null;
  explicit: boolean | null;
  /** a SoundCloud set that plays faster (pct > 0) / slower than the store's album, and that album */
  altered?: { deezer_id: number; title: string; pct: number } | null;
  in_library?: boolean;
  /** library tracks of this release (artist page); partial = some, not all */
  owned_count?: number;
  partial?: boolean;
  new?: boolean;
  /** hidden by the user as «не этого исполнителя» (artist page: under «Скрытые») */
  hidden?: boolean;
  /** looks like a namesake's release (Core: _mark_namesakes): why. Folded on the artist page, not hidden */
  suspect?: string;
  /** a SoundCloud set the store has no album of (search) */
  exclusive?: boolean;
}

export interface DzTrack {
  deezer_id: number;
  position: number;
  title: string;
  artists: string[];
  duration_ms: number;
  explicit: boolean | null;
  preview: string | null;
  track_id: string | null;
  in_library: boolean;
  track: Track | null;
  /** a track of a shared list has its own cover */
  cover?: string | null;
}

export interface DzAlbum extends DzAlbumCard {
  artists: string[];
  genres: string[];
  tracks: DzTrack[];
  in_library_count: number;
}

export interface ListenWhy {
  /** the song is on SoundCloud, but under DRM: it can only be heard there */
  drm_url: string | null;
  /** a source was silent: searching again makes sense in so many seconds */
  later_s: number | null;
  silent: string[];
  asked: string[];
  /** YouTube turned this address away: the song there (`there`), or a search for it */
  yt?: { url: string; there: boolean } | null;
  /** the search itself broke */
  broke: boolean;
}

export interface ListenState {
  deezer_id: number;
  track_id: string | null;
  status: string;
  reason: string | null;
  track: Track | null;
  /** what Core is doing with it now («ищу во всех источниках», «проверяю цензуру: версий 3») */
  stage?: string;
  /** the censorship comparison is taking long: «Играть сейчас» may cut it short */
  hurry?: boolean;
  /** status «offer»: the original was not found, this version waits for the user's yes */
  offer?: { kind: "censored" | "quality" | "unsure" | "other"; text: string; source: string | null; title: string | null; bitrate: number | null; reasons: string[];
    /** a source refused us during the search: the asked version may be there (it is searched again later) */
    down?: string | null };
  /** not found: what can be done about it */
  why?: ListenWhy;
  /** ready, but not the original: «с цензурой», «в худшем качестве» */
  note?: string | null;
}

/** a list a friend sent («Поделиться»), as a card */
export interface SharedCard {
  id: number;
  kind: "" | "album" | "playlist";
  name: string;
  count: number;
  /** the track's title when there is only one */
  title: string;
  covers: string[];
  created_at: number;
  /** the own playlist made of it by «Добавить к себе» */
  playlist_id: string | null;
}
export interface SharedTrack extends DzTrack {
  album: string | null;
  /** not in the Deezer catalogue any more, and only its number came */
  gone: boolean;
  /** of the search started by «Добавить» */
  status: string | null;
  reason: string | null;
}
export interface SharedPage extends SharedCard {
  tracks: SharedTrack[];
  parts: number;
  missing_parts: number[];
  /** names still to come from Deezer */
  unnamed: number;
  filling: boolean;
  /** Deezer does not answer */
  silent: boolean;
  /** the music itself came, in a file */
  file: boolean;
  adding: boolean;
}

export interface CoreSettings {
  /** «Слушать целиком», only a worse version found: ask, play it at once, or skip the track */
  listen_fallback: "ask" | "play" | "skip";
  lyrics_extra_sources: boolean;
  artist_photos: boolean;
  /** which one first; the other when it has no photo */
  artist_photo_source: "genius" | "deezer";
  mirrors_enabled: boolean;
  /** «Не та версия» also writes down what was tried, for the report */
  beta_tester: boolean;
  /** closed while music plays: only the window goes */
  keep_playing: boolean;
  /** Ctrl+Alt+← / → / Space over any program */
  global_keys: boolean;
}

export interface LyricsData {
  kind: string;
  text: string;
  offset_ms: number;
  source: string | null;
  /** never looked up, or the last look found nothing synced >30 days ago */
  retry?: boolean;
}

export interface FlowHistoryItem {
  id: string;
  track_id: string | null;
  deezer_id: number | null;
  title: string;
  artists: string[];
  album: string | null;
  cover: string | null;
  duration_ms: number;
  event: string;
  played_at: number;
  state: "cached" | "library" | "gone";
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
  /** what the library itself knows; the store's word (libraryAlbumRemote) is better */
  kind: "single" | "ep" | "album";
  /** a single whose song is also on this library album: not shown apart (Главная, artist page) */
  absorbed_into?: string | null;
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

export interface FavoriteItem {
  kind: "artist" | "album";
  key: string;
  name: string;
  sub: string;
  cover: string | null;
}

/** «Библиотека» → «Удалённые»: deleted on any device in the last 30 days, can come back */
export interface TrashTrack {
  id: string;
  title: string;
  artists: string[];
  album: string | null;
  cover: string | null;
  duration_ms: number;
  deleted_at: number;
  device: string | null;
  here: boolean;
}

/** «Поиск» → «На SoundCloud»: a single upload (a cover, a song only released there) */
/** «Поиск» → «Видео с YouTube»: a plain YouTube upload (not YouTube Music). */
export interface YtTrack {
  id: string;
  title: string;
  artists: string[];
  uploader: string;
  duration_ms: number;
  cover: string | null;
  url: string;
  track_id: string | null;
  channel_id?: string | null;
  /** a piece of a song (a snippet), on a channel's page */
  short?: boolean;
}

/** A YouTube author (a channel): who uploaded the videos. */
export interface YtChannel {
  id: string;
  name: string;
  handle: string | null;
  followers: number | null;
}

export interface ScTrack {
  id: number;
  title: string;
  artists: string[];
  uploader: string;
  duration_ms: number;
  cover: string | null;
  url: string | null;
  track_id: string | null;
  /** the artist's own upload of a song the store does not have */
  exclusive?: boolean;
  /** exclusive and out within the last two months */
  new?: boolean;
}

export interface GeniusSong {
  genius_id: number;
  title: string;
  artists: string[];
  year: number | null;
  cover_url: string | null;
  track_id: string | null;
  in_library: boolean;
}

export interface SongOption {
  title: string;
  artists: string[];
  album: string | null;
  year: number | null;
  duration_ms: number;
  explicit: boolean | null;
  deezer_id: string | null;
  preview: string | null;
  cover_url: string | null;
  in_library: boolean;
  /** the same song in the library */
  track_id: string | null;
  album_id: number | null;
}

export type ComplaintKind = "censor" | "short" | "speed" | "wrong" | "other";

export interface Version {
  key: string;
  source: string;
  title: string | null;
  by: string | null;
  duration_ms: number;
  bitrate: number | null;
  url: string | null;
  why: string[];
}

/** «Не та версия»: what is wrong with a track's file and how the search for another one goes */
export interface Complaint {
  id: string;
  track_id: string | null;
  item_id: string | null;
  title: string;
  artists: string[];
  kind: ComplaintKind;
  detail: string | null;
  at_ms: number | null;
  /** found = already swapped, «теперь нормально?»; review = Hearth is not sure, not swapped */
  status: "searching" | "found" | "review" | "not_found";
  message: string | null;
  stage: string | null;
  track: Track | null;
  found: Version | null;
  versions: (Version & { refused: boolean })[];
}

/** «Не та версия» → «Цензура» → «Не уверен, проверь сам» on one track: how it goes, what came out (Core: pipeline.check_result) */
export interface CensorCheck {
  id: string;
  result: "waiting" | "checking" | "replaced" | "lost" | "unsure" | "clean" | "unknown" | "settled" | "failed";
  lost: number;
  /** other copies of the same recording it was compared with */
  compared: number;
  /** the first word that differs */
  at_ms: number | null;
  reason: string | null;
  stage: string | null;
  track: Track | null;
}

export interface IngestItem {
  id: string;
  query: string;
  origin: string;
  status: "queued" | "resolving" | "searching" | "downloading" | "review" | "done" | "not_found" | "failed" | "rejected" | "proposed";
  score: number | null;
  reasons_json: string[] | null;
  canon_json: { title: string; artists: string[]; album: string | null; duration_ms: number; explicit: boolean | null; extra?: { again_of?: string } } | null;
  candidate_json: {
    /** the song was searched for again while an offer waited: what that gave */
    again?: { at: number; found: "same" | "other" | "none"; why: string | null };
    /** not found, and so many versions are left out because the user refused them */
    refused?: number;
    /** nothing was downloaded: this library track is the same song */
    already?: string;
    source?: string;
    title?: string;
    artists?: string[];
    duration_ms?: number;
    bitrate?: number | null;
    lossless?: boolean;
    official?: boolean;
    fingerprint?: number | null;
    extra?: { video_title?: string; uploader?: string };
  } | null;
  replace_track_id: string | null;
  track_id: string | null;
  error: string | null;
  created_at: number;
  updated_at: number;
}

export const CORE: string = window.hearth?.coreUrl ?? "http://127.0.0.1:47800";

/** `limitMs`: give up after it (the user waits for this answer) */
async function req<T>(method: string, path: string, body?: unknown, limitMs?: number): Promise<T> {
  const r = await fetch(CORE + path, {
    method,
    signal: limitMs ? AbortSignal.timeout(limitMs) : undefined,
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
  return r.json() as Promise<T>;
}

export const api = {
  health: () => req<{ status: string; version: string; role: string }>("GET", "/health"),
  tracks: () => req<Track[]>("GET", "/library/tracks"),
  tracksByIds: (ids: string[]) => req<Track[]>("POST", "/library/tracks/by-ids", { ids }, 10_000),
  albums: () => req<Album[]>("GET", "/library/albums"),
  info: () => req<LibraryInfo>("GET", "/library/info"),
  /** the track's release by hand: it moves to that album, or its own lone album is renamed */
  patchRelease: (id: string, body: { album: string; album_artists: string[]; year: number | null }) =>
    req<{ album_id: string }>("PATCH", `/tracks/${id}/release`, body),
  patchTrack: (id: string, body: Partial<Pick<Track, "title" | "artists" | "genre" | "track_no" | "explicit">>) =>
    req("PATCH", `/tracks/${id}`, body),
  deleteTrack: (id: string) => req("DELETE", `/tracks/${id}`),
  playbackError: (track_id: string, error: string, context?: string) =>
    req<{ ok: boolean }>("POST", "/client/playback-error", { track_id, error, context }),
  trash: () => req<TrashTrack[]>("GET", "/library/trash"),
  restoreTracks: (ids: string[]) => req<{ restored: number }>("POST", "/library/restore", { ids }),
  removeTracks: (ids: string[]) => req<{ removed: number }>("POST", "/library/remove", { ids }),
  missingFiles: () => req<{ id: string; title: string; artists: string[]; reason: string; path: string }[]>("GET", "/library/missing"),
  pendingDeletes: () => req<{ track_id: string; title: string; artists: string[]; device: string; at: number }[]>("GET", "/peers/pending-deletes"),
  resolvePending: (ids: string[], action: "delete" | "keep") => req("POST", "/peers/pending-deletes", { ids, action }),
  like: (id: string, value: number) => req("PUT", `/likes/${id}`, { value }),
  lyrics: (id: string) => req<LyricsData>("GET", `/lyrics/${id}`),
  /** auto: the background re-check (cached responses); otherwise «Найти ещё раз» (fresh) */
  lyricsRefetch: (id: string, auto = false) => req<LyricsData>("POST", `/lyrics/${id}/refetch${auto ? "?auto=true" : ""}`),
  lyricsOffset: (id: string, offset_ms: number) => req("PUT", `/lyrics/${id}/offset`, { offset_ms }),
  artistPhotos: () =>
    req<{
      enabled: boolean;
      have: string[];
      /** key → the shown photo's time: part of its address, so it is cached until it changes */
      ver?: Record<string, number>;
      user: string[];
      source?: string;
      pending?: number;
      genius?: GeniusDown | null;
      genius_failed?: boolean;
      genius_key?: boolean;
    }>("GET", "/artists/photos"),
  geniusKey: (token: string) => req<{ ok: boolean; why: string; key: boolean }>("PUT", "/genius/key", { token }),
  geniusCheck: () => req<{ ok: boolean; why: string; key: boolean }>("GET", "/genius/check"),
  uploadArtistPhoto: (name: string, file: Blob) =>
    fetch(`${CORE}/artists/${encodeURIComponent(name)}/photo`, { method: "PUT", body: file }).then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
    }),
  setAlbumCover: (id: string, file: Blob) =>
    fetch(`${CORE}/albums/${encodeURIComponent(id)}/cover`, { method: "PUT", body: file }).then(async (r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return (await r.json()) as { cover: string };
    }),
  removeAlbumCover: (id: string) => req("DELETE", `/albums/${encodeURIComponent(id)}/cover`),
  resetArtistPhoto: (name: string) => req("DELETE", `/artists/${encodeURIComponent(name)}/photo`),
  shareLink: (track_ids: string[], name: string, kind: SharedCard["kind"]) => req<{ parts: string[] }>("POST", "/share/link", { track_ids, name, kind }),
  shareFile: (track_ids: string[], name: string, kind: SharedCard["kind"], path: string) =>
    req<{ path: string; tracks: number; missing: number; size: number }>("POST", "/share/file", { track_ids, name, kind, path }),
  sharedOpen: (from: { text: string } | { path: string }) => req<{ id: number }>("POST", "/shared", from),
  sharedLists: () => req<SharedCard[]>("GET", "/shared"),
  shared: (id: number) => req<SharedPage>("GET", `/shared/${id}`),
  sharedRemove: (id: number) => req("DELETE", `/shared/${id}`),
  /** all the tracks, or only these */
  sharedAdd: (id: number, keys?: number[]) => req<{ playlist_id: string | null }>("POST", `/shared/${id}/add`, { keys: keys ?? null }),
  playerState: () => req<{ playing: boolean; keep: boolean; told: boolean; desk: boolean; tray: boolean; heard?: object | null; /** global keys another program holds; null: the system has none to give */ taken: string[] | null }>("GET", "/player/state"),
  coreSettings: () => req<CoreSettings>("GET", "/settings"),
  patchCoreSettings: (v: Partial<CoreSettings>) => req<CoreSettings>("PATCH", "/settings", v),
  filePath: (id: string) => req<{ path: string | null }>("GET", `/library/file/${id}`),
  playlists: () => req<PlaylistSummary[]>("GET", "/playlists"),
  playlist: (id: string) => req<PlaylistFull>("GET", `/playlists/${id}`),
  createPlaylist: (name: string) => req<{ id: string }>("POST", "/playlists", { name }),
  updatePlaylist: (id: string, body: { name?: string; description?: string }) => req("PATCH", `/playlists/${id}`, body),
  deletePlaylist: (id: string) => req("DELETE", `/playlists/${id}`),
  setPlaylistCover: async (id: string, file: Blob) => {
    const r = await fetch(`${CORE}/playlists/${id}/cover`, { method: "PUT", body: file });
    if (!r.ok) throw new Error((await r.json().catch(() => null))?.detail ?? `HTTP ${r.status}`);
  },
  clearPlaylistCover: (id: string) => req("DELETE", `/playlists/${id}/cover`),
  addToPlaylist: (id: string, track_ids: string[]) => req<{ added: number }>("POST", `/playlists/${id}/items`, { track_ids }),
  removeFromPlaylist: (id: string, item_ids: string[]) => req("POST", `/playlists/${id}/remove`, { item_ids }),
  movePlaylistItems: (id: string, item_ids: string[], after: string | null) => req("POST", `/playlists/${id}/move`, { item_ids, after }),
  trackOrder: (scope: OrderScope) => req<string[]>("GET", `/library/order/${scope}`),
  moveTracks: (scope: OrderScope, ids: string[], after: string | null) => req("POST", `/library/order/${scope}`, { ids, after }),
  favorites: () => req<FavoriteItem[]>("GET", "/favorites"),
  favoritesOrder: () => req<string[]>("GET", "/favorites/order"),
  /** `moved`: the one that was dragged; without it the whole order is new */
  setFavoritesOrder: (items: string[], moved?: string) => req("PUT", "/favorites/order", { items, moved: moved ?? null }),
  setFavorite: (kind: "artist" | "album", key: string, name: string, value: number) =>
    req("PUT", `/favorites/${kind}`, { key, name, value }),
  dzAlbums: (q: string) => req<DzAlbumCard[]>("GET", `/deezer/albums?q=${encodeURIComponent(q)}`),
  dzAlbum: (id: number) => req<DzAlbum>("GET", `/deezer/album/${id}`),
  dzCredits: (ids: number[]) => req<Record<string, string[]>>("GET", `/deezer/album/credits?ids=${ids.join(",")}`),
  artistReleases: (name: string) => req<DzAlbumCard[]>("GET", `/artists/${encodeURIComponent(name)}/releases`),
  /** Genius: description, links, header picture; null when Genius has nothing (Core: metadata/genius.py) */
  artistAbout: (name: string) => req<ArtistAbout | GeniusDown | null>("GET", `/artists/${encodeURIComponent(name)}/about`),
  /** «Только на SoundCloud»: made in the background the first time (updating) */
  artistSoundcloud: (name: string) =>
    req<{ items: DzAlbumCard[]; updating: boolean }>("GET", `/artists/${encodeURIComponent(name)}/soundcloud`),
  hiddenReleases: () => req<{ key: string; title: string; artist: string; added_at: number }[]>("GET", "/releases/hidden"),
  hideRelease: (key: string, title: string, artist: string, hidden: boolean) =>
    req("PUT", "/releases/hidden", { key, title, artist, hidden }),
  newReleases: () => req<{ items: DzAlbumCard[]; updating: boolean; at: number | null; failed?: number }>("GET", "/releases/new"),
  listenHurry: (deezer_id: number) => req<{ ok: boolean }>("POST", "/listen/hurry", { deezer_id }),
  listenAccept: (deezer_id: number) => req<{ ok: boolean }>("POST", "/listen/accept", { deezer_id }),
  /** askedAt: when the album was turned on, only while the player waits for the first id (older searches stand aside) */
  listenPrepare: (deezer_ids: number[], source?: "soundcloud" | "shared", album_id?: number, askedAt?: number, trackId?: string, again = false) =>
    req<ListenState[]>("POST", "/listen/prepare", { deezer_ids, source: source ?? "deezer", album_id, asked_at: askedAt, track_id: trackId, again }),
  libraryAlbumRemote: (id: string) =>
    req<{ deezer_id: number; nb_tracks: number; have: number; title: string; sc?: boolean; record_type?: string | null } | null>("GET", `/library/albums/${id}/deezer`),
  scTracks: (q: string) => req<ScTrack[]>("GET", `/sc/tracks?q=${encodeURIComponent(q)}`),
  albumOriginal: (id: string) => req<{ tracks: OriginalRow[] }>("GET", `/albums/${id}/original`),
  albumOriginalApply: (id: string, picks: (OriginalPick & { track_id: string })[], plain = false) =>
    req<{ album_id: string | null }>("POST", `/albums/${id}/original`, { picks, plain }),
  scTrackAdd: (id: number) => req<{ id: string }>("POST", "/sc/track/add", { id }),
  releaseCover: (id: number, sc: boolean) => req<{ cover: string | null; cover_small: string | null }>("GET", `/releases/cover?id=${id}&sc=${sc}`),
  geniusListen: (genius_id: number, again = false) =>
    req<{ status: "loading" | "ready" | "failed"; track: Track | null; reason: string | null }>("POST", "/ingest/genius/listen", { genius_id, again }),
  scTrackListen: (id: number, again = false) =>
    req<{ status: "loading" | "ready" | "failed"; track: Track | null; reason: string | null }>("POST", "/sc/track/listen", { id, again }),
  ytTracks: (q: string) =>
    req<{ items: YtTrack[]; channel: YtChannel | null; author?: YtChannel | null; error: string | null }>("GET", `/yt/tracks?q=${encodeURIComponent(q)}`, undefined, 45_000),
  ytChannel: (ref: string, q = "") =>
    req<YtChannel & { items: YtTrack[]; artist: string | null }>("GET", `/yt/channel/${encodeURIComponent(ref)}${q ? `?q=${encodeURIComponent(q)}` : ""}`, undefined, 45_000),
  artistYoutube: (name: string) =>
    req<{ channel: YtChannel | null; items: YtTrack[]; error: string | null }>("GET", `/artists/${encodeURIComponent(name)}/youtube`, undefined, 60_000),
  ytListen: (t: YtTrack, again = false) =>
    req<{ status: "loading" | "ready" | "failed"; track: Track | null; reason: string | null }>("POST", "/yt/listen", {
      id: t.id, title: t.title, artists: t.artists, duration_ms: t.duration_ms, channel_id: t.channel_id ?? null, again,
    }),
  ytTrackAdd: (t: YtTrack) =>
    req<{ id: string }>("POST", "/yt/track/add", { id: t.id, title: t.title, artists: t.artists, duration_ms: t.duration_ms, cover: t.cover, channel_id: t.channel_id ?? null }),
  scAlbums: (q: string) => req<DzAlbumCard[]>("GET", `/sc/albums?q=${encodeURIComponent(q)}`),
  scAlbum: (id: number) => req<DzAlbum>("GET", `/sc/album/${id}`),
  scAdd: (album_id: number, ids: number[]) => req<{ id: string; sc_id: number }[]>("POST", "/sc/add", { album_id, ids }),
  /** askedAt: the same for all the tracks of one album (the newest request is searched first, an album in order) */
  ingest: (query: string, deezer_id?: string, askedAt?: number, place?: "album") =>
    req<{ id: string }>("POST", "/ingest", { query, deezer_id, asked_at: askedAt, place }),
  /** «Возможно, ты искал»: songs whose title looks like a misremembered one; empty when the catalog has the asked one */
  /** a song no store has, as Genius knows it (owner 2026-12-22); empty when a store has the asked song */
  ingestGenius: (q: string) => req<GeniusSong[]>("GET", `/ingest/genius?q=${encodeURIComponent(q)}`),
  ingestByGenius: (query: string, genius_id: number) => req<{ id: string }>("POST", "/ingest", { query, genius_id }),
  ingestGuess: (q: string) => req<SongOption[]>("GET", `/ingest/guess?q=${encodeURIComponent(q)}`),
  ingestOptions: (q: string) => req<SongOption[]>("GET", `/ingest/options?q=${encodeURIComponent(q)}`),
  ingestNext: (id: string) => req<IngestItem>("POST", `/ingest/${id}/next`),
  ingestClearHistory: () => req<{ deleted: number }>("DELETE", "/ingest/history"),
  ingestCsv: async (text: string) => {
    const r = await fetch(CORE + "/ingest/csv", { method: "POST", headers: { "Content-Type": "text/plain" }, body: text });
    if (!r.ok) throw new Error(await r.text());
    return (await r.json()) as { queued: number };
  },
  ingestList: () => req<IngestItem[]>("GET", "/ingest"),
  ingestAccept: (id: string) => req<IngestItem>("POST", `/ingest/${id}/accept`),
  ingestReject: (id: string) => req<IngestItem>("POST", `/ingest/${id}/reject`),
  /** `refused`: versions the user refused may be offered again */
  ingestRetry: (id: string, refused = false) => req<IngestItem>("POST", `/ingest/${id}/retry${refused ? "?refused=true" : ""}`),
  ingestRestore: (id: string) => req<IngestItem>("POST", `/ingest/${id}/restore`),
  /** the offer stays, a new search runs beside it */
  ingestAgain: (id: string) => req<{ id: string }>("POST", `/ingest/${id}/again`),
  replaceVersion: (trackId: string) => req<{ id: string }>("POST", `/tracks/${trackId}/replace`),
  complain: (trackId: string, b: { kind: ComplaintKind; detail?: string; note?: string; at_ms?: number }) =>
    req<{ result: string }>("POST", `/tracks/${trackId}/complaint`, b),
  complaints: () => req<Complaint[]>("GET", "/complaints"),
  complaintAnswer: (id: string, ok: boolean) => req("POST", `/complaints/${id}/answer`, { ok }),
  complaintRetry: (id: string) => req("POST", `/complaints/${id}/retry`),
  complaintPick: (id: string, key: string) => req("POST", `/complaints/${id}/pick`, { key }),
  complaintClose: (id: string) => req("POST", `/complaints/${id}/close`),
  complaintReport: () => req<{ complaints: unknown[]; not_added: unknown[]; made_at: number }>("GET", "/complaints/report"),
  complaintReportSaved: (made_at: number) => req<{ ok: boolean }>("POST", "/complaints/report/saved", { made_at }),
  censorCheck: (trackId: string) => req<{ id: string }>("POST", `/tracks/${trackId}/censor-check`),
  censorCheckResult: (id: string) => req<CensorCheck>("GET", `/censor-checks/${id}`),
  censorCheckLibrary: () => req<{ queued: number }>("POST", "/library/censor-check"),
  censorCheckStatus: () => req<{ total: number; left: number; replaced: number }>("GET", "/library/censor-check"),
  review: () => req<ReviewTrack[]>("GET", "/review"),
  reviewAccept: (id: string) => req("POST", `/review/${id}/accept`),
  reviewKeep: (id: string) => req("POST", `/review/${id}/keep`),
  dedup: () => req<DedupInfo>("GET", "/dedup"),
  mergeArtists: (merges: { key: string; name: string }[]) => req("POST", "/dedup/artists/merge", merges),
  mergeTracks: (merges: { keep: string; drop: string[] }[]) => req("POST", "/dedup/tracks/merge", merges),
  mergeAlbums: (merges: { target: string; others: string[] }[]) => req("POST", "/dedup/albums/merge", merges),
  dedupIgnore: (kind: "artist" | "track" | "album_name", key: string) => req("POST", "/dedup/ignore", { kind, key }),
  dropAlias: (key: string) => req("DELETE", `/dedup/aliases/${encodeURIComponent(key)}`),
  syncStatus: () => req<SyncStatus>("GET", "/peers/status"),
  setRole: (role: "hub" | "node") => req<SyncStatus>("PUT", "/peers/role", { role }),
  pairCode: (kind: "device" | "friend" = "device") =>
    req<{ code: string; ttl_s: number; addresses: string[] }>("POST", "/peers/code", { kind }),
  pairRequests: () => req<PairRequest[]>("GET", "/peers/requests"),
  answerPair: (id: string, ok: boolean) => req("POST", `/peers/requests/${id}`, { ok }),
  friends: () => req<FriendsStatus>("GET", "/peers/friends"),
  patchFriends: (v: Partial<FriendOptions>) => req<FriendsStatus>("PATCH", "/peers/friends", v),
  pairFriend: (url: string, code: string) => req<FriendsStatus>("POST", "/peers/friends/pair", { url, code }),
  sendToFriend: (id: string, track_ids: string[]) => req<{ sent: number }>("POST", `/peers/friends/${id}/send`, { track_ids }),
  offers: () => req<FriendOffer[]>("GET", "/peers/offers"),
  answerOffer: (id: string, ok: boolean) => req<{ ok: boolean }>("POST", `/peers/offers/${id}`, { ok }),
  dropFriend: (id: string) => req("DELETE", `/peers/friends/${id}`),
  pairHub: (url: string, code: string) => req<SyncStatus>("POST", "/peers/pair", { url, code }),
  syncNow: () => req("POST", "/peers/sync"),
  unpairHub: (id: string) => req("DELETE", `/peers/hub/${id}`),
  revokeDevice: (id: string) => req("DELETE", `/peers/device/${id}`),
  regroup: () => req<{ checked_at: number | null; albums: RegroupAlbum[] }>("GET", "/albums/regroup"),
  regroupScan: () => req<{ job_id: string }>("POST", "/albums/regroup/scan"),
  regroupApply: (deezer_ids: number[]) => req<{ moved: number }>("POST", "/albums/regroup/apply", { deezer_ids }),
  dedupIgnoreAlbum: (deezer_id: number) => req("POST", "/dedup/ignore", { kind: "album", key: String(deezer_id) }),
  flowNext: (body: {
    novelty: number;
    /** set by hand in this wave: kept to */
    held: boolean;
    exclude: string[];
    recent?: string[];
    feedback: { track_id: string; event: string }[];
    seed?: FlowSeed | null;
    n?: number;
    must?: boolean;
    skip_skits?: boolean;
  }) =>
    req<{ tracks: Track[]; /** the wave needs more new music than the slider says: where it has to stand */ novelty: number | null; /** the artist has no songs of their own in the catalogs (a namesake's page): by whom the wave is */ instead?: string[] }>("POST", "/flow/next", body, 45_000),
  flowReact: (id: string, action: "like" | "add" | "finish" | "played" | "skip" | "dislike") =>
    req<{ result: string }>("POST", `/flow/react/${id}`, { action }),
  flowHistory: () => req<FlowHistoryItem[]>("GET", "/flow/history"),
  flowHistoryAdd: (id: string) => req<{ result: string }>("POST", `/flow/history/${id}/add`),
  flowStatus: () => req<FlowStatus>("GET", "/flow/status"),
  flowFill: () => req("POST", "/flow/fill"),
  discover: () => req<Discovery[]>("GET", "/recs/discover"),
  discoverAdd: (deezer_id: number) => req<{ id: string }>("POST", "/recs/discover/add", { deezer_id }),
  updateCheck: () =>
    req<{ behind: number; ahead: number; dirty: string[]; current: string; changes: { hash: string; date: string; subject: string }[] }>(
      "GET",
      "/update/check",
    ),
  updateApply: () => req<{ updated: boolean; files: number; deps_changed: string[]; restart: boolean }>("POST", "/update/apply"),
  updateVerify: () => req<{ problems: { text: string; files: string[] }[]; current: string }>("GET", "/update/verify"),
  updateRepair: () => req<{ backup: string | null; left: { text: string }[] }>("POST", "/update/repair"),
  importFolder: (path: string) => req<{ job_id: string }>("POST", "/library/import", { path }),
  jobs: () => req<Job[]>("GET", "/jobs"),
  /** per-track listens (≥30 s or to the end) and last play time, most recent first */
  trackStats: () => req<{ id: string; plays: number; last: number }[]>("GET", "/stats/tracks"),
  playEvent: (ev: {
    id: string;
    track_id: string;
    started_at: number;
    listened_ms: number;
    duration_ms: number;
    end_reason: "finished" | "skipped" | "stopped" | "next_auto";
    source: string;
    context_id: string | null;
  }) => req("POST", "/play_events", ev),
};

export const streamUrl = (id: string, file?: string | null) => `${CORE}/stream/${id}${file ? `?f=${file}` : ""}`;
/** Genius's header picture through Core: kept on the disk after the first time */
export const artistHeaderUrl = (url: string) => `${CORE}/artists/header?u=${encodeURIComponent(url)}`;
export const artistPhotoUrl = (name: string, v: number | string = 0) => `${CORE}/artists/${encodeURIComponent(name)}/photo${v ? `?v=${v}` : ""}`;
/** a cover of ours by its hash; or an address: at Deezer (its size is in the address), or a path at Core */
export const coverUrl = (hash: string | null | undefined, size?: number) =>
  hash?.startsWith("https:")
    ? hash.replace(/\/\d+x\d+-/, `/${size ?? 500}x${size ?? 500}-`)
    : hash?.startsWith("/")
      ? CORE + hash
      : hash ? `${CORE}/covers/${hash}${size ? `?size=${size}` : ""}` : null;
