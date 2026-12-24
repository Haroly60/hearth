import "@fontsource-variable/onest";
import "@fontsource-variable/unbounded";
import "./index.css";

import { keepUiState, restoreUiState } from "./lib/uistate";

// before any store reads localStorage: settings come back from <data>/ui-state.json into an empty profile
restoreUiState();
/** nothing of Hearth in the window's storage: a new install (lib/looks.ts gives it the simple interface) */
const fresh = !Object.keys(localStorage).some((k) => k.startsWith("hearth."));
keepUiState();

// an experimental version: the queue lives in Core, this window shows it (src/brain). Core silent → as always, in the window
if (window.hearth?.queue === "core") {
  const { Link } = await import("./brain/link");
  const { CORE } = await import("./lib/api");
  const link = new Link(CORE);
  try {
    await link.open();
    (globalThis as { __hearthMirror?: unknown }).__hearthMirror = link;
    (await import("./brain/output")).connectOutput(link);
  } catch (e) {
    link.close();
    console.error("the queue stays in the window:", e);
  }
}

const [{ QueryClientProvider }, { queryClient: qc }, { StrictMode }, { createRoot }, { App }, { useNav }, { usePlayer }, { startLooks }] = await Promise.all([
  import("@tanstack/react-query"),
  import("./lib/queryClient"),
  import("react"),
  import("react-dom/client"),
  import("./App"),
  import("./lib/nav"),
  import("./player/store"),
  import("./lib/looks"),
]);
startLooks(fresh, window.hearth?.look);

// probes for check scripts (scripts/*check.mjs): navigate, read what the player holds
Object.assign(window, {
  __hearthNav: useNav.getState(),
  __hearthListen: (a: import("./lib/listen").Listenable) => void import("./lib/listen").then((m) => m.useListen.getState().start(a)),
  __hearthSeek: (ms: number) => usePlayer.getState().seek(ms),
  __hearthFlow: (seed: never) => import("./lib/flow").then((m) => m.useFlow.getState().start(seed)),
  // «heard to the end», without waiting for it
  __hearthEnd: () => import("./player/store").then((m) => {
    m.heardInFull();
    usePlayer.getState().next();
  }),
  __hearthPlayer: () => {
    const p = usePlayer.getState();
    const t = p.queue[p.index];
    return { queue: p.queue.length, index: p.index, title: t?.title ?? null, artists: t?.artists ?? null, ctx: p.context, playing: p.playing, file: t?.file ?? null, positionMs: p.positionMs, durationMs: p.durationMs };
  },
});


createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={qc}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
