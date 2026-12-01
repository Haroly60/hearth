#!/usr/bin/env bash
# Hearth in the application menu (niri / fuzzel / any launcher reading .desktop files). Re-run after moving the folder.
set -euo pipefail
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export PATH="$HOME/.local/bin:$PATH"
node="$(command -v node || true)"
[ -n "$node" ] || { echo "node не найден (нужен Node.js 22+)"; exit 1; }

icons="${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor/512x512/apps"
apps="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
mkdir -p "$icons" "$apps"
install -m 644 "$repo/desktop/build/icon.png" "$icons/hearth.png"
# an absolute icon path: launchers that do not search the user's hicolor theme (no index.theme) still find it
install -m 644 "$repo/desktop/build/icon.png" "${XDG_DATA_HOME:-$HOME/.local/share}/icons/hearth.png"

cat > "$apps/hearth.desktop" <<DESK
[Desktop Entry]
Type=Application
Name=Hearth
GenericName=Музыкальный плеер
Comment=Твоя музыка, поиск оригиналов, «Поток»
Exec="$node" "$repo/desktop/scripts/launch.mjs"
Icon=${XDG_DATA_HOME:-$HOME/.local/share}/icons/hearth.png
Terminal=false
Categories=AudioVideo;Audio;Player;Music;
Keywords=music;player;audio;музыка;плеер;
StartupWMClass=hearth
StartupNotify=false
DESK
chmod 644 "$apps/hearth.desktop"
command -v update-desktop-database >/dev/null && update-desktop-database -q "$apps" || true
command -v gtk-update-icon-cache >/dev/null && gtk-update-icon-cache -q -t "${icons%/512x512/apps}" || true
echo "Готово: Hearth есть в меню приложений ($apps/hearth.desktop)"
