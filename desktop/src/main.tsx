import "@fontsource-variable/onest";
import "@fontsource-variable/unbounded";
import "./index.css";

import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient as qc } from "./lib/queryClient";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App";
import { useNav } from "./lib/nav";
import { usePlayer } from "./player/store";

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
