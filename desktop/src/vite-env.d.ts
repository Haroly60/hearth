/// <reference types="vite/client" />

interface Window {
  hearth?: {
    coreUrl: string;
    platform: string;
    look?: string;
    /** "core": the queue lives in Core (src/brain) */
    queue?: string;
    showInFolder(p: string): Promise<void>;
    pickFolder(): Promise<string | null>;
    saveShare(name: string): Promise<string | null>;
    openShare(): Promise<string | null>;
    pathOf(f: File): string;
    nowPlaying(np: unknown): void;
    onShown?(cb: (shown: boolean) => void): () => void;
    onPlayerCmd(cb: (cmd: { type: string; value?: unknown }) => void): () => void;
    theme: {
      get(): Promise<import("./lib/scheme").ThemeSource[]>;
      onUpdate(cb: (sources: import("./lib/scheme").ThemeSource[]) => void): () => void;
    };
    zoom?: { set(f: number): void; onKey(cb: (dir: number) => void): () => void };
    restart?(): Promise<boolean>;
    autostart?: { get(): Promise<{ supported: boolean; on: boolean }>; set(on: boolean): Promise<{ supported: boolean; on: boolean }> };
    win: { minimize(): void; maximize(): void; close(): void; quit?(): void; onCloseAsk?(cb: (o: { tray: boolean }) => void): () => void; closeAnswer?(a: "stay" | "quit" | "cancel"): void };
    packaged?: string | null;
    uiState?: { save(json: string): void; load(): string | null };
    updates?: {
      get(): Promise<import("./lib/updates").UpdateState>;
      check(experimental?: boolean): Promise<import("./lib/updates").UpdateState>;
      experimental(): Promise<import("./lib/updates").UpdateState>;
      stable(): Promise<import("./lib/updates").UpdateState>;
      download(): Promise<import("./lib/updates").UpdateState>;
      install(): Promise<void>;
      prefs(p: { channel?: "stable" | "early"; auto?: boolean }): Promise<import("./lib/updates").UpdateState>;
      onState(cb: (s: import("./lib/updates").UpdateState) => void): () => void;
    };
  };
}
