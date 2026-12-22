import { useArtistYoutube, YtOnArtist } from "../components/YouTube";
import { AboutBody, AboutLine, useArtistAbout } from "../components/ArtistAbout";
import { useAlbumTitle } from "../components/CreditTitle";
import { releaseRole } from "../lib/credits";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";

import { useArtistPhotos } from "../components/Cover";
import { FromYouTube } from "../components/Original";
import { FilterButton, useTrackFilter } from "../components/TrackFilter";
import { TrackList } from "../components/TrackList";
import { api, artistHeaderUrl } from "../lib/api";
import { fmtTotal, nameKey, plural } from "../lib/format";
import { useMenu } from "../components/ContextMenu";
import { useLayout, useOpt } from "../lib/layout";
import { useNav, useUI } from "../lib/nav";
import { ICloud, IHeart } from "../components/icons";
import { useAlbums, useFavorite, useTracks, useArtistCovers, useTrackStats } from "../lib/queries";
import { likedThenPlays } from "../lib/order";
import { usePlayer } from "../player/store";
import { Card, PageHeader, PlayControls, ShareButton, WaveButton, grid } from "./common";
import { DzCard, kindOf } from "./DzAlbum";
import { useQuickPlay } from "../lib/play";

const KIND: Record<string, string> = { single: "Сингл", ep: "EP", album: "Альбом" };

