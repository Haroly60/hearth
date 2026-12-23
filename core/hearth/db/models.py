"""Data model (SPEC §3). Every synced entity has a UUIDv7 id (or a natural key) and goes through the op-log."""

from __future__ import annotations

from sqlalchemy import JSON, Boolean, Float, ForeignKey, Index, Integer, String, Text
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    pass


class User(Base):
    __tablename__ = "users"
    id: Mapped[str] = mapped_column(String, primary_key=True)
    name: Mapped[str] = mapped_column(String)
    created_at: Mapped[int] = mapped_column(Integer)  # unix ms


class Device(Base):
    __tablename__ = "devices"
    id: Mapped[str] = mapped_column(String, primary_key=True)
    user_id: Mapped[str] = mapped_column(String, index=True)
    name: Mapped[str] = mapped_column(String)
    platform: Mapped[str] = mapped_column(String)
    role: Mapped[str] = mapped_column(String, default="node")
    last_seen_hlc: Mapped[str | None] = mapped_column(String, nullable=True)


class LocalState(Base):
    """Per-device singleton facts that never sync (which device am I, which user is active)."""

    __tablename__ = "local_state"
    key: Mapped[str] = mapped_column(String, primary_key=True)
    value: Mapped[str] = mapped_column(Text)


class File(Base):
    """Immutable audio file, identified by sha256 of the audio stream without tags. Shared between users."""

    __tablename__ = "files"
    sha256_audio: Mapped[str] = mapped_column(String, primary_key=True)
    size: Mapped[int] = mapped_column(Integer)
    format: Mapped[str] = mapped_column(String)  # mp3, flac, m4a, opus...
    codec: Mapped[str | None] = mapped_column(String, nullable=True)
    bitrate: Mapped[int | None] = mapped_column(Integer, nullable=True)  # bps
    sample_rate: Mapped[int | None] = mapped_column(Integer, nullable=True)
    lossless: Mapped[bool] = mapped_column(Boolean, default=False)
    duration_ms: Mapped[int] = mapped_column(Integer)
    path_rel: Mapped[str] = mapped_column(String)
    added_at: Mapped[int] = mapped_column(Integer)
    deleted: Mapped[bool] = mapped_column(Boolean, default=False)
    # the file is the original sped up (ingest/speedcheck.py): played at this speed, pitch with it; None = as is
    play_rate: Mapped[float | None] = mapped_column(Float, nullable=True)
    # …sped up with the pitch kept: Core serves a copy stretched by this (library/tempofix.py); None = as is
    play_tempo: Mapped[float | None] = mapped_column(Float, nullable=True)


class Album(Base):
    __tablename__ = "albums"
    id: Mapped[str] = mapped_column(String, primary_key=True)
    user_id: Mapped[str] = mapped_column(String, index=True)
    title: Mapped[str] = mapped_column(String)
    artists_json: Mapped[list] = mapped_column(JSON, default=list)
    year: Mapped[int | None] = mapped_column(Integer, nullable=True)
    mb_release_id: Mapped[str | None] = mapped_column(String, nullable=True)
    deezer_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    cover_file_hash: Mapped[str | None] = mapped_column(String, nullable=True)
    deleted: Mapped[bool] = mapped_column(Boolean, default=False)


