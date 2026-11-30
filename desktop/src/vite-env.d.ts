/// <reference types="vite/client" />

interface Window {
  hearth?: {
    coreUrl: string;
    platform: string;
    showInFolder(p: string): Promise<void>;
    pickFolder(): Promise<string | null>;
    nowPlaying(np: unknown): void;
    onPlayerCmd(cb: (cmd: { type: string; value?: unknown }) => void): () => void;
    win: { minimize(): void; maximize(): void; close(): void };
  };
}
