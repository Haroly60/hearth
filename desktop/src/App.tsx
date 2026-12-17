import { YtChannelPage } from "./pages/YtChannel";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef } from "react";

import { ContextMenu } from "./components/ContextMenu";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { IChevron } from "./components/icons";
import { NowPlaying } from "./components/NowPlaying";
import { ComplaintDialog, TrackCards } from "./components/Complaint";
import { ListenOffer } from "./components/ListenOffer";
import { PlayerBar } from "./components/PlayerBar";
import { QueuePanel } from "./components/QueuePanel";
import { Sidebar } from "./components/Sidebar";
import { TagEditor } from "./components/TagEditor";
import { FriendOffers } from "./components/FriendOffers";
import { ShareDrop } from "./components/Share";
import { PairRequests } from "./components/PairRequests";
import { ToastHost } from "./components/Toast";
import { WindowControls } from "./components/WindowControls";
import { CORE } from "./lib/api";
import { useAutoUpdater } from "./lib/autoupdate";
import { useHotkeys } from "./lib/hotkeys";
import { useQueueRight } from "./lib/layout";
import { useNav, useUI } from "./lib/nav";
import { useScrollMemory } from "./lib/pagememory";
import { useThemeSync } from "./lib/theme";
import { useTrackMap, useTracks } from "./lib/queries";
import { AlbumPage, ArtistPage } from "./pages/Album";
import { Flow } from "./pages/Flow";
import { Friends } from "./pages/Friends";
import { Home } from "./pages/Home";
import { Library } from "./pages/Library";
import { PlaylistPage } from "./pages/Playlist";
import { Review } from "./pages/Review";
import { Search } from "./pages/Search";
import { DzAlbumPage } from "./pages/DzAlbum";
import { SharedPage } from "./pages/Shared";
import { Settings } from "./pages/Settings";
import { Stats } from "./pages/Stats";
import { usePlayer } from "./player/store";

function Page() {
  const r = useNav((s) => s.route);
  switch (r.page) {
    case "home":
      return <Home />;
    case "search":
      return <Search initial={r.q} view={r.view} />;
    case "library":
      return <Library tab={r.tab} />;
    case "album":
      return <AlbumPage id={r.id} />;
    case "artist":
      return <ArtistPage name={r.name} />;
    case "ytchannel":
      return <YtChannelPage key={r.id} id={r.id} name={r.name} />;
    case "dzalbum":
      return <DzAlbumPage id={r.id} sc={r.sc} />;
    case "shared":
      return <SharedPage key={r.id} id={r.id} />;
    case "playlist":
      return <PlaylistPage id={r.id} />;
    case "review":
      return <Review />;
    case "stats":
      return <Stats />;
    case "flow":
      return <Flow />;
    case "friends":
      return <Friends />;
    case "settings":
      return <Settings />;
  }
}

/** Live updates from Core (job progress, library changes). Reconnects with backoff. */
function useCoreEvents() {
  const qc = useQueryClient();
  useEffect(() => {
    let ws: WebSocket | null = null;
    let stop = false;
    let delay = 500;
    const connect = () => {
      ws = new WebSocket(CORE.replace(/^http/, "ws") + "/ws");
      ws.onopen = () => (delay = 500);
      ws.onmessage = (m) => {
        const ev = JSON.parse(m.data);
        if (ev.type === "job") qc.invalidateQueries({ queryKey: ["jobs"] });
        if (ev.type === "ingest") qc.invalidateQueries({ queryKey: ["ingest"] });
        if (ev.type === "sync") {
          qc.invalidateQueries({ queryKey: ["sync"] });
          qc.invalidateQueries({ queryKey: ["pending"] });
        }
        if (ev.type === "pair_request") qc.invalidateQueries({ queryKey: ["pairRequests"] });
        if (ev.type === "offers") qc.invalidateQueries({ queryKey: ["offers"] });
        if (ev.type === "friends") qc.invalidateQueries({ queryKey: ["friends"] });
        if (ev.type === "library_changed") qc.invalidateQueries();
      };
      ws.onclose = () => {
        if (!stop) setTimeout(connect, (delay = Math.min(delay * 2, 10_000)));
      };
    };
    connect();
    return () => {
      stop = true;
      ws?.close();
    };
  }, [qc]);
}

export function App() {
  const qc = useQueryClient();
  const queueOpen = useUI((s) => s.queueOpen);
  const queueRight = useQueueRight();
  const route = useNav((s) => s.route);
  const { back, fwd, goBack, goForward } = useNav();
  const { data: tracks } = useTracks();
  const byId = useTrackMap();
  const restore = usePlayer((s) => s.restore);
  const mainRef = useRef<HTMLElement>(null);

  useCoreEvents();
  useThemeSync();
  useAutoUpdater();
  useHotkeys(useCallback(() => qc.invalidateQueries({ queryKey: ["tracks"] }), [qc]));

  useEffect(() => {
    if (tracks) restore(byId);
  }, [tracks, byId, restore]);

  useScrollMemory(mainRef, route);

  // mouse back/forward buttons
  useEffect(() => {
    const h = (e: MouseEvent) => {
      if (e.button === 3) goBack();
      if (e.button === 4) goForward();
    };
    window.addEventListener("mouseup", h);
    return () => window.removeEventListener("mouseup", h);
  }, [goBack, goForward]);

  return (
    <div className="flex h-full flex-col">
      <div className="flex min-h-0 flex-1">
        {queueOpen && !queueRight && <QueuePanel />}
        <div className="relative flex min-w-0 flex-1">
        <Sidebar />
        <main ref={mainRef} className="@container relative min-w-0 flex-1 overflow-y-auto border-l border-surface-2 bg-surface">
          <div className="drag-region sticky top-0 z-20 flex h-12 items-center gap-1 bg-surface px-3">
            {(
              [
                [goBack, back.length, "left", "Назад"],
                [goForward, fwd.length, "right", "Вперёд"],
              ] as const
            ).map(([fn, n, dir, label]) => (
              <button
                key={dir}
                onClick={fn}
                disabled={!n}
                title={label}
                className="no-drag rounded-full p-1.5 text-muted hover:bg-surface-2 hover:text-fg disabled:opacity-30 disabled:hover:bg-transparent"
              >
                <IChevron dir={dir} size={18} />
              </button>
            ))}
            <div className="flex-1" />
            {!queueRight && <WindowControls />}
          </div>
          <ErrorBoundary resetKey={JSON.stringify(route)}>
            <Page />
          </ErrorBoundary>
        </main>
        <NowPlaying />
        </div>
        {queueRight && <QueuePanel right />}
      </div>
      <PlayerBar />
      <ToastHost />
      <ListenOffer />
      <ComplaintDialog />
      <TrackCards />
      <PairRequests />
      <FriendOffers />
      <ShareDrop />
      <ContextMenu />
      <TagEditor />
    </div>
  );
}
