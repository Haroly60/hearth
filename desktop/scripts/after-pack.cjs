// electron-builder afterPack (Linux): `hearth` becomes a small launcher in front of the real binary (hearth.bin).
// Ubuntu 24.04+ forbids unprivileged user namespaces (AppArmor); Chromium's sandbox then needs a root-owned setuid
// chrome-sandbox, which an AppImage (mounted nosuid) never has — and Chromium aborts before any of our code runs.
// The launcher passes --no-sandbox only in that case, as other AppImages do; the window loads only Hearth's files.
const fs = require("node:fs");
const path = require("node:path");

exports.default = async function afterPack(ctx) {
  if (ctx.electronPlatformName !== "linux") return;
  const name = ctx.packager.executableName;
  const exe = path.join(ctx.appOutDir, name);
  fs.renameSync(exe, exe + ".bin");
  fs.writeFileSync(
    exe,
    `#!/bin/sh
here="$(dirname "$(readlink -f "$0")")"
flags=""
if [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null)" = "1" ]; then
  if [ -n "$APPIMAGE" ] || [ "$(stat -c %u:%a "$here/chrome-sandbox" 2>/dev/null)" != "0:4755" ]; then
    flags="--no-sandbox"
  fi
fi
exec "$here/${name}.bin" $flags "$@"
`,
    { mode: 0o755 },
  );
};
