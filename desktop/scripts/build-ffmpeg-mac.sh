#!/bin/bash
# ffmpeg and ffprobe for macOS from the official source: LGPL, only what the system itself has (nothing from Homebrew, or
# they would not start on another Mac). Usage: build-ffmpeg-mac.sh <folder for the two programs>
set -euo pipefail
out="$1"
V=8.1
SHA=b072aed6871998cce9b36e7774033105ca29e33632be5b6347f3206898e0756a
export MACOSX_DEPLOYMENT_TARGET=12.0
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
curl -fsSL --retry 3 -o "$tmp/f.tar.xz" "https://ffmpeg.org/releases/ffmpeg-$V.tar.xz"
echo "$SHA  $tmp/f.tar.xz" | shasum -a 256 -c -
tar -xf "$tmp/f.tar.xz" -C "$tmp"
cd "$tmp/ffmpeg-$V"
./configure --disable-autodetect --enable-zlib --enable-securetransport --disable-ffplay --disable-doc --disable-debug --disable-x86asm > "$tmp/log" || { tail -30 "$tmp/log" ffbuild/config.log; exit 1; }
make -j"$(sysctl -n hw.ncpu)" ffmpeg ffprobe > "$tmp/log" 2>&1 || { tail -40 "$tmp/log"; exit 1; }
cp ffmpeg ffprobe "$out/"
"$out/ffmpeg" -version | head -1
