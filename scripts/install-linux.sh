#!/usr/bin/env bash
# Hearth in the application menu (niri / fuzzel / any launcher reading .desktop files). Re-run after moving the folder.
set -euo pipefail
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export PATH="$HOME/.local/bin:$PATH"
node="$(command -v node || true)"
[ -n "$node" ] || { echo "node не найден (нужен Node.js 22+)"; exit 1; }

hicolor="${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor"
apps="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
mkdir -p "$apps"
# every size: 16–48 are a simplified drawing, readable in panels and menus
for png in "$repo"/desktop/build/icons/*.png; do
  sz="$(basename "$png" .png)"
  mkdir -p "$hicolor/${sz}x${sz}/apps"
  install -m 644 "$png" "$hicolor/${sz}x${sz}/apps/hearth.png"
done
gtk-update-icon-cache -q "$hicolor" 2>/dev/null || true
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