class Track(Base):
    __tablename__ = "tracks"
    id: Mapped[str] = mapped_column(String, primary_key=True)
    user_id: Mapped[str] = mapped_column(String, index=True)
    file_hash: Mapped[str] = mapped_column(String, index=True)
    title: Mapped[str] = mapped_column(String)
    artists_json: Mapped[list] = mapped_column(JSON, default=list)
    album_id: Mapped[str | None] = mapped_column(String, ForeignKey("albums.id"), nullable=True, index=True)
    track_no: Mapped[int | None] = mapped_column(Integer, nullable=True)
    disc_no: Mapped[int | None] = mapped_column(Integer, nullable=True)
    duration_ms: Mapped[int] = mapped_column(Integer)
    genre: Mapped[str | None] = mapped_column(String, nullable=True)
    isrc: Mapped[str | None] = mapped_column(String, nullable=True)
    mb_recording_id: Mapped[str | None] = mapped_column(String, nullable=True)
    deezer_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    acoustid: Mapped[str | None] = mapped_column(String, nullable=True)
    explicit: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    version_type: Mapped[str] = mapped_column(String, default="original")
    palette_json: Mapped[list | None] = mapped_column(JSON, nullable=True)
    loudness_lufs: Mapped[float | None] = mapped_column(Float, nullable=True)
    replaygain_track: Mapped[float | None] = mapped_column(Float, nullable=True)
    bpm: Mapped[float | None] = mapped_column(Float, nullable=True)
    key: Mapped[str | None] = mapped_column(String, nullable=True)
    embedding_id: Mapped[str | None] = mapped_column(String, nullable=True)
    # match bookkeeping: none | auto | review | manual | unmatched
    match_status: Mapped[str] = mapped_column(String, default="none")
    match_confidence: Mapped[float | None] = mapped_column(Float, nullable=True)
    match_note: Mapped[str | None] = mapped_column(Text, nullable=True)
    added_at: Mapped[int] = mapped_column(Integer, default=0)
    # «Предпрослушивание» (SPEC §10): downloaded for «Поток» but not in the library until liked / finished
    preview: Mapped[bool] = mapped_column(Boolean, default=False)
    # set when the track was folded into another one (duplicates): such deletions need no confirmation
    merged_into: Mapped[str | None] = mapped_column(String, nullable=True)
    deleted: Mapped[bool] = mapped_column(Boolean, default=False)

    __table_args__ = (Index("ix_tracks_user_file", "user_id", "file_hash"),)


class Artist(Base):
    __tablename__ = "artists"
    id: Mapped[str] = mapped_column(String, primary_key=True)
    name: Mapped[str] = mapped_column(String, index=True)
    mb_artist_id: Mapped[str | None] = mapped_column(String, nullable=True)
    deezer_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    image_hash: Mapped[str | None] = mapped_column(String, nullable=True)
    bio_source: Mapped[str | None] = mapped_column(String, nullable=True)
    bio_text: Mapped[str | None] = mapped_column(Text, nullable=True)


class Lyrics(Base):
    __tablename__ = "lyrics"
    track_id: Mapped[str] = mapped_column(String, primary_key=True)
    kind: Mapped[str] = mapped_column(String)  # synced | plain | word_synced | none
    source: Mapped[str] = mapped_column(String)
    lrc_text: Mapped[str] = mapped_column(Text, default="")
    offset_ms: Mapped[int] = mapped_column(Integer, default=0)


class Cover(Base):
    __tablename__ = "covers"
    hash: Mapped[str] = mapped_column(String, primary_key=True)
    width: Mapped[int] = mapped_column(Integer)
    height: Mapped[int] = mapped_column(Integer)
    source: Mapped[str] = mapped_column(String)
    path_rel: Mapped[str] = mapped_column(String)
    palette_json: Mapped[list | None] = mapped_column(JSON, nullable=True)


class Playlist(Base):
    __tablename__ = "playlists"
    id: Mapped[str] = mapped_column(String, primary_key=True)
    user_id: Mapped[str] = mapped_column(String, index=True)
    name: Mapped[str] = mapped_column(String)
    description: Mapped[str] = mapped_column(Text, default="")
    cover_hash: Mapped[str | None] = mapped_column(String, nullable=True)
    created_at: Mapped[int] = mapped_column(Integer, default=0)
    deleted: Mapped[bool] = mapped_column(Boolean, default=False)


class PlaylistItem(Base):
    __tablename__ = "playlist_items"
    id: Mapped[str] = mapped_column(String, primary_key=True)
    playlist_id: Mapped[str] = mapped_column(String, index=True)
    track_id: Mapped[str] = mapped_column(String)
    position_key: Mapped[str] = mapped_column(String)
    added_at: Mapped[int] = mapped_column(Integer)
    deleted: Mapped[bool] = mapped_column(Boolean, default=False)


class Like(Base):
    __tablename__ = "likes"
    user_id: Mapped[str] = mapped_column(String, primary_key=True)
    track_id: Mapped[str] = mapped_column(String, primary_key=True)
    value: Mapped[int] = mapped_column(Integer)  # +1 | -1 | 0 (cleared)
    hlc: Mapped[str] = mapped_column(String)


