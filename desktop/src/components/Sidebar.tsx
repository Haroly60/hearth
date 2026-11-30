import { useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "../lib/api";
import { type Route, useNav } from "../lib/nav";
import { usePlaylists } from "../lib/queries";
import { IAlert, IHome, ILibrary, IPlus, ISearch, ISettings, IWave } from "./icons";

function NavItem({ r, icon, label, badge }: { r: Route; icon: React.ReactNode; label: string; badge?: number }) {
  const route = useNav((s) => s.route);
  const go = useNav((s) => s.go);
  const active = route.page === r.page;
  return (
    <button
      onClick={() => go(r)}
      className={`flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm font-semibold transition ${
        active ? "bg-surface-2 text-fg" : "text-muted hover:text-fg"
      }`}
    >
      {icon}
      <span className="flex-1 text-left">{label}</span>
      {!!badge && <span className="rounded-full bg-accent px-1.5 text-[11px] font-bold text-accent-fg">{badge}</span>}
    </button>
  );
}

export function Sidebar() {
  const { data: playlists } = usePlaylists();
  const route = useNav((s) => s.route);
  const go = useNav((s) => s.go);
  const qc = useQueryClient();
  const { data: info } = useQuery({ queryKey: ["info"], queryFn: api.info, refetchInterval: 30_000 });
  const review = info?.match?.review ?? 0;

  const create = async () => {
    const { id } = await api.createPlaylist(`Мой плейлист №${(playlists?.length ?? 0) + 1}`);
    await qc.invalidateQueries({ queryKey: ["playlists"] });
    go({ page: "playlist", id });
  };

  return (
    <nav className="flex w-60 shrink-0 flex-col gap-2 bg-bg p-2">
      <div className="rounded-lg bg-surface p-2">
        <NavItem r={{ page: "home" }} icon={<IHome size={20} />} label="Главная" />
        <NavItem r={{ page: "search" }} icon={<ISearch size={20} />} label="Поиск" />
        <button
          disabled
          title="Этап M8: персональная волна"
          className="flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm font-semibold text-faint"
        >
          <IWave size={20} />
          <span className="flex-1 text-left">Поток ★</span>
          <span className="text-[10px] font-normal">скоро</span>
        </button>
        <NavItem r={{ page: "library" }} icon={<ILibrary size={20} />} label="Библиотека" />
        <NavItem r={{ page: "review" }} icon={<IAlert size={20} />} label="Проверить" badge={review} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col rounded-lg bg-surface p-2">
        <div className="flex items-center justify-between px-3 py-2">
          <span className="text-sm font-semibold text-muted">Плейлисты</span>
          <button className="rounded-full p-1 text-muted hover:bg-surface-2 hover:text-fg" onClick={create} title="Создать плейлист">
            <IPlus size={16} />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto">
          <button
            onClick={() => go({ page: "library", tab: "liked" })}
            className={`w-full truncate rounded-md px-3 py-1.5 text-left text-sm ${
              route.page === "library" && route.tab === "liked" ? "bg-surface-2 text-fg" : "text-muted hover:text-fg"
            }`}
          >
            ♥ Любимые треки
          </button>
          {(playlists ?? []).map((p) => (
            <button
              key={p.id}
              onClick={() => go({ page: "playlist", id: p.id })}
              className={`w-full truncate rounded-md px-3 py-1.5 text-left text-sm ${
                route.page === "playlist" && route.id === p.id ? "bg-surface-2 text-fg" : "text-muted hover:text-fg"
              }`}
            >
              {p.name}
            </button>
          ))}
        </div>
        <NavItem r={{ page: "settings" }} icon={<ISettings size={18} />} label="Настройки" />
      </div>
    </nav>
  );
}
