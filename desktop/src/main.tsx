import "@fontsource-variable/onest";
import "@fontsource-variable/unbounded";
import "./index.css";

import { keepUiState, restoreUiState } from "./lib/uistate";

// before any store reads localStorage: settings come back from <data>/ui-state.json into an empty profile
restoreUiState();
keepUiState();

const [{ QueryClientProvider }, { queryClient: qc }, { StrictMode }, { createRoot }, { App }, { useNav }, { usePlayer }] = await Promise.all([
  import("@tanstack/react-query"),
  import("./lib/queryClient"),
  import("react"),
  import("react-dom/client"),
  import("./App"),
  import("./lib/nav"),
  import("./player/store"),
]);

// probes for check scripts (scripts/*check.mjs): navigate, read what the player holds
Object.assign(window, {
  __hearthNav: useNav.getState(),
  __hearthPlayer: () => {
    const p = usePlayer.getState();
    const t = p.queue[p.index];
    return { queue: p.queue.length, index: p.index, title: t?.title ?? null, ctx: p.context, playing: p.playing, file: t?.file ?? null, positionMs: p.positionMs, durationMs: p.durationMs };
  },
});


createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={qc}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
