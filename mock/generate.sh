#!/usr/bin/env bash
# 生成模拟 Emby 服务器使用的测试媒体（需要 ffmpeg）。仅用于开发测试。
set -euo pipefail
cd "$(dirname "$0")"
OUT=media
rm -rf "$OUT"; mkdir -p "$OUT"/{src,hls,subs,img}

cat > "$OUT/subs.ass" <<'ASS'
[Script Info]
ScriptType: v4.00+
PlayResX: 1280
PlayResY: 720

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Arial,52,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,3,1,2,20,20,40,1
Style: Top,Arial,40,&H0000FFFF,&H000000FF,&H00000000,&H80000000,1,0,0,0,100,100,0,0,1,3,1,8,20,20,40,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.50,0:00:20.00,Default,,0,0,0,,{\fad(300,300)}ASS 特效字幕 · 第一句
Dialogue: 0,0:00:00.50,0:00:25.00,Top,,0,0,0,,{\move(100,80,1100,80)}顶部移动字幕
Dialogue: 0,0:00:21.00,0:01:30.00,Default,,0,0,0,,{\c&H00FF00&}绿色字幕 · 第二句
ASS
cat > "$OUT/subs.srt" <<'SRT'
1
00:00:00,500 --> 00:00:30,000
SRT 中文字幕 · 第一句

2
00:00:31,000 --> 00:01:30,000
SRT 中文字幕 · 第二句
SRT

V="-f lavfi -i testsrc2=size=1280x720:rate=24"
A="-f lavfi -i sine=frequency=440:sample_rate=48000"
ff() { ffmpeg -hide_banner -loglevel error -y "$@"; }

ff $V $A -t 90 -map 0:v -map 1:a -c:v libx264 -preset ultrafast -pix_fmt yuv420p -c:a aac -movflags +faststart "$OUT/src/m3.mp4"
ff $V $A -t 90 -map 0:v -map 1:a -c:v libx264 -preset ultrafast -pix_fmt yuv420p -c:a aac "$OUT/src/m1.mp4"   # m1（MKV 片源）的 HLS 母版
ff $V $A -t 90 -map 0:v -map 1:a -c:v libx264 -preset ultrafast -pix_fmt yuv420p -c:a aac "$OUT/src/m2.mp4"
for e in 1 2 3; do
  ff -f lavfi -i "testsrc=size=1280x720:rate=24" -f lavfi -i "sine=frequency=$((300+e*100))" -t 45 -c:v libx264 -preset ultrafast -pix_fmt yuv420p -c:a aac "$OUT/src/e$e.mp4"
done

# HLS（模拟 Emby 的转封装 / 转码输出）
for id in m1 m2 m3 e1 e2 e3; do
  mkdir -p "$OUT/hls/$id"
  ff -i "$OUT/src/$id.mp4" -c copy -f hls -hls_time 4 -hls_playlist_type vod -hls_segment_filename "$OUT/hls/$id/seg%03d.ts" "$OUT/hls/$id/main.m3u8"
done

# 字幕
cp "$OUT/subs.ass" "$OUT/subs/m1-3.ass"
ff -i "$OUT/subs.srt" "$OUT/subs/m1-4.vtt"
ff -i "$OUT/subs.srt" "$OUT/subs/m2-3.vtt"

# 图片
poster() { ff -f lavfi -i "color=c=$2:size=600x900" -frames:v 1 "$OUT/img/$1-Primary.jpg"; }
poster m1 0x2b6cb0; poster m2 0x0f766e; poster m3 0x9333ea; poster s1 0xb45309; poster se1 0xb45309
for id in m1 m2 m3 s1; do ff -f lavfi -i "testsrc2=size=1920x1080" -frames:v 1 -q:v 4 "$OUT/img/$id-Backdrop.jpg"; done
for e in 1 2 3; do ff -ss 5 -i "$OUT/src/e$e.mp4" -frames:v 1 -vf scale=640:-1 "$OUT/img/e$e-Primary.jpg"; done
ff -f lavfi -i "color=c=0x475569:size=400x600" -frames:v 1 "$OUT/img/p1-Primary.jpg"

