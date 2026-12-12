// "ПК онлайн · синхронизировано 3 мин назад" (SPEC §4.3). Hidden until sync is set up.
import { fmtAgo, plural } from "../lib/format";
import { useNav } from "../lib/nav";
import { useSyncStatus } from "../lib/queries";

export function SyncIndicator({ compact }: { compact?: boolean }) {
  const { data } = useSyncStatus();
  const go = useNav((s) => s.go);
  if (!data) return null;
  const hub = data.hubs[0];
  let dot = "bg-surface-3";
  let text: string;
  if (data.role === "hub") {
    dot = data.listening ? "bg-accent" : "bg-danger";
    text = data.listening
      ? data.devices.length
        ? `Главный · подключено ${data.devices.length} ${plural(data.devices.length, "устройство", "устройства", "устройств")}`
        : "Главный компьютер"
      : "Главный · сеть недоступна";
  } else if (hub) {
    if (data.running) {
      dot = "bg-accent animate-pulse";
      text = "Обмениваюсь с главным…";
    } else if (hub.online) {
      dot = hub.last_error ? "bg-danger" : "bg-accent";
      text = `${hub.name} онлайн · ${fmtAgo(hub.last_sync_at)}`;
    } else {
      text = `${hub.name} не в сети · ${fmtAgo(hub.last_sync_at)}`;
    }
  } else return null;
  return (
    <button
      onClick={() => go({ page: "settings" })}
      title={hub?.last_error ? `Ошибка: ${hub.last_error}` : text}
      className={`flex w-full items-center gap-2 rounded-sm text-xs text-muted hover:text-fg ${compact ? "justify-center py-2" : "px-3 py-1.5"}`}
    >
      <span className={`h-2 w-2 shrink-0 rounded-full ${dot}`} />
      {!compact && <span className="truncate">{text}</span>}
    </button>
  );
}
