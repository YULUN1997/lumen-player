// 浏览器内音频转码：DTS / TrueHD / MLP → AAC-LC（交给 MSE 播放）
// 只链接 FFmpeg（LGPL 2.1+）的 dca、truehd、mlp 解码器和 aac 编码器。

#include <libavcodec/avcodec.h>
#include <libavutil/channel_layout.h>
#include <libavutil/opt.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define EXPORT __attribute__((visibility("default")))
#define MAXCH 8
#define FRAME 1024

typedef struct {
  const AVCodec *dcodec;
  AVCodecContext *dec;
  AVCodecParserContext *parser;
  AVCodecContext *enc;
  AVPacket *pkt;
  AVPacket *opkt;
  AVFrame *frame;
  AVFrame *eframe;
  int out_ch;        // 输出声道数：1 / 2 / 6
  int sample_rate;
  float *fifo[MAXCH];
  int fifo_len;
  int fifo_cap;
  uint8_t *out;      // 输出：重复的 [u32 长度][AAC 原始帧]
  int out_len;
  int out_cap;
  int frames_out;    // 本次 feed 输出的 AAC 帧数
  int bitrate;
  char err[128];
} Ctx;

static void out_append(Ctx *c, const uint8_t *data, int size) {
  int need = c->out_len + 4 + size;
  if (need > c->out_cap) {
    int cap = c->out_cap ? c->out_cap : 65536;
    while (cap < need) cap *= 2;
    c->out = realloc(c->out, cap);
    c->out_cap = cap;
  }
  uint8_t *p = c->out + c->out_len;
  p[0] = size & 255;
  p[1] = (size >> 8) & 255;
  p[2] = (size >> 16) & 255;
  p[3] = (size >> 24) & 255;
  memcpy(p + 4, data, size);
  c->out_len = need;
  c->frames_out++;
}

static int open_encoder(Ctx *c) {
  const AVCodec *codec = avcodec_find_encoder(AV_CODEC_ID_AAC);
  if (!codec) return -1;
  c->enc = avcodec_alloc_context3(codec);
  c->enc->sample_fmt = AV_SAMPLE_FMT_FLTP;
  c->enc->sample_rate = c->sample_rate;
  if (c->out_ch == 6) av_channel_layout_from_mask(&c->enc->ch_layout, AV_CH_LAYOUT_5POINT1_BACK);
  else if (c->out_ch == 1) av_channel_layout_from_mask(&c->enc->ch_layout, AV_CH_LAYOUT_MONO);
  else av_channel_layout_from_mask(&c->enc->ch_layout, AV_CH_LAYOUT_STEREO);
  c->enc->bit_rate = c->bitrate ? c->bitrate : (c->out_ch == 6 ? 448000 : c->out_ch == 2 ? 192000 : 96000);
  c->enc->profile = AV_PROFILE_AAC_LOW;
  c->enc->flags |= AV_CODEC_FLAG_GLOBAL_HEADER;
  // fast 编码器足够快，适合实时
  av_opt_set(c->enc->priv_data, "aac_coder", "fast", 0);
  int r = avcodec_open2(c->enc, codec, NULL);
  if (r < 0) {
    snprintf(c->err, sizeof(c->err), "aac open %d", r);
    return r;
  }
  c->eframe = av_frame_alloc();
  c->eframe->nb_samples = FRAME;
  c->eframe->format = AV_SAMPLE_FMT_FLTP;
  av_channel_layout_copy(&c->eframe->ch_layout, &c->enc->ch_layout);
  c->eframe->sample_rate = c->sample_rate;
  av_frame_get_buffer(c->eframe, 0);
  return 0;
}

static void drain_encoder(Ctx *c) {
  while (avcodec_receive_packet(c->enc, c->opkt) == 0) {
    out_append(c, c->opkt->data, c->opkt->size);
    av_packet_unref(c->opkt);
  }
}

static void encode_fifo(Ctx *c) {
  while (c->fifo_len >= FRAME) {
    av_frame_make_writable(c->eframe);
    for (int ch = 0; ch < c->out_ch; ch++) memcpy(c->eframe->data[ch], c->fifo[ch], FRAME * sizeof(float));
    for (int ch = 0; ch < c->out_ch; ch++) memmove(c->fifo[ch], c->fifo[ch] + FRAME, (c->fifo_len - FRAME) * sizeof(float));
    c->fifo_len -= FRAME;
    if (avcodec_send_frame(c->enc, c->eframe) == 0) drain_encoder(c);
  }
}