class Favorite(Base):
    """Favourite artists / albums (tracks use `likes`). Personal, synced. value: 1 = in favourites, 0 = removed."""

    __tablename__ = "favorites"
    user_id: Mapped[str] = mapped_column(String, primary_key=True)
    kind: Mapped[str] = mapped_column(String, primary_key=True)  # artist | album
    key: Mapped[str] = mapped_column(String, primary_key=True)  # album id | lower-cased artist name
    name: Mapped[str] = mapped_column(String)  # display name
    value: Mapped[int] = mapped_column(Integer)
    added_at: Mapped[int] = mapped_column(Integer)


class TrackOrder(Base):
    """A track the user moved by hand in «Треки» / «Любимые» (library/order.py). Personal, synced."""

    __tablename__ = "track_order"
    user_id: Mapped[str] = mapped_column(String, primary_key=True)
    scope: Mapped[str] = mapped_column(String, primary_key=True)  # library | liked
    track_id: Mapped[str] = mapped_column(String, primary_key=True)
    position_key: Mapped[str] = mapped_column(String, default="")


class HiddenRelease(Base):
    """A Deezer / SoundCloud release hidden by the user: «не этого исполнителя» (owner 2026-12-06: Deezer glues a
    namesake's albums onto an artist). Not shown in the discography / new releases, its tracks never come in
    «Поток». Personal, synced. key: "dz:<album id>" | "sc:<set id>"; value: 1 hidden, 0 shown again."""

    __tablename__ = "hidden_releases"
    user_id: Mapped[str] = mapped_column(String, primary_key=True)
    key: Mapped[str] = mapped_column(String, primary_key=True)
    title: Mapped[str] = mapped_column(String, default="")
    artist: Mapped[str] = mapped_column(String, default="")
    value: Mapped[int] = mapped_column(Integer, default=1)
    added_at: Mapped[int] = mapped_column(Integer, default=0)


class ArtistAlias(Base):
    """"Lxner = LXNER": every artist name whose name_key matches is written as `name`. Personal, synced."""

    __tablename__ = "artist_aliases"
    user_id: Mapped[str] = mapped_column(String, primary_key=True)
    key: Mapped[str] = mapped_column(String, primary_key=True)  # dedup.name_key(variant)
    name: Mapped[str] = mapped_column(String)  # canonical spelling
    variants_json: Mapped[list] = mapped_column(JSON, default=list)  # spellings seen when merged (for the note)
    value: Mapped[int] = mapped_column(Integer, default=1)  # 1 active, 0 removed
    added_at: Mapped[int] = mapped_column(Integer, default=0)


class DedupIgnore(Base):
    """"Это не дубли": a dismissed duplicate group (kind artist: key = name_key; track: sorted ids joined by ',')."""

    __tablename__ = "dedup_ignore"
    user_id: Mapped[str] = mapped_column(String, primary_key=True)
    kind: Mapped[str] = mapped_column(String, primary_key=True)
    key: Mapped[str] = mapped_column(String, primary_key=True)
    value: Mapped[int] = mapped_column(Integer, default=1)


class PlayEvent(Base):
    __tablename__ = "play_events"
    id: Mapped[str] = mapped_column(String, primary_key=True)
    user_id: Mapped[str] = mapped_column(String, index=True)
    device_id: Mapped[str] = mapped_column(String)
    track_id: Mapped[str] = mapped_column(String, index=True)
    started_at: Mapped[int] = mapped_column(Integer)
    listened_ms: Mapped[int] = mapped_column(Integer)
    duration_ms: Mapped[int] = mapped_column(Integer)
    end_reason: Mapped[str] = mapped_column(String)  # finished | skipped | stopped | next_auto
    source: Mapped[str] = mapped_column(String)  # library | playlist | wave | search | radio | album | artist
    context_id: Mapped[str | None] = mapped_column(String, nullable=True)