# BIF 进度条缩略图（每 10 秒一张）
mkdir -p "$OUT/bif-tmp"
ff -i "$OUT/src/m1.mp4" -vf "fps=1/10,scale=320:-1" -q:v 5 "$OUT/bif-tmp/%03d.jpg"
node -e '
const fs=require("fs"),path=require("path");const dir=process.argv[1];
const files=fs.readdirSync(dir).filter(f=>f.endsWith(".jpg")).sort();
const imgs=files.map(f=>fs.readFileSync(path.join(dir,f)));
const head=Buffer.alloc(64);[0x89,0x42,0x49,0x46,0x0d,0x0a,0x1a,0x0a].forEach((b,i)=>head[i]=b);
head.writeUInt32LE(0,8);head.writeUInt32LE(imgs.length,12);head.writeUInt32LE(10000,16);
const idx=Buffer.alloc((imgs.length+1)*8);let off=64+idx.length;
imgs.forEach((im,i)=>{idx.writeUInt32LE(i,i*8);idx.writeUInt32LE(off,i*8+4);off+=im.length});
idx.writeUInt32LE(0xffffffff,imgs.length*8);idx.writeUInt32LE(off,imgs.length*8+4);
fs.writeFileSync(process.argv[2],Buffer.concat([head,idx,...imgs]));
' "$OUT/bif-tmp" "$OUT/m1.bif"
rm -rf "$OUT/bif-tmp"
echo "done: $(du -sh $OUT | cut -f1)"

# 原始 MKV（用于测试浏览器本地转封装）
mkdir -p "$OUT/mkv"
ffmpeg -hide_banner -loglevel error -y -f lavfi -i testsrc2=size=1280x720:rate=24 -f lavfi -i sine=frequency=440:sample_rate=48000 -f lavfi -i sine=frequency=660:sample_rate=48000 -t 60 \
  -map 0:v -map 1:a -map 2:a -c:v libx265 -preset ultrafast -x265-params "bframes=4:keyint=48:log-level=error" -pix_fmt yuv420p10le \
  -c:a:0 eac3 -b:a:0 384k -ac:a:0 6 -c:a:1 aac -b:a:1 128k -ac:a:1 2 "$OUT/mkv/hevc_eac3.mkv"
ffmpeg -hide_banner -loglevel error -y -f lavfi -i testsrc2=size=1280x720:rate=30000/1001 -f lavfi -i sine=frequency=330:sample_rate=48000 -t 60 \
  -map 0:v -map 1:a -map 1:a -c:v libx264 -preset veryfast -bf 3 -g 60 -c:a:0 ac3 -b:a:0 448k -ac:a:0 6 -c:a:1 aac -ac:a:1 2 "$OUT/mkv/h264_ac3.mkv"
# PGS 图形字幕
node tools/gen-sup.mjs "$OUT/mkv/pgs.sup" 60 1280 720
ffmpeg -hide_banner -loglevel error -y -i "$OUT/mkv/h264_ac3.mkv" -i "$OUT/mkv/pgs.sup" -map 0 -map 1 -c copy "$OUT/mkv/h264_ac3_pgs.mkv"

# DTS / TrueHD 音轨（浏览器内转码测试）：5.1，每个声道频率不同；第二条音轨是 AC3 立体声
AE="aevalsrc=0.3*sin(2*PI*300*t)|0.3*sin(2*PI*400*t)|0.3*sin(2*PI*500*t)|0.3*sin(2*PI*60*t)|0.3*sin(2*PI*700*t)|0.3*sin(2*PI*800*t):s=48000:c=5.1"
ffmpeg -hide_banner -loglevel error -y -i "$OUT/mkv/h264_ac3.mkv" -f lavfi -i "$AE" -t 60 -map 0:v -map 1:a -map 0:a:1 -c:v copy \
  -c:a:0 dca -strict -2 -b:a:0 1509k -c:a:1 ac3 -metadata:s:a:0 title="DTS 5.1" "$OUT/mkv/h264_dts.mkv"
ffmpeg -hide_banner -loglevel error -y -i "$OUT/mkv/h264_ac3.mkv" -f lavfi -i "$AE" -t 60 -map 0:v -map 1:a -c:v copy \
  -c:a:0 truehd -strict -2 -metadata:s:a:0 title="TrueHD 5.1" "$OUT/mkv/h264_truehd.mkv"

# 多字幕 MKV：PGS + SRT + ASS 都内嵌（测试网页端字幕切换）
ffmpeg -hide_banner -loglevel error -y -i "$OUT/mkv/h264_ac3_pgs.mkv" -i "$OUT/subs.srt" -i "$OUT/subs.ass" -map 0 -map 1 -map 2 -c copy \
  -metadata:s:s:1 language=chi -metadata:s:s:1 title="中文 SRT" -metadata:s:s:2 language=chi -metadata:s:s:2 title="中文 ASS" "$OUT/mkv/h264_multisub.mkv"

# 超高码率（测试缓冲）
ffmpeg -hide_banner -loglevel error -y -f lavfi -i "testsrc2=size=1920x1080:rate=24,noise=alls=40:allf=t" -f lavfi -i "sine=frequency=440:sample_rate=48000" -t 90 -map 0:v -map 1:a \
  -c:v libx264 -preset ultrafast -b:v 50M -maxrate 50M -bufsize 50M -g 48 -pix_fmt yuv420p -c:a ac3 -b:a 640k "$OUT/mkv/h264_highrate.mkv"
