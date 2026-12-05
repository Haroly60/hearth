/// <reference types="vite/client" />

interface Window {
  hearth?: {
    coreUrl: string;
    platform: string;
    showInFolder(p: string): Promise<void>;
    pickFolder(): Promise<string | null>;
    nowPlaying(np: unknown): void;
    onPlayerCmd(cb: (cmd: { type: string; value?: unknown }) => void): () => void;
    theme: {
      get(): Promise<import("./lib/scheme").ThemeSource[]>;
      onUpdate(cb: (sources: import("./lib/scheme").ThemeSource[]) => void): () => void;
    };
    zoom?: { set(f: number): void; onKey(cb: (dir: number) => void): () => void };
    restart?(): Promise<boolean>;
    autostart?: { get(): Promise<{ supported: boolean; on: boolean }>; set(on: boolean): Promise<{ supported: boolean; on: boolean }> };
    win: { minimize(): void; maximize(): void; close(): void };
  };
}
