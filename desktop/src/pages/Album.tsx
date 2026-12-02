import { useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";

import { useArtistPhotos } from "../components/Cover";
import { FilterButton, useTrackFilter } from "../components/TrackFilter";
import { TrackList } from "../components/TrackList";
import { api } from "../lib/api";
import { fmtTotal, nameKey, plural } from "../lib/format";
import { useNav, useUI } from "../lib/nav";
import { IHeart } from "../components/icons";
import { useAlbums, useFavorite, useTracks, useArtistCovers } from "../lib/queries";
import { usePlayer } from "../player/store";
import { Card, PageHeader, PlayControls, WaveButton, grid } from "./common";
import { useQuickPlay } from "../lib/play";

export function AlbumPage({ id }: { id: string }) {
  const { data: albums } = useAlbums();
  const { data: tracks } = useTracks();
  const go = useNav((s) => s.go);
  const playContext = usePlayer((s) => s.playContext);
  const album = albums?.find((a) => a.id === id);
  const [fav, toggleFav] = useFavorite("album", id, album?.title ?? "");
  const list = useMemo(
    () =>
      (tracks ?? [])
        .filter((t) => t.album_id === id)
        .sort((a, b) => (a.disc_no ?? 1) - (b.disc_no ?? 1) || (a.track_no ?? 999) - (b.track_no ?? 999) || a.title.localeCompare(b.title)),
    [tracks, id],
  );
  const flt = useTrackFilter(list);
  if (!album) return <div className="p-6 text-muted">Альбом не найден</div>;
  const total = list.reduce((s, t) => s + t.duration_ms, 0);
  const ctx = { source: "album" as const, id, name: album.title };
  const shown = flt.list;
  return (
    <div>
      <PageHeader
        cover={album.cover}
        glow={list[0]?.palette?.[0]}
        kind={list.length === 1 ? "Сингл" : "Альбом"}
        title={album.title}
        meta={
          <>
            {album.artists.map((a, i) => (
              <span key={a}>
                {i > 0 && ", "}
                <button className="font-semibold hover:underline" onClick={() => go({ page: "artist", name: a })}>
                  {a}
                </button>
              </span>
            ))}
            {album.year && ` · ${album.year}`} · {list.length} {plural(list.length, "трек", "трека", "треков")}, {fmtTotal(total)}
          </>
        }
      />
      <PlayControls contextId={id} onPlay={() => playContext(list, null, ctx)}>
        <FavButton on={fav} onClick={toggleFav} />
        <WaveButton seed={{ kind: "album", id, name: album.title }} label="Волна по альбому" />
        <div className="flex-1" />
        <FilterButton state={flt.state} setState={flt.setState} defaultLabel="Порядок альбома" />
      </PlayControls>
      <TrackList
        tracks={shown}
        showAlbum={false}
        showCover={false}
        numbering={flt.active ? undefined : "track_no"}
        onPlay={(i) => playContext(shown, i, ctx)}
      />
    </div>
  );
}

function own0(albums: { cover: string | null }[] | undefined, tracks: { artists: string[]; cover: string | null }[] | undefined, key: string) {
  return (tracks ?? []).find((t) => t.cover && t.artists.some((a) => nameKey(a) === key))?.cover ?? albums?.[0]?.cover ?? null;
}

/** Small grey caption over other artists' albums with this artist's tracks (owner: must not stand out). */
const APPEARS_ON = "Также звучит на";

export function ArtistPage({ name }: { name: string }) {
  const { data: tracks } = useTracks();
  const { data: albums } = useAlbums();
  const go = useNav((s) => s.go);
  const playContext = usePlayer((s) => s.playContext);
  const key = nameKey(name);
  const quick = useQuickPlay();
  const order = useUI((s) => s.artistOrder);
  const setOrder = useUI((s) => s.setArtistOrder);
  const avatar = useArtistCovers().get(key) ?? own0(albums, tracks, key);
  const [fav, toggleFav] = useFavorite("artist", name, name);
  const list = useMemo(
    () => (tracks ?? []).filter((t) => t.artists.some((a) => nameKey(a) === key)).sort((a, b) => b.liked - a.liked || b.added_at - a.added_at),
    [tracks, key],
  );
  const flt = useTrackFilter(list);
  const albumIds = new Set(list.map((t) => t.album_id));
  const withTracks = (albums ?? []).filter((a) => albumIds.has(a.id)).sort((a, b) => (b.year ?? 0) - (a.year ?? 0));
  // the artist's own releases vs other artists' albums they appear on (album artist is someone else)
  const isOwn = (a: { artists: string[] }) => !a.artists.length || a.artists.some((x) => nameKey(x) === key);
  const own = withTracks.filter(isOwn);
  const guest = withTracks.filter((a) => !isOwn(a));
  const ctx = { source: "artist" as const, id: name, name };
  const appearsOn = guest.length > 0 && (
    <section className="pb-10 pt-2">
      <div className="mb-1 px-6 text-xs text-faint">{APPEARS_ON}</div>
      <div className={grid}>
        {guest.map((a) => (
          <Card
            key={a.id}
            cover={a.cover}
            title={a.title}
            sub={[a.artists.join(", "), a.year].filter(Boolean).join(" · ")}
            onClick={() => go({ page: "album", id: a.id })}
            onPlay={() => quick.album(a.id, a.title)}
          />
        ))}
      </div>
    </section>
  );
  const ownGrid = own.length > 0 && (
    <section className={appearsOn ? "pb-2" : order === "albums" ? "pb-4" : "pb-10"}>
      <h2 className="mb-2 px-6 text-xl font-bold">Альбомы и синглы</h2>
      <div className={grid}>
        {own.map((a) => (
          <Card
            key={a.id}
            cover={a.cover}
            title={a.title}
            sub={[a.year, a.track_count > 1 ? "Альбом" : "Сингл"].filter(Boolean).join(" · ")}
            onClick={() => go({ page: "album", id: a.id })}
            onPlay={() => quick.album(a.id, a.title)}
          />
        ))}
      </div>
    </section>
  );
  const discography = (ownGrid || appearsOn) && (
    <>
      {ownGrid}
      {appearsOn}
    </>
  );
  return (
    <div>
      <PageHeader
        cover={avatar}
        round
        artist={name}
        glow={list[0]?.palette?.[0]}
        kind="Исполнитель"
        title={name}
        meta={`${list.length} ${plural(list.length, "трек", "трека", "треков")} в библиотеке`}
      />
      <PlayControls contextId={name} disabled={!list.length} onPlay={() => playContext(list, null, ctx)}>
        <FavButton on={fav} onClick={toggleFav} />
        <WaveButton seed={{ kind: "artist", name }} label="Волна по исполнителю" />
        <PhotoButton name={name} />
        <div className="flex-1" />
        <FilterButton state={flt.state} setState={flt.setState} defaultLabel="Сначала любимые" />
        <div className="flex rounded-full bg-surface-2 p-0.5 text-xs" title="Порядок на странице исполнителя">
          {(
            [
              ["tracks", "Сначала треки"],
              ["albums", "Сначала альбомы"],
            ] as const
          ).map(([k, l]) => (
            <button
              key={k}
              onClick={() => setOrder(k)}
              className={`rounded-full px-3 py-1 ${order === k ? "bg-surface-3 font-medium text-fg" : "text-muted hover:text-fg"}`}
            >
              {l}
            </button>
          ))}
        </div>
      </PlayControls>
      {order === "albums" && discography}
      <TrackList tracks={flt.list} onPlay={(i) => playContext(flt.list, i, ctx)} />
      {order === "tracks" && discography}
    </div>
  );
}

/** «Своё фото»: any image, cropped to a square and shrunk by Core; «Сбросить» brings back Deezer / the cover. */
function PhotoButton({ name }: { name: string }) {
  const qc = useQueryClient();
  const photos = useArtistPhotos();
  const mine = photos?.user.includes(nameKey(name));
  const refresh = () => qc.invalidateQueries({ queryKey: ["artist-photos"] });
  return (
    <div className="flex items-center gap-1 text-xs">
      <label className="cursor-pointer rounded-full px-3 py-1.5 text-muted hover:bg-surface-2 hover:text-fg" title="Поставить своё фото исполнителя">
        {mine ? "Другое фото…" : "Своё фото…"}
        <input
          type="file"
          accept="image/*"
          className="hidden"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (!f) return;
            await api.uploadArtistPhoto(name, f).catch(() => alert("Не получилось: это точно картинка?"));
            await refresh();
          }}
        />
      </label>
      {mine && (
        <button
          className="rounded-full px-3 py-1.5 text-muted hover:bg-surface-2 hover:text-fg"
          onClick={async () => {
            await api.resetArtistPhoto(name);
            await refresh();
          }}
        >
          Сбросить фото
        </button>
      )}
    </div>
  );
}

function FavButton({ on, onClick }: { on: boolean; onClick: () => void }) {
  return (
    <button onClick={onClick} className={`rounded-full p-2 ${on ? "text-accent" : "text-muted hover:text-fg"}`} title={on ? "Убрать из любимого" : "В любимое"}>
      <IHeart size={22} filled={on} />
    </button>
  );
}
