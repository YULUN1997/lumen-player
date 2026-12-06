#!/bin/bash
# 配置 FFmpeg 子集（WebAssembly）。需要 clang 18、lld、wasi-libc、libclang-rt-wasm32。之后运行 make -j libavcodec/libavcodec.a libavutil/libavutil.a，再运行 wasm/build.sh
set -e
cd "${FFMPEG_DIR:-/home/user/build/ffmpeg}"   # FFmpeg n7.1 源码目录
AR=$(ls /usr/bin/llvm-ar* | head -1); RANLIB=$(ls /usr/bin/llvm-ranlib* | head -1); NM=$(ls /usr/bin/llvm-nm* | head -1)
./configure --target-os=none --arch=wasm32 --enable-cross-compile --cc=clang --ar=$AR --ranlib=$RANLIB --nm=$NM \
  --extra-cflags="--target=wasm32-wasi --sysroot=/usr -Oz" --extra-ldflags="--target=wasm32-wasi --sysroot=/usr" \
  --disable-everything --disable-autodetect --disable-programs --disable-doc --disable-avdevice --disable-avformat --disable-swscale \
  --disable-avfilter --disable-swresample --disable-network --disable-pthreads --disable-w32threads --disable-os2threads --disable-asm \
  --disable-runtime-cpudetect --enable-small --disable-debug \
  --enable-decoder=dca,truehd,mlp --enable-encoder=aac --enable-parser=dca,mlp