export function AlbumPage({ id }: { id: string }) {
  const shownTitle = useAlbumTitle();
  const plain = useUI((u) => u.plain);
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
  // not in the library (a «Поток» / «Слушать целиком» track's album, from the player bar, queue, menu…): show the
  // album where it lives — Deezer / SoundCloud — instead of «не найден» (owner 2026-12-05)
  const away = !!albums && !album;
  const { data: remote, isFetched } = useQuery({
    queryKey: ["album-remote", id],
    queryFn: () => api.libraryAlbumRemote(id),
    enabled: !!albums, // in the library: what the store calls it (a single, an EP) and how many tracks it has
    staleTime: 3_600_000,
    retry: 0,
  });
  useEffect(() => {
    if (away && remote)
      useNav.getState().replace({
        page: "dzalbum",
        id: remote.deezer_id,
        title: remote.title,
        sc: remote.sc,
      });
  }, [away, remote]);
  if (!album) return <div className="p-6 text-muted">{away && !isFetched ? "Ищу альбом…" : !albums ? "" : "Альбом не найден"}</div>;
  const total = list.reduce((s, t) => s + t.duration_ms, 0);
  const ctx = { source: "album" as const, id, name: album.title };
  const shown = flt.list;
  return (
    <div>
      <PageHeader
        onMenu={(e) => useMenu.getState().showAlbum(e, album.id, album.title)}
        cover={album.cover}
        glow={list[0]?.palette?.[0]}
        kind={KIND[(!remote?.sc && remote?.record_type) || album.kind] ?? "Альбом"}
        title={shownTitle(album.title)}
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
            <WholeAlbum id={id} have={list.length} />
          </>
        }
      >
        <FromYouTube albumId={id} tracks={list} />
      </PageHeader>
      <PlayControls contextId={id} onPlay={() => playContext(list, null, ctx)} onMenu={(e) => useMenu.getState().showAlbum(e, album.id, album.title)}>
        <FavButton on={fav} onClick={toggleFav} />
        <WaveButton seed={{ kind: "album", id, name: album.title }} label="Поток по альбому" />
        {!plain && <ShareButton kind="album" name={album.title} ids={list.map((t) => t.id)} />}
        <div className="flex-1" />
        <FilterButton state={flt.state} setState={flt.setState} defaultLabel="Порядок альбома" searchLabel="Найти в альбоме" />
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

/** Only part of the album is in the library (owner 2026-12-05): say so and lead to the whole one — previews,
 * «Слушать целиком», «Добавить недостающие». One cached Deezer lookup per album. */
function WholeAlbum({ id, have }: { id: string; have: number }) {
  const { data } = useQuery({
    queryKey: ["album-remote", id],
    queryFn: () => api.libraryAlbumRemote(id),
    staleTime: 3_600_000,
    retry: 0,
  });
  const go = useNav((s) => s.go);
  if (!data || data.nb_tracks <= have) return null;
  return (
    <>
      {" · "}
      <button
        className="rounded-full border border-surface-3 px-2 py-0.5 text-xs text-muted hover:border-accent hover:text-fg"
        onClick={() => go({ page: "dzalbum", id: data.deezer_id, title: data.title })}
        title="Остальные треки: отрывки, «Слушать целиком», «Добавить недостающие»"
      >
        в библиотеке {have} из {data.nb_tracks} · весь альбом →
      </button>
    </>
  );
}

function own0(albums: { cover: string | null }[] | undefined, tracks: { artists: string[]; cover: string | null }[] | undefined, key: string) {
  return (tracks ?? []).find((t) => t.cover && t.artists.some((a) => nameKey(a) === key))?.cover ?? albums?.[0]?.cover ?? null;
}

/** Small grey caption over other artists' albums with this artist's tracks (owner: must not stand out). */
const APPEARS_ON = "Также звучит на";

export function ArtistPage({ name }: { name: string }) {
  const shownTitle = useAlbumTitle();
  const plain = useUI((u) => u.plain);
  const { data: tracks } = useTracks();
  const { data: albums } = useAlbums();
  const go = useNav((s) => s.go);
  const playContext = usePlayer((s) => s.playContext);
  const key = nameKey(name);
  const quick = useQuickPlay();
  const layoutZone = useLayout((s) => s.zones.artist);
  const order = layoutZone.find((i) => !i.hidden && i.id !== "about")?.id === "tracks" ? "tracks" : "albums";
  const setOrder = (k: "tracks" | "albums") => {
    const t = layoutZone.find((i) => i.id === "tracks");
    if (!t) return;
    const about = layoutZone.filter((i) => i.id === "about"); // stays right under the header
    const rest = layoutZone.filter((i) => i !== t && i.id !== "about");
    useLayout.getState().set("artist", k === "tracks" ? [...about, t, ...rest] : [...about, ...rest, t]);
  };
  const avatar = useArtistCovers().get(key) ?? own0(albums, tracks, key);
  const [fav, toggleFav] = useFavorite("artist", name, name);
  const photoMenu = usePhotoMenu(name);
  const ytChannel = useArtistYoutube(name).data?.channel;
  const { data: stats } = useTrackStats();
  const list = useMemo(
    () =>
      likedThenPlays(
        (tracks ?? []).filter((t) => t.artists.some((a) => nameKey(a) === key)),
        new Map((stats ?? []).map((x) => [x.id, x.plays])),
      ),
    [tracks, stats, key],
  );
  const flt = useTrackFilter(list);
  const albumIds = new Set(list.map((t) => t.album_id));
  const withTracks = (albums ?? [])
    .filter((a) => albumIds.has(a.id) && !a.absorbed_into) // a single that later came out on an album: only the album
    .sort((a, b) => (b.year ?? 0) - (a.year ?? 0));
  // the artist's own releases (joint ones too) vs other artists' albums they appear on: lib/credits.releaseRole
  const roles = new Map(withTracks.map((a) => [a.id, releaseRole(a, list.filter((t) => t.album_id === a.id), key)]));
  const isOwn = (a: { id: string }) => !!roles.get(a.id)?.own;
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
            title={shownTitle(a.title)}
            sub={[a.artists.join(", "), a.year].filter(Boolean).join(" · ")}
            onClick={() => go({ page: "album", id: a.id })}
            onPlay={() => quick.album(a.id, a.title)}
            onMenu={(e) => useMenu.getState().showAlbum(e, a.id, a.title)}
          />
        ))}
      </div>
    </section>
  );
  const ownGrid = own.length > 0 && (
    <section className="pb-6">
      <h2 className="mb-2 px-6 text-xl font-bold">Альбомы и синглы</h2>
      <div className={grid}>
        {own.map((a) => (
          <Card
            key={a.id}
            cover={a.cover}
            title={shownTitle(a.title)}
            // joint: «с Lxner» (owner 2026-12-21: joint singles looked solo)
            sub={[a.year, KIND[a.kind], roles.get(a.id)?.with.length ? `с ${roles.get(a.id)!.with.join(", ")}` : null].filter(Boolean).join(" · ")}
            onClick={() => go({ page: "album", id: a.id })}
            onPlay={() => quick.album(a.id, a.title)}
            onMenu={(e) => useMenu.getState().showAlbum(e, a.id, a.title)}
          />
        ))}
      </div>
    </section>
  );
  // sections in the order of Настройки → «Расположение» → «Страница исполнителя»; «Сначала треки / альбомы»
  // here just moves «Треки» to the top / to the end of that list
  const sections = layoutZone.filter((i) => !i.hidden);
  const bodyCount = sections.filter((i) => i.id !== "about").length; // «about» is the header: not a section
  const headerBg = useOpt<string>("artist", "about", "bg");
  const bioOpt = useOpt<string | boolean>("artist", "about", "bio");
  const headerBio = bioOpt === false || bioOpt === "off" ? null : bioOpt === "title" ? "title" : "preview"; // a toggle before 2026-12-21
  const [aboutOpen, setAboutOpen] = useState(false);
  const about = useArtistAbout(name).data;
  const tracksShown = sections.some((i) => i.id === "tracks");
  return (
    <div>
      {photoMenu.menu}
      <PageHeader
        cover={avatar}
        round
        artist={name}
        onCoverMenu={photoMenu.open}
        onMenu={(e) => useMenu.getState().showArtist(e, name)}
        glow={list[0]?.palette?.[0]}
        kind="Исполнитель"
        title={name}
        backdrop={headerBg !== "off" && about?.header ? { url: artistHeaderUrl(about.header), blur: headerBg === "blur" } : undefined}
        meta={
          <>
            {ytChannel && (
              <>
                <button className="hover:text-fg hover:underline" onClick={() => go({ page: "ytchannel", id: ytChannel.id, name: ytChannel.name })} title="Все песни с канала">
                  Автор с YouTube
                </button>
                {" · "}
              </>
            )}
            {/* the library is still loading: not a false «0 треков» (the description and photo are already there) */}
            {tracks ? `${list.length} ${plural(list.length, "трек", "трека", "треков")} в библиотеке` : "\u00a0"}
          </>
        }
        below={
          headerBio ? (
            <>
              <AboutLine name={name} open={aboutOpen} onToggle={() => setAboutOpen(!aboutOpen)} />
              {(aboutOpen || headerBio === "preview") && <AboutBody name={name} folded={!aboutOpen} onToggle={() => setAboutOpen(!aboutOpen)} />}
            </>
          ) : null
        }
      />
      <PlayControls contextId={name} disabled={!list.length} onPlay={() => playContext(list, null, ctx)} onMenu={(e) => useMenu.getState().showArtist(e, name)}>
        <FavButton on={fav} onClick={toggleFav} />
        <WaveButton seed={{ kind: "artist", name }} label="Поток по исполнителю" />
        {!plain && <WaveButton seed={{ kind: "artist", name, only: true }} label={`Только ${name}`} />}
        <div className="flex-1" />
        {/* both are about the track list: without it (hidden in «Расположение») they would do nothing */}
        {tracksShown && <FilterButton state={flt.state} setState={flt.setState} defaultLabel="Сначала любимые" searchLabel="Найти у исполнителя" />}
        {!plain && tracksShown && bodyCount > 1 && (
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
        )}
      </PlayControls>
      {sections.map((i) =>
        i.id === "tracks" ? (
          <div key={i.id} className="pb-6">
            <TrackList tracks={flt.list} onPlay={(k) => playContext(flt.list, k, ctx)} />
          </div>
        ) : i.id === "albums" ? (
          <div key={i.id}>{ownGrid}</div>
        ) : i.id === "discography" ? (
          <Releases key={i.id} name={name} />
        ) : i.id === "soundcloud" ? (
          <ScOnly key={i.id} name={name} />
        ) : i.id === "youtube" ? (
          <YtOnArtist key={i.id} name={name} />
        ) : i.id === "appears" ? (
          <div key={i.id}>{appearsOn}</div>
        ) : null,
      )}
    </div>
  );
}

