#!/bin/bash
# 编译浏览器内音频转码模块（需要 clang、wasm-ld、wasi-libc，以及按 README 配置编译好的 FFmpeg 静态库）
set -e
FF=${FFMPEG_DIR:-/home/user/build/ffmpeg}
OUT=${1:-$(dirname "$0")/../src/player/audio/audiotc.wasm}
EXPORTS=$(grep -oE '^EXPORT .*\b(tc_[a-z_]+)\(' "$(dirname "$0")/audiotc.c" | grep -oE 'tc_[a-z_]+' | sort -u | sed 's/^/-Wl,--export=/' | tr '\n' ' ')
clang --target=wasm32-wasi --sysroot=/usr -Oz -mexec-model=reactor -I"$FF" \
  "$(dirname "$0")/audiotc.c" "$FF/libavcodec/libavcodec.a" "$FF/libavutil/libavutil.a" -lm -lwasi-emulated-process-clocks -D_WASI_EMULATED_PROCESS_CLOCKS \
  -Wl,--gc-sections -Wl,--strip-all $EXPORTS -Wl,--export=_initialize -o "$OUT"
ls -la "$OUT"
