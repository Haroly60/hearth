# PROGRESS

Обновлено: 2026-12-01.

## Текущий этап
M7 🟡: синк написан, сценарии §13 проходят автотестами (tests/test_sync.py, 2–3 Core в процессе) и живым прогоном двух `hearth serve`. Ждёт ручной проверки с Windows-hub + Tailscale. M5 ждёт приёмки на эталонном CSV.

## Этапы
- M0 ✅ `make dev` → Electron + Core sidecar, /health. CI: `.github/workflows/ci.yml`.
- M1 ✅* импорт ~/Music: 926 треков, 0 ошибок, повторный скан идемпотентен. Сопоставление 90.9% (цель ≥95% не достигнута: 44 трека отсутствуют в Deezer/iTunes). Отчёт: `hearth library report`.
- M2 ✅ плеер (Web Audio, gapless, equal-power crossfade, EQ ±6 дБ c bypass, ReplayGain), MPRIS (mpris-service в main), хоткеи, очередь слева (dnd), умное shuffle + «по кругу с весами» (shuffle+repeat all).
- M3 ✅ тема: niri KDL (v1/v2 compat, include по порядку), pywal/wallust/matugen(DMS) JSON, Windows accent; HCT-схема + WCAG; live ~0.3 с; акцент из обложки.
- M4 ✅* визуализатор 60 FPS (3 стиля), lyrics + offset (op-log). Рассинхрон 22–37 мс измерен только при видимом окне.
- M5 🟡 ingest: canon (Deezer, explicit-first, Spotify og-теги, ISRC, Exportify CSV), источники YouTube(yt-dlp)/slskd/«Входящие», скоринг §6.4, отпечаток vs превью, fake-lossless, censor-gaps, review-очередь, replace version, `hearth eval search`, `hearth library audit` (предложил 11 замен). Live-прогон 10 треков библиотеки: 10/10, 0 FP.
- Фидбек «от разраба.txt» (2026-12-01) ✅: визуализатор ниже + ползунок «Высота» (vizScale, по умолч. 0.5); кнопки окна свернуть/развернуть/закрыть (WindowControls, верхняя полоса = drag-region); дубли → «Проверить»: исполнители по name_key (43 группы), треки по названию+исполнителю+длит. ±3 с (64 группы), слияние только по подтверждению, алиасы-«заметки» (Lxner = LXNER) применяются при импорте/матчинге/ingest/правке.
- Артисты в Библиотеке/на странице исполнителя группируются по nameKey (как Core name_key) ещё до слияния; полосы визуализатора стоят прямо над плеером (base = H − 10px).
- Аватар исполнителя = самая частая обложка его СОЛЬНЫХ треков (вкл. альбомные), иначе любых (`dedup.artist_covers` / `useArtistCovers`): Библиотека, страница исполнителя (круглая), избранное, топы. Варианты написания ника предлагаются только если есть треки с этим написанием (album-only не в счёт).
- M6 ✅ `hearth/stats/metrics.py` (чистые функции: удержание = медиана доли, скип/ранний скип <30 с без «stopped», аффинити half-life 60 д: полный +1, ранний скип −0.5, лайк ±3 без затухания, фит ×0.5; часы/дни в локальном tz; серия дней) + `GET /stats?days=&tz=` + экран «Статистика» (плитки, по дням/часам, топы, пропуски, аффинити, источники, жанры). Офлайн: события сначала в localStorage (`hearth.pendingEvents`), уходят после ответа Core; id с клиента → повторная отправка идемпотентна; beforeunload пишет «stopped». Тесты: tests/test_stats.py.
- M7 🟡 `hearth/sync/`: store (ops по rowid, apply, rehome_user, GC файлов), server (/sync/*: pair/claim, hello, pull, push, file (Range), files/wanted, upload chunks+done с проверкой audio_hash) — отдельный слушатель `sync_host:sync_port` (0.0.0.0:47801) только при role=hub; client (pair → бэкап БД + rehome на user hub-а; run_once: push → pull → upload → download → remove); service (поток: hello каждые 45 с, синк при появлении; hub: GC). Локальное API /peers/*. UI: индикатор в сайдбаре, Настройки → Синхронизация (роль, код, адрес, подключённые). Первый синк реальной БД (63.5k ops) ~30 с, данные совпали. Windows: core.ts ищет uv.exe, гасит Core через taskkill /T; scripts/windows-setup.ps1.
- Sync доработки: обложки ходят в обе стороны (/sync/cover, covers/wanted, проверка sha256); files.path_rel пира не применяется, если у нас файл лежит по своему пути; одинаковые файлы, импортированные на двух устройствах до сопряжения, сливает hub (`/sync/reconcile` после push, `store.reconcile_same_file`: matched > isrc > palette > старше > id). Тест test_same_music_imported_on_both_devices.
- Альбомы, разбитые на синглы: `library/regroup.py` (дискография артиста Deezer → альбом/EP с ≥2 треками пользователя; ISRC, иначе название+длительность ±3 с; сборники игнор) → reports/album_regroup.json; «Проверить» → «Собрать» / «Собрать все» / «Не надо» (dedup_ignore kind=album). Реальная библиотека: 17 альбомов, 20 треков, скан 166 с. Пользователь ещё не применял.
- M8 ✅(v1) `recs/engine.py`: вкус = metrics.affinity + лайки + базовый вес по составу библиотеки; кандидаты Deezer (related→top, artist radio, соседство в публичных плейлистах; фильтр: есть в библиотеке / артист со скипами/дизлайком; ≤3 на артиста), кэш reports/recs_candidates.json 12 ч; «Радио по треку» (тот же/related артист, аффинити, штрафы недавнего и скипов); «Поток» = порции 15 (знакомое из библиотеки / новое из буфера по ползунку, «только любимое», реакции сессии по артисту), бесконечная подгрузка при ≤3 в очереди; буфер «Предпрослушивание» = tracks.preview (скрыт из библиотеки), FlowService каждые 10 мин доливает до 50 через ingest origin=flow (только AUTO, низкий приоритет), на hub или на узле без hub/hub офлайн; лайк/дослушивание → в библиотеку, ранний скип → удаление. UI: страница «Поток», карточка на Главной, «Радио по треку» в контекстном меню, «новое» в плеер-баре, «Новые находки» с «Добавить». Проверено: 164 кандидата на реальной библиотеке, живой ingest «Идол — Pharaoh» → preview (0.94).
- Фидбек 2026-12-01 (2): ▶ при наведении на исполнителя/альбом (Card onPlay, HoverPlay; lib/play.ts useQuickPlay); автоволна после конца очереди без повтора (queueEndListeners → «Поток» с seed контекста, настройка «Волна после окончания»); волны по исполнителю/альбому/треку (FlowSession.seed: свои артисты +2.2, related +1.2, прочие −1; кнопки на страницах, в контекстном меню, в плеер-баре); мягкое правило «не тот же артист подряд»; порядок на странице исполнителя (сначала треки/альбомы); мини-визуализатор-«звёздочка» в плеер-баре (MiniViz, левее караоке), очередь — крайняя справа; клик по названию трека → альбом (TrackList, очередь); запоминание окна (userData/window-state.json, проверка что монитор есть); «Альбомы с одинаковым названием» в «Проверить» (dedup.album_groups: album_key без регистра/«- EP»/«- Single», общий артист; merge_albums). Причина дробления альбомов: matcher писал из пула потоков — find_or_create_album не видел чужих незакоммиченных альбомов → ALBUM_LOCK вокруг записи (matcher, ingest).
- M9–M11 ⬜

## Не доделано / ждёт пользователя
- Дубли: пользователь сам жмёт «Слить» в «Проверить» (ничего не слито автоматически). Треки с разной длительностью (>3 с) и одинаковым ISRC (Infinity 84/132 с, Поэма о боли) не предлагаются — вероятно, кривой матч, разобрать вручную.
- Ingest не проверяет дубль по ISRC/названию до скачивания (только по хешу) — новые дубли всплывут в «Проверить».
- Эталонный CSV из Exportify → `uv run hearth eval search --playlist X.csv` (приёмка M5: ≥90%, 0 clean/cut-feat).
- slskd (url/api_key/downloads_dir в `~/.local/share/hearth/config.json`) — клиент не проверен на живом сервере.
- AcoustID: ключ приложения в `~/.local/share/hearth/config.json` (acoustid_key), проверен живым lookup (СЕТИ → 0.99). Повторный матчинг библиотеки с ним не запускался.
- Exportify у пользователя не работает — приёмка M5 отложена.
- «Синхронизировать по аудио» (stable-ts/WhisperX на hub) — кнопка неактивна.
- MediaSession/SMTC для Windows не сделан (сейчас только MPRIS на Linux).
- Home «Поток» и sidebar «Поток» — заглушки до M8.

## Следующий шаг
Ручная приёмка M7: приложение на Windows запускается (2026-12-01), ноут ещё НЕ сопряжён (sync_peers пусто на 2026-12-01, хотя пользователь сказал «вроде норм»). Шаги: Tailscale на ноуте, ПК → hub + код, ноут → адрес+код. Затем M9 (мультипользовательность).

## Известные проблемы / грабли
- M8 не сделано (отложено): Last.fm (нет ключа lastfm_key), ListenBrainz, аудио-эмбеддинги (Essentia/CLAP) и настроение/энергия/«без вокала»/BPM, «Микс дня», подстройка весов по реакции. Сессия «Потока» артист-ориентированная, не векторная.
- Ноут не сопряжён → буфер «Потока» (до 50 треков, ~250 МБ) будет качать сам ноут.
- Sync: нет node↔node; токены не истекают (только «Отключить»); friend-изоляция проверена только фильтром user_id в pull/push (M9 добавит доступ к файлам/обложкам по владельцу). Слушатель hub на 0.0.0.0 (защита — токен), не только Tailscale/LAN.
- Windows: setup-скрипт падал из админского PowerShell (winget не ставит user-scope uv/ffmpeg) → теперь отказывается от admin, обновляет PATH, проверяет каждый шаг (UTF-8 BOM + CRLF, иначе PS 5.1 ломает кириллицу). Запуск на Windows ещё не подтверждён. Код на Windows: C:\Users\yevge\Music player (клон из git bundle; дальше — git pull из GitHub).
- Windows dev: Vite слушает 127.0.0.1 (localhost→::1 давал ERR_CONNECTION_REFUSED), порт не строгий, dev.mjs берёт реальный адрес; main.ts повторяет loadURL. Запуск: start-windows.cmd (npm.cmd — обход ExecutionPolicy).
- Репозиторий: приватный github.com/Haroly60/hearth (origin, master). Инструкции для Windows — через `git pull`. На ноуте нет tailscale.
- Окружение: Node/uv в `~/.local/bin` (Makefile добавляет в PATH). Electron на Ubuntu 26.04 требует AppArmor-профиль: `make apparmor` (уже установлен; путь к бинарю абсолютный).
- После изменений Core запущенное `make dev` надо перезапускать: Vite обновляет UI на лету, а Core — нет (было: /stats 404 → чёрный экран). Теперь страницы обёрнуты в ErrorBoundary.
- Не убивать процессы через `pkill -f` с паттерном, совпадающим с собственной командой; electron запускается как `electron --remote-debugging-port=9222 .` при `HEARTH_DEBUG_PORT`.
- Окно на невидимом workspace niri → rAF ~1 Гц, замеры FPS/синхронизации неверны.
- Скриншоты: `cd desktop && npm run shots` (Playwright, ширина эмулируется zoomFactor, т.к. размер окна задаёт niri).
- Долгие задачи (match/analyze/audit) запускать через `setsid nohup ... &` — фоновые задачи сессии умирают при перезапуске.
- Данные: `~/.local/share/hearth/` (hearth.db, library = hardlinks на ~/Music, covers, logs, reports).