class OpLog(Base):
    __tablename__ = "oplog"
    op_id: Mapped[str] = mapped_column(String, primary_key=True)
    device_id: Mapped[str] = mapped_column(String)
    user_id: Mapped[str | None] = mapped_column(String, nullable=True)
    hlc: Mapped[str] = mapped_column(String, index=True)
    entity: Mapped[str] = mapped_column(String)
    entity_id: Mapped[str] = mapped_column(String)
    field: Mapped[str] = mapped_column(String)
    value_json: Mapped[str] = mapped_column(Text)

    __table_args__ = (Index("ix_oplog_entity", "entity", "entity_id", "field"),)


class FieldClock(Base):
    """Latest HLC applied per (entity, id, field): field-level Last-Writer-Wins."""

    __tablename__ = "field_clock"
    entity: Mapped[str] = mapped_column(String, primary_key=True)
    entity_id: Mapped[str] = mapped_column(String, primary_key=True)
    field: Mapped[str] = mapped_column(String, primary_key=True)
    hlc: Mapped[str] = mapped_column(String)


class SyncState(Base):
    __tablename__ = "sync_state"
    peer_device_id: Mapped[str] = mapped_column(String, primary_key=True)
    last_acked_hlc: Mapped[str] = mapped_column(String)


class PendingDelete(Base):
    """A track deleted on ANOTHER device: held here until the user confirms («Проверить») — local, never synced.
    The tombstone op is already in the op-log (so it is forwarded), it just is not applied yet."""

    __tablename__ = "pending_deletes"
    track_id: Mapped[str] = mapped_column(String, primary_key=True)
    device_id: Mapped[str] = mapped_column(String)
    hlc: Mapped[str] = mapped_column(String)
    at: Mapped[int] = mapped_column(Integer)


class SyncPeer(Base):
    """Node side: the hub this device syncs with (local, never synced). Cursors are the PEER's / OUR oplog
    rowids — receipt order, not HLC: an op created offline a week ago still arrives after the cursor."""

    __tablename__ = "sync_peers"
    device_id: Mapped[str] = mapped_column(String, primary_key=True)
    url: Mapped[str] = mapped_column(String)
    token: Mapped[str] = mapped_column(String)
    name: Mapped[str] = mapped_column(String, default="")
    pulled_seq: Mapped[int] = mapped_column(Integer, default=0)  # peer's oplog rowid we have applied
    pushed_seq: Mapped[int] = mapped_column(Integer, default=0)  # our oplog rowid the peer has stored
    last_sync_at: Mapped[int | None] = mapped_column(Integer, nullable=True)
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    cert: Mapped[str | None] = mapped_column(Text, nullable=True)  # pinned; None = paired before TLS (rekey)


class Friend(Base):
    """Another person's device we exchange tracks with (friends.py). Both sides are equal; local, never synced.
    Nothing of the library is shared with it: it may only ask for one recording at a time."""

    __tablename__ = "friends"
    device_id: Mapped[str] = mapped_column(String, primary_key=True)
    name: Mapped[str] = mapped_column(String, default="")
    url: Mapped[str] = mapped_column(String)
    cert: Mapped[str] = mapped_column(Text)
    token: Mapped[str] = mapped_column(String)  # what we show to them
    in_hash: Mapped[str] = mapped_column(String, index=True)  # sha256 of what they show to us
    created_at: Mapped[int] = mapped_column(Integer)
    last_seen_at: Mapped[int | None] = mapped_column(Integer, nullable=True)
    got: Mapped[int] = mapped_column(Integer, default=0)  # tracks taken from them
    given: Mapped[int] = mapped_column(Integer, default=0)


class FriendOffer(Base):
    """Tracks a friend wants to give (gifts.py): a list only, the files are fetched after «Добавить». Local."""

    __tablename__ = "friend_offers"
    id: Mapped[str] = mapped_column(String, primary_key=True)
    device_id: Mapped[str] = mapped_column(String, index=True)
    tracks_json: Mapped[list] = mapped_column(JSON)
    status: Mapped[str] = mapped_column(String, default="waiting")  # waiting | loading | done | failed
    done: Mapped[int] = mapped_column(Integer, default=0)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[int] = mapped_column(Integer)


