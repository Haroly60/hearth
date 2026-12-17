export PATH := $(HOME)/.local/bin:$(PATH)

.PHONY: dev setup build test lint core-serve fix-sandbox apparmor install-desktop run dist

setup:
	cd core && uv sync
	cd desktop && npm ci

# Opens the Electron window; Electron starts Core as a sidecar and waits for /health.
dev:
	cd core && uv sync --quiet
	cd desktop && { [ node_modules/.package-lock.json -nt package-lock.json ] || npm install --no-audit --no-fund; } && npm run dev

core-serve:
	cd core && uv run hearth serve

build:
	cd desktop && npm run build

test:
	cd core && uv run pytest -q
	cd desktop && npx vitest run

lint:
	cd core && uv run ruff check hearth tests
	cd desktop && npx tsc --noEmit

# Ubuntu 24.04+ blocks unprivileged user namespaces (AppArmor), so Chromium needs its setuid sandbox helper.
# Re-run after every `npm install` that replaces electron.
fix-sandbox:
	sudo chown root:root desktop/node_modules/electron/dist/chrome-sandbox
	sudo chmod 4755 desktop/node_modules/electron/dist/chrome-sandbox

# Alternative to fix-sandbox that survives `npm install`: AppArmor profile allowing user namespaces
# for the dev Electron binary (path is absolute; edit packaging/apparmor/hearth-electron if the repo moves).
apparmor:
	sudo install -m 644 desktop/packaging/apparmor/hearth-electron /etc/apparmor.d/hearth-electron
	sudo apparmor_parser -r /etc/apparmor.d/hearth-electron

# Hearth in the application menu (no terminal); `make run` starts it the same way as the menu entry
install-desktop:
	./scripts/install-linux.sh

run:
	node desktop/scripts/launch.mjs

# Installer for this platform into desktop/release (docs/release.md); releases are built by CI on a v* tag
dist:
	cd core && uv sync --quiet && uv run pyinstaller packaging/hearth-core.spec --noconfirm --distpath build/pyi-dist --workpath build/pyi-work
	cd desktop && npm run build && node scripts/fetch-tools.mjs && npx electron-builder --publish never
