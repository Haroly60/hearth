# Выпуск версии (установщики)

Перед тегом: описание `docs/releases/<версия без v>.md` (правило — в CLAUDE.md). Без него workflow не выпускает релиз.

Сборку делает GitHub Actions (`.github/workflows/release.yml`) по тегу; ключей заводить не нужно (токен — свой у workflow).

- **Стабильная**: `git tag v1.0.0 && git push origin v1.0.0`
- **Ранний доступ**: тег с «-»: `v1.1.0-beta.1` → pre-release; его получают только те, у кого в Настройках ветка «Ранний доступ».

Через ~15 минут в Releases: `Hearth-<версия>-linux-x86_64.AppImage`, `Hearth-<версия>-win-x64.exe`, `Hearth-<версия>-mac-arm64.dmg`, `…-mac-x64.dmg` (+ latest*.yml для обновлений).
Установленные программы найдут версию сами (при запуске и каждые 4 часа).

Версия берётся из тега (package.json в репо не трогать). Номер только растёт: откатов нет — база уже мигрирована вперёд.

**Проверить сборку без выпуска**: `git push origin <ветка>:build-check` — те же четыре сборки, установщики лежат в артефактах запуска, на
маках ещё и проверка (`desktop/scripts/macsmoke.mjs`: импорт, проигрывание, снимки окна в артефакте `smoke-*`).

## Локально (Linux)
```
cd core && uv run pyinstaller packaging/hearth-core.spec --noconfirm --distpath build/pyi-dist --workpath build/pyi-work
cd ../desktop && npm run build && node scripts/fetch-tools.mjs && npx electron-builder --linux AppImage --publish never
```
Проверять только на копии данных: `HEARTH_DATA=<копия> HOME=<пустая папка> release/linux-unpacked/hearth --mute-audio`.

## Что знать
- Windows: без подписи (сертификат платный) SmartScreen один раз скажет «неизвестный издатель» → «Подробнее» → «Выполнить в любом случае».
- macOS: подпись ad-hoc (без Apple Developer, 99 $ в год), поэтому первый запуск — через «Всё равно открыть», а обновления только вручную (`updater.ts`, `manual`). ffmpeg собирается из исходников (`build-ffmpeg-mac.sh`), кэшируется.
- Linux: AppImage нужен FUSE 2 (`sudo apt install libfuse2t64` на Ubuntu 24.04+). Песочницу Chromium при блокировке AppArmor обходит обёртка (scripts/after-pack.cjs).
- yt-dlp в собранной версии обновляется сам (раз в день с PyPI, проверка импорта, работает со следующего запуска): `<data>/addons/yt-dlp/`.