/** 读取第 ch 声道第 i 个样本（转换为 float） */
static float sample_at(const AVFrame *f, int ch, int i) {
  int nch = f->ch_layout.nb_channels;
  switch (f->format) {
    case AV_SAMPLE_FMT_FLTP: return ((const float *)f->extended_data[ch])[i];
    case AV_SAMPLE_FMT_FLT: return ((const float *)f->extended_data[0])[i * nch + ch];
    case AV_SAMPLE_FMT_S32P: return ((const int32_t *)f->extended_data[ch])[i] / 2147483648.0f;
    case AV_SAMPLE_FMT_S32: return ((const int32_t *)f->extended_data[0])[i * nch + ch] / 2147483648.0f;
    case AV_SAMPLE_FMT_S16P: return ((const int16_t *)f->extended_data[ch])[i] / 32768.0f;
    case AV_SAMPLE_FMT_S16: return ((const int16_t *)f->extended_data[0])[i * nch + ch] / 32768.0f;
    case AV_SAMPLE_FMT_DBLP: return (float)((const double *)f->extended_data[ch])[i];
    default: return 0;
  }
}

static int idx(const AVFrame *f, enum AVChannel ch) {
  return av_channel_layout_index_from_channel(&f->ch_layout, ch);
}

/** 解码出的一帧 → 混成输出声道布局，写入 FIFO */
static int push_frame(Ctx *c, const AVFrame *f) {
  int nch = f->ch_layout.nb_channels;
  if (!c->enc) {
    c->sample_rate = f->sample_rate;
    c->out_ch = nch >= 6 ? 6 : nch >= 2 ? 2 : 1;
    if (open_encoder(c) < 0) return -1;
  }
  int n = f->nb_samples;
  if (c->fifo_len + n > c->fifo_cap) {
    int cap = (c->fifo_len + n) * 2;
    for (int ch = 0; ch < MAXCH; ch++) c->fifo[ch] = realloc(c->fifo[ch], cap * sizeof(float));
    c->fifo_cap = cap;
  }
  int FL = idx(f, AV_CHAN_FRONT_LEFT), FR = idx(f, AV_CHAN_FRONT_RIGHT), FC = idx(f, AV_CHAN_FRONT_CENTER);
  int LFE = idx(f, AV_CHAN_LOW_FREQUENCY);
  int BL = idx(f, AV_CHAN_BACK_LEFT), BR = idx(f, AV_CHAN_BACK_RIGHT);
  int SL = idx(f, AV_CHAN_SIDE_LEFT), SR = idx(f, AV_CHAN_SIDE_RIGHT);
  int unknown = f->ch_layout.order != AV_CHANNEL_ORDER_NATIVE;
  if (unknown) {
    // 未知布局：按常见顺序 L R C LFE Ls Rs (Lb Rb)
    FL = 0; FR = nch > 1 ? 1 : 0; FC = nch > 2 ? 2 : -1; LFE = nch > 3 ? 3 : -1;
    SL = nch > 4 ? 4 : -1; SR = nch > 5 ? 5 : -1; BL = nch > 6 ? 6 : -1; BR = nch > 7 ? 7 : -1;
  }
  if (FL < 0) FL = 0;
  if (FR < 0) FR = nch > 1 ? 1 : FL;
  const float k = 0.70710678f;
  for (int i = 0; i < n; i++) {
    float l = sample_at(f, FL, i), r = sample_at(f, FR, i);
    float cc = FC >= 0 ? sample_at(f, FC, i) : 0;
    float lfe = LFE >= 0 ? sample_at(f, LFE, i) : 0;
    // 环绕：优先 Side，再加上 Back（7.1 折叠到 5.1）
    float ls = 0, rs = 0;
    int hasS = SL >= 0 && SR >= 0, hasB = BL >= 0 && BR >= 0;
    if (hasS && hasB) {
      ls = (sample_at(f, SL, i) + sample_at(f, BL, i)) * k;
      rs = (sample_at(f, SR, i) + sample_at(f, BR, i)) * k;
    } else if (hasS) {
      ls = sample_at(f, SL, i);
      rs = sample_at(f, SR, i);
    } else if (hasB) {
      ls = sample_at(f, BL, i);
      rs = sample_at(f, BR, i);
    }
    int o = c->fifo_len + i;
    if (c->out_ch == 6) {
      // AAC 5.1(back) 输入顺序：FL FR FC LFE BL BR
      c->fifo[0][o] = l;
      c->fifo[1][o] = r;
      c->fifo[2][o] = cc;
      c->fifo[3][o] = lfe;
      c->fifo[4][o] = ls;
      c->fifo[5][o] = rs;
    } else if (c->out_ch == 2) {
      c->fifo[0][o] = nch > 2 ? (l + cc * k + ls * k) * 0.6f : l;
      c->fifo[1][o] = nch > 2 ? (r + cc * k + rs * k) * 0.6f : r;
    } else {
      c->fifo[0][o] = l;
    }
  }
  c->fifo_len += n;
  encode_fifo(c);
  return 0;
}