class PeerToken(Base):
    """Hub side: a paired device. Only the sha256 of the token is stored (local, never synced)."""

    __tablename__ = "peer_tokens"
    token_hash: Mapped[str] = mapped_column(String, primary_key=True)
    device_id: Mapped[str] = mapped_column(String, index=True)
    user_id: Mapped[str] = mapped_column(String)
    name: Mapped[str] = mapped_column(String, default="")
    created_at: Mapped[int] = mapped_column(Integer)
    acked_seq: Mapped[int] = mapped_column(Integer, default=0)  # our oplog rowid the device confirmed (pulled)
    last_seen_at: Mapped[int | None] = mapped_column(Integer, nullable=True)
    revoked: Mapped[bool] = mapped_column(Boolean, default=False)


class HttpCache(Base):
    """Shared (non-personal) cache of external API responses."""

    __tablename__ = "http_cache"
    key: Mapped[str] = mapped_column(String, primary_key=True)
    status: Mapped[int] = mapped_column(Integer)
    body: Mapped[str] = mapped_column(Text)
    fetched_at: Mapped[int] = mapped_column(Integer)


class Fingerprint(Base):
    """Shared cache of Chromaprint fingerprints: library files by audio hash, previews by 'preview:<id>'."""

    __tablename__ = "fingerprints"
    key: Mapped[str] = mapped_column(String, primary_key=True)
    duration: Mapped[float] = mapped_column(Float)
    raw_json: Mapped[str] = mapped_column(Text)
    compressed: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[int] = mapped_column(Integer)


class IngestItem(Base):
    """One "find and add" request (local to the device that runs the search; the resulting track syncs)."""

    __tablename__ = "ingest_items"
    id: Mapped[str] = mapped_column(String, primary_key=True)
    user_id: Mapped[str] = mapped_column(String, index=True)
    query: Mapped[str] = mapped_column(Text)
    origin: Mapped[str] = mapped_column(String, default="search")  # search | csv | spotify | audit | replace
    canon_json: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # queued | resolving | searching | downloading | review | done | not_found | failed | rejected
    status: Mapped[str] = mapped_column(String, default="queued", index=True)
    score: Mapped[float | None] = mapped_column(Float, nullable=True)
    reasons_json: Mapped[list | None] = mapped_column(JSON, nullable=True)
    candidate_json: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    staged_path: Mapped[str | None] = mapped_column(String, nullable=True)
    replace_track_id: Mapped[str | None] = mapped_column(String, nullable=True)
    track_id: Mapped[str | None] = mapped_column(String, nullable=True)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[int] = mapped_column(Integer)
    updated_at: Mapped[int] = mapped_column(Integer)
    # when the user asked: the newest request is searched first (ingest/worker.py). The tracks of one album / CSV
    # share it and go in order; 0 = nobody waits for it («Поток», version checks, an album no longer heard)
    asked_at: Mapped[int] = mapped_column(Integer, default=0, server_default="0")


class ImportIssue(Base):
    """Local (non-synced) report rows for the import pipeline."""

    __tablename__ = "import_issues"
    id: Mapped[str] = mapped_column(String, primary_key=True)
    source_path: Mapped[str] = mapped_column(String, index=True)
    stage: Mapped[str] = mapped_column(String)
    message: Mapped[str] = mapped_column(Text)
    at: Mapped[int] = mapped_column(Integer)


class ImportSource(Base):
    """Which source file maps to which audio hash: makes a re-scan idempotent and cheap (mtime+size)."""

    __tablename__ = "import_sources"
    source_path: Mapped[str] = mapped_column(String, primary_key=True)
    mtime_ns: Mapped[int] = mapped_column(Integer)
    size: Mapped[int] = mapped_column(Integer)
    file_hash: Mapped[str] = mapped_column(String)


class FlowCache(Base):
    """«Поток» cache (local, never synced): a new track downloaded for listening, not in the library.
    LRU with hard limits (count, size, TTL); played_at = when it was heard (such tracks go first)."""

    __tablename__ = "flow_cache"
    track_id: Mapped[str] = mapped_column(String, primary_key=True)
    size: Mapped[int] = mapped_column(Integer, default=0)
    added_at: Mapped[int] = mapped_column(Integer)
    played_at: Mapped[int | None] = mapped_column(Integer, nullable=True)
    offered: Mapped[int] = mapped_column(Integer, default=0, server_default="0")  # portions of the wave it was put in