/** The artist's discography on Deezer, newest first: what came out and what the library lacks. */
function Releases({ name }: { name: string }) {
  const { data } = useQuery({
    queryKey: ["releases", name],
    queryFn: () => api.artistReleases(name),
    staleTime: 3_600_000,
  });
  const [all, setAll] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const [showSuspect, setShowSuspect] = useState(false);
  if (!data?.length) return null;
  const hidden = data.filter((a) => a.hidden); // «не этого исполнителя»: only under «Скрытые»
  // looks like a namesake's (owner 2026-12-21, drowsyy): folded below, one click says «это его»
  const suspect = data.filter((a) => !a.hidden && a.suspect);
  const shown = data.filter((a) => !a.hidden && !a.suspect);
  const missing = shown.filter((a) => !a.in_library); // a part-owned album: «есть N из M» in the full list, «весь альбом» on its page
  const list = all ? shown : missing.slice(0, 12);
  if (!list.length && !hidden.length && !suspect.length) return null;
  return (
    <section className="pb-10 pt-2">
      <div className="mb-2 flex flex-wrap items-baseline gap-x-3 gap-y-1 px-6">
        <h2 className="whitespace-nowrap text-xl font-bold">Ещё у исполнителя</h2>
        <span className="whitespace-nowrap text-xs text-faint">Deezer · нет в библиотеке: {missing.length}</span>
        {/* one word in the heading, not a line of its own (owner 2026-12-21: took too much room) */}
        {suspect.length > 0 && (
          <button
            className="ml-auto whitespace-nowrap text-xs text-faint hover:text-fg"
            onClick={() => setShowSuspect(!showSuspect)}
            title="Deezer иногда склеивает тёзок в одного исполнителя. Эти релизы на него не похожи: сборники незнакомых исполнителей или длинные альбомы чужого лейбла и жанра"
          >
            {showSuspect ? "скрыть тёзку" : `тёзка? ${suspect.length}`}
          </button>
        )}
        <button className={`${suspect.length ? "" : "ml-auto "}whitespace-nowrap text-xs text-muted hover:text-fg`} onClick={() => setAll(!all)}>
          {all ? "Только недостающее" : `Вся дискография (${shown.length})`}
        </button>
      </div>
      <div className={grid}>
        {list.map((a) => (
          <DzCard key={a.deezer_id} a={a} sub={[a.release_date?.slice(0, 4), kindOf(a)].filter(Boolean).join(" · ")} />
        ))}
      </div>
      {suspect.length > 0 && showSuspect && (
        <div className="mt-4">
          <div className="mb-2 px-6 text-xs text-faint">Похоже, другой исполнитель с тем же именем: Deezer склеил тёзок. «Это его» — вернуть в дискографию</div>
          <div className={`${grid} opacity-70`}>
            {suspect.map((a) => (
              <DzCard key={a.deezer_id} a={a} sub={[a.release_date?.slice(0, 4), kindOf(a)].filter(Boolean).join(" · ")} />
            ))}
          </div>
        </div>
      )}
      {hidden.length > 0 && (
        <div className="mt-6">
          <button className="mb-3 px-6 text-xs text-muted hover:text-fg" onClick={() => setShowHidden(!showHidden)}>
            {showHidden ? "Скрыть список" : `Скрытые: не этого исполнителя (${hidden.length})`}
          </button>
          {showHidden && (
            <div className={`${grid} opacity-60`}>
              {hidden.map((a) => (
                <DzCard key={a.deezer_id} a={a} sub={[a.release_date?.slice(0, 4), kindOf(a)].filter(Boolean).join(" · ")} />
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/** What the artist released only on SoundCloud (owner 2026-12-14): leaks, demos, freestyles — what Deezer lacks.
 * Core looks every upload up in the store, so the first time takes up to half a minute: it runs in the background
 * and the heading says so. `inSearch`: the same list in «Поиск» when the query is the artist's name. */
export function ScOnly({ name, inSearch }: { name: string; inSearch?: boolean }) {
  const { data } = useQuery({
    queryKey: ["sc-only", nameKey(name)],
    queryFn: () => api.artistSoundcloud(name),
    staleTime: 600_000,
    refetchInterval: (q) => (q.state.data?.updating ? 3000 : false),
  });
  const [all, setAll] = useState(false);
  const items = data?.items ?? [];
  if (!items.length && !data?.updating) return null;
  const missing = items.filter((a) => !a.in_library);
  const list = all ? items : missing.slice(0, 12);
  const sub = (a: (typeof items)[number]) => [inSearch ? a.artist : null, a.release_date?.slice(0, 4), kindOf(a)].filter(Boolean).join(" · ");
  return (
    <section className={inSearch ? "" : "pb-10 pt-2"}>
      <div className={`mb-2 flex flex-wrap items-baseline gap-x-3 gap-y-1 px-6 ${inSearch ? "pt-5" : ""}`}>
        <h2 className={`flex items-center gap-2 whitespace-nowrap ${inSearch ? "text-sm font-medium text-muted" : "text-xl font-bold"}`}>
          <ICloud size={inSearch ? 14 : 18} className="self-center text-[#ff5500]" />
          Только на SoundCloud
        </h2>
        <span className="whitespace-nowrap text-xs text-faint">
          {!items.length
            ? "ищу: сверяю каждую загрузку с Deezer, в первый раз до полуминуты…"
            : `нет в Deezer · нет в библиотеке: ${missing.length}${data?.updating ? " · обновляю…" : ""}`}
        </span>
        {items.length > missing.length || missing.length > 12 ? (
          <button className="ml-auto whitespace-nowrap text-xs text-muted hover:text-fg" onClick={() => setAll(!all)}>
            {all ? "Только недостающее" : `Все (${items.length})`}
          </button>
        ) : null}
      </div>
      {!!list.length && (
        <div className={grid}>
          {list.map((a) => (
            <DzCard key={`sc${a.deezer_id}`} a={a} sub={sub(a)} noBadge />
          ))}
        </div>
      )}
    </section>
  );
}

/** Right click on the artist's picture: own photo (any image; Core crops it to a square and shrinks it)
 * or back to Deezer / the cover. */
function usePhotoMenu(name: string) {
  const qc = useQueryClient();
  const photos = useArtistPhotos();
  const mine = !!photos?.user.includes(nameKey(name));
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ["artist-photos"] });
  useEffect(() => {
    if (!at) return;
    const close = () => setAt(null);
    const key = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", key);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", key);
      window.removeEventListener("blur", close);
    };
  }, [at]);
  const item = "block w-full rounded-[4px] px-3 py-1.5 text-left text-sm hover:bg-surface-3";
  const open = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation(); // the header has a menu of its own
    setAt({ x: e.clientX, y: e.clientY });
  };
  const menu = (
    <>
      <input
        ref={input}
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
      {at && (
        <div
          style={{
            left: Math.min(at.x, window.innerWidth - 230),
            top: Math.min(at.y, window.innerHeight - 90),
          }}
          className="fixed z-50 min-w-52 rounded-[6px] border border-surface-3 bg-surface-2 p-1"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            className={item}
            onClick={() => {
              setAt(null);
              input.current?.click();
            }}
          >
            {mine ? "Другое фото…" : "Своё фото…"}
          </button>
          {mine && (
            <button
              className={item}
              onClick={async () => {
                setAt(null);
                await api.resetArtistPhoto(name);
                await refresh();
              }}
            >
              Сбросить фото
            </button>
          )}
        </div>
      )}
    </>
  );
  return { open, menu };
}

function FavButton({ on, onClick }: { on: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className={`rounded-full p-2 ${on ? "text-accent" : "text-muted hover:text-fg"}`}
      title={on ? "Убрать из любимых" : "Добавить в любимые"}
    >
      <IHeart size={22} filled={on} />
    </button>
  );
}
