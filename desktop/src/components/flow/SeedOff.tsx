// «Поток по треку / исполнителю / альбому» → the plain one in one click (owner 2026-12-22: getting back from a wave
// started on a track was hard). A small pill with the wave's name and ✕ wherever «Поток» is shown while such a wave
// plays: the track that sounds plays on, the plain «Поток» comes after it.
import { useFlow, useFlowSwitch } from "../../lib/flow";
import { usePlayer } from "../../player/store";
import { IX } from "../icons";

export function plainFlow() {
  const p = usePlayer.getState();
  return useFlow.getState().start(null, [], p.current() ? { after: true } : {});
}

/** «Поток: uwu» → «по «uwu»»; «Поток новинок», «Только X» as they are */
const short = (name: string) => (name.startsWith("Поток: ") ? `по «${name.slice(7)}»` : name);

export function SeedOff({ className = "", tone = "plain", full }: { className?: string; tone?: "plain" | "dark" | "accent"; full?: boolean }) {
  const { seedName, loading } = useFlowSwitch();
  if (!seedName) return null;
  const look =
    tone === "dark" ? "bg-black/55 text-white hover:bg-black/70" : tone === "accent" ? "bg-accent text-accent-fg hover:opacity-90" : "bg-surface-3 text-fg hover:bg-fg/20";
  return (
    <button
      data-flow-ctl
      disabled={loading}
      onClick={(e) => {
        e.stopPropagation();
        void plainFlow();
      }}
      title={`Выключить «${seedName}»: этот трек доиграет, дальше обычный «Поток»`}
      className={`inline-flex max-w-full items-center gap-1 rounded-full py-0.5 pl-2.5 pr-1.5 text-xs transition-colors disabled:opacity-50 ${look} ${className}`}
    >
      <span className="truncate">{full ? seedName : short(seedName)}</span>
      <IX size={12} className="shrink-0 opacity-70" />
    </button>
  );
}