class FlowHistory(Base):
    """What new tracks were heard in «Поток» (local ring of the last 50): metadata only, no audio."""

    __tablename__ = "flow_history"
    id: Mapped[str] = mapped_column(String, primary_key=True)
    user_id: Mapped[str] = mapped_column(String, index=True)
    track_id: Mapped[str | None] = mapped_column(String, nullable=True)  # while it is still cached / in library
    deezer_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    title: Mapped[str] = mapped_column(String)
    artists_json: Mapped[list] = mapped_column(JSON, default=list)
    album: Mapped[str | None] = mapped_column(String, nullable=True)
    cover_hash: Mapped[str | None] = mapped_column(String, nullable=True)
    duration_ms: Mapped[int] = mapped_column(Integer, default=0)
    event: Mapped[str] = mapped_column(String)  # finish | skip | played | like | dislike
    played_at: Mapped[int] = mapped_column(Integer, index=True)


class Complaint(Base):
    """«Не та версия»: the user says the file of a track is wrong (complaints.py). Local to the device, and it outlives
    the track: a song that leaves the «Поток» cache and comes back must not bring the same bad file."""

    __tablename__ = "complaints"
    id: Mapped[str] = mapped_column(String, primary_key=True)
    user_id: Mapped[str] = mapped_column(String, index=True)
    track_id: Mapped[str | None] = mapped_column(String, nullable=True, index=True)
    deezer_id: Mapped[str | None] = mapped_column(String, nullable=True, index=True)
    title: Mapped[str] = mapped_column(String)
    artists_json: Mapped[list] = mapped_column(JSON, default=list)
    kind: Mapped[str] = mapped_column(String)  # censor | short | speed | wrong | other
    detail: Mapped[str | None] = mapped_column(String, nullable=True)  # censor: silence | stutter | words
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    at_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)  # where in the track it was pressed
    # searching | found (swapped, «теперь нормально?») | review (not sure, staged) | not_found | good | closed
    status: Mapped[str] = mapped_column(String, default="searching")
    message: Mapped[str | None] = mapped_column(Text, nullable=True)
    item_id: Mapped[str | None] = mapped_column(String, nullable=True)  # the search that serves it (ingest_items)
    canon_json: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    exclude_json: Mapped[list] = mapped_column(JSON, default=list)  # keys of versions the user / the check refused
    versions_json: Mapped[list] = mapped_column(JSON, default=list)  # what the sources offered: to pick by hand
    current_json: Mapped[dict | None] = mapped_column(JSON, nullable=True)  # the version in place (or staged) now
    good_json: Mapped[dict | None] = mapped_column(JSON, nullable=True)  # the one the user confirmed
    log_json: Mapped[list | None] = mapped_column(JSON, nullable=True)  # the beta tester's report; None = not written
    created_at: Mapped[int] = mapped_column(Integer)
    updated_at: Mapped[int] = mapped_column(Integer)


# Entities that go through the op-log. Value = primary key columns (order matters for entity_id).
SYNCED: dict[str, tuple[type[Base], tuple[str, ...]]] = {
    "users": (User, ("id",)),
    "devices": (Device, ("id",)),
    "files": (File, ("sha256_audio",)),
    "albums": (Album, ("id",)),
    "tracks": (Track, ("id",)),
    "artists": (Artist, ("id",)),
    "lyrics": (Lyrics, ("track_id",)),
    "covers": (Cover, ("hash",)),
    "playlists": (Playlist, ("id",)),
    "playlist_items": (PlaylistItem, ("id",)),
    "likes": (Like, ("user_id", "track_id")),
    "favorites": (Favorite, ("user_id", "kind", "key")),
    "play_events": (PlayEvent, ("id",)),
    "artist_aliases": (ArtistAlias, ("user_id", "key")),
    "track_order": (TrackOrder, ("user_id", "scope", "track_id")),
    "hidden_releases": (HiddenRelease, ("user_id", "key")),
    "dedup_ignore": (DedupIgnore, ("user_id", "kind", "key")),
}