static int decode_packet(Ctx *c, const uint8_t *data, int size) {
  c->pkt->data = (uint8_t *)data;
  c->pkt->size = size;
  int r = avcodec_send_packet(c->dec, c->pkt);
  if (r < 0 && r != AVERROR(EAGAIN)) {
    snprintf(c->err, sizeof(c->err), "decode %d", r);
    return 0; // 跳过坏包
  }
  while (avcodec_receive_frame(c->dec, c->frame) == 0) {
    if (push_frame(c, c->frame) < 0) return -1;
    av_frame_unref(c->frame);
  }
  return 0;
}

EXPORT Ctx *tc_open(int codec_kind, int bitrate) {
  enum AVCodecID id = codec_kind == 1 ? AV_CODEC_ID_TRUEHD : codec_kind == 2 ? AV_CODEC_ID_MLP : AV_CODEC_ID_DTS;
  Ctx *c = calloc(1, sizeof(Ctx));
  c->bitrate = bitrate;
  c->dcodec = avcodec_find_decoder(id);
  if (!c->dcodec) return NULL;
  c->dec = avcodec_alloc_context3(c->dcodec);
  if (id == AV_CODEC_ID_DTS) av_opt_set_int(c->dec->priv_data, "core_only", 1, 0); // 只解核心（5.1），省 CPU
  // TrueHD 不指定 downmix：有的文件没有 5.1 子流，会被降成立体声；完整解码后自己折叠到 5.1
  if (avcodec_open2(c->dec, c->dcodec, NULL) < 0) return NULL;
  // MKV 的每个块已经是完整的音频帧（TrueHD 可能是多个访问单元，解码器会逐个消费），不需要解析器；
  // 不用解析器也保证了“输入一块、立即输出这一块的样本”，时间线才准确
  c->parser = NULL;
  c->pkt = av_packet_alloc();
  c->opkt = av_packet_alloc();
  c->frame = av_frame_alloc();
  return c;
}

/** 输入一个 MKV 音频块；返回本次输出的 AAC 帧数（<0 表示出错） */
EXPORT int tc_feed(Ctx *c, const uint8_t *data, int size) {
  c->out_len = 0;
  c->frames_out = 0;
  if (!c->parser) {
    if (decode_packet(c, data, size) < 0) return -1;
    return c->frames_out;
  }
  while (size > 0) {
    uint8_t *pd = NULL;
    int ps = 0;
    int used = av_parser_parse2(c->parser, c->dec, &pd, &ps, data, size, AV_NOPTS_VALUE, AV_NOPTS_VALUE, 0);
    if (used < 0) break;
    data += used;
    size -= used;
    if (ps > 0 && decode_packet(c, pd, ps) < 0) return -1;
    if (used == 0 && ps == 0) break;
  }
  return c->frames_out;
}

/** 跳转后：清空解码器、解析器、编码器和缓存（编码器重新创建，时间线重新开始） */
EXPORT void tc_reset(Ctx *c) {
  avcodec_flush_buffers(c->dec);
  if (c->enc) {
    avcodec_free_context(&c->enc);
    av_frame_free(&c->eframe);
  }
  c->fifo_len = 0;
  c->out_len = 0;
}

EXPORT uint8_t *tc_out(Ctx *c) { return c->out; }
EXPORT int tc_out_len(Ctx *c) { return c->out_len; }
EXPORT int tc_sample_rate(Ctx *c) { return c->sample_rate; }
EXPORT int tc_channels(Ctx *c) { return c->out_ch; }
EXPORT int tc_ready(Ctx *c) { return c->enc != NULL; }
EXPORT int tc_padding(Ctx *c) { return c->enc ? c->enc->initial_padding : 0; }
EXPORT uint8_t *tc_extradata(Ctx *c) { return c->enc ? c->enc->extradata : NULL; }
EXPORT int tc_extradata_size(Ctx *c) { return c->enc ? c->enc->extradata_size : 0; }
EXPORT const char *tc_error(Ctx *c) { return c->err; }

EXPORT void tc_close(Ctx *c) {
  if (!c) return;
  avcodec_free_context(&c->dec);
  if (c->enc) avcodec_free_context(&c->enc);
  if (c->parser) av_parser_close(c->parser);
  av_packet_free(&c->pkt);
  av_packet_free(&c->opkt);
  av_frame_free(&c->frame);
  av_frame_free(&c->eframe);
  for (int i = 0; i < MAXCH; i++) free(c->fifo[i]);
  free(c->out);
  free(c);
}

EXPORT void *tc_malloc(int n) { return malloc(n); }
EXPORT void tc_free(void *p) { free(p); }
