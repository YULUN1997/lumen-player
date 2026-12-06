// 把串流地址挂载到 <video>：Safari / iOS 走原生 HLS，其余浏览器走 hls.js；直接播放的文件直接设置 src。

import type HlsType from 'hls.js';
import type { ErrorData } from 'hls.js';
import type { EmbyClient } from '../api/emby';
import type { MediaSource, PlaybackInfoResponse } from '../api/types';
import { detectCapabilities } from './deviceProfile';

export type PlayMethod = 'DirectPlay' | 'DirectStream' | 'Transcode';

export interface StreamPlan {
  url: string;
  isHls: boolean;
  method: PlayMethod;
  mediaSource: MediaSource;
  playSessionId: string;
  /** 视频直通但音频被转码（例如 DTS/TrueHD → AAC） */
  audioTranscoded?: boolean;
  /** 在浏览器里把 MKV 转封装为 MP4（MSE） */
  remux?: boolean;
  /** 本地转封装读取原始文件的候选地址（第一个不支持 Range 时换下一个） */
  remuxUrls?: string[];
  /** 本地转封装时同时读出的 PGS 字幕轨（Emby 流序号） */
  subtitleOrder?: number;
  /** 本地转封装时要播放的音轨（Emby 流序号） */
  audioOrder?: number;
}

export function isMatroska(container?: string) {
  const c = (container || '').split(',').map((x) => x.trim().toLowerCase());
  return c.includes('mkv') || c.includes('matroska');
}

/** 本地转封装：直接请求原始 MKV 文件（按字节范围），由浏览器转封装 */
export function remuxPlan(client: EmbyClient, itemId: string, info: PlaybackInfoResponse, preferredSourceId?: string): StreamPlan | null {
  const ms = info.MediaSources.find((m) => m.Id === preferredSourceId) || info.MediaSources[0];
  if (!ms || !isMatroska(ms.Container) || ms.Protocol === 'Http' || ms.IsRemote) return null;
  // 依次尝试，直到找到支持 Range（分段读取）的地址：
  // 1. 无扩展名的静态文件（实测部分 Emby 只有这个地址支持 Range）  2. 不带会话参数的 stream.mkv
  // 3. 带会话参数的 stream.mkv  4. 原始文件  5. 下载接口（需要下载权限）
  const key = client.accessToken;
  const urls = [
    client.url(`/Videos/${itemId}/stream`, { Static: true, MediaSourceId: ms.Id, api_key: key }),
    client.url(`/Videos/${itemId}/stream.mkv`, { Static: true, MediaSourceId: ms.Id, api_key: key }),
    client.url(`/Videos/${itemId}/stream.mkv`, { Static: true, MediaSourceId: ms.Id, PlaySessionId: info.PlaySessionId, DeviceId: client.deviceId, api_key: key }),
    client.url(`/Items/${itemId}/File`, { api_key: key }),
    client.url(`/Items/${itemId}/Download`, { MediaSourceId: ms.Id, api_key: key }),
  ];
  return { url: urls[0], isHls: false, method: 'DirectPlay', mediaSource: ms, playSessionId: info.PlaySessionId, remux: true, remuxUrls: urls };
}

/**
 * 根据 Emby 转码地址中的 TranscodeReasons 判断视频是否被重新编码。
 * 只有容器/音频/字幕外挂相关原因时，视频流是原样复制的（转封装，无画质损失）。
 */
export function analyzeTranscodeUrl(url: string): { videoCopied: boolean; audioTranscoded: boolean; reasons: string[] } {
  let params: URLSearchParams;
  try {
    params = new URL(url).searchParams;
  } catch {
    return { videoCopied: false, audioTranscoded: false, reasons: [] };
  }
  const get = (k: string) => {
    for (const [key, v] of params) if (key.toLowerCase() === k.toLowerCase()) return v;
    return null;
  };
  const reasons = (get('TranscodeReasons') || '').split(',').filter(Boolean);
  const videoCodec = (get('VideoCodec') || '').toLowerCase();
  const allowCopy = (get('AllowVideoStreamCopy') || '').toLowerCase();
  const videoReason = reasons.some((r) => /^(Video|Subtitle|ContainerBitrate|RefFrames|Anamorphic|Interlaced|DirectPlayError|UnknownVideo)/i.test(r));
  const audioTranscoded = reasons.some((r) => /^(Audio|UnknownAudio)/i.test(r));
  const videoCopied = videoCodec === 'copy' || (allowCopy !== 'false' && !videoReason);
  return { videoCopied, audioTranscoded, reasons };
}

const BROWSER_CONTAINERS = new Set(['mp4', 'm4v', 'mov', 'webm']);

export function planStream(client: EmbyClient, itemId: string, info: PlaybackInfoResponse, preferredSourceId?: string): StreamPlan {
  const ms = info.MediaSources.find((m) => m.Id === preferredSourceId) || info.MediaSources[0];
  if (!ms) throw new Error('NoMediaSource');
  const container = (ms.Container || '').split(',')[0].toLowerCase();

  if (ms.SupportsDirectPlay && BROWSER_CONTAINERS.has(container) && ms.Protocol !== 'Http') {
    const url = client.url(`/Videos/${itemId}/stream.${container}`, {
      Static: true,
      MediaSourceId: ms.Id,
      PlaySessionId: info.PlaySessionId,
      DeviceId: client.deviceId,
      api_key: client.accessToken,
      LiveStreamId: ms.LiveStreamId,
    });
    return { url, isHls: false, method: 'DirectPlay', mediaSource: ms, playSessionId: info.PlaySessionId };
  }

  if (ms.TranscodingUrl) {
    const url = client.absolute(ms.TranscodingUrl);
    const isHls = /\.m3u8/i.test(url) || ms.TranscodingSubProtocol === 'hls';
    const { videoCopied, audioTranscoded } = analyzeTranscodeUrl(url);
    const method: PlayMethod = videoCopied ? 'DirectStream' : 'Transcode';
    return { url, isHls, method, mediaSource: ms, playSessionId: info.PlaySessionId, audioTranscoded };
  }

  if (ms.SupportsDirectStream && ms.DirectStreamUrl) {
    return {
      url: client.absolute(ms.DirectStreamUrl),
      isHls: false,
      method: 'DirectStream',
      mediaSource: ms,
      playSessionId: info.PlaySessionId,
    };
  }

  throw new Error(info.ErrorCode || 'NoCompatibleStream');
}

type HlsCtor = typeof HlsType;
let hlsModule: Promise<HlsCtor> | null = null;
/** 按需加载 hls.js（精简版）：Safari / iOS 使用原生 HLS，永远不会下载它 */
function loadHls(): Promise<HlsCtor> {
  if (!hlsModule) hlsModule = import('hls.js/light').then((m) => m.default as unknown as HlsCtor);
  return hlsModule;
}

type RemuxModule = typeof import('./mkv/remux');
let remuxModule: Promise<RemuxModule> | null = null;
function loadRemux(): Promise<RemuxModule> {
  if (!remuxModule) remuxModule = import('./mkv/remux');
  return remuxModule;
}

export interface RemuxAudioResult {
  /** 实际播放的音轨顺序号（= Emby 流序号）；undefined 表示没有可播放的音轨 */
  playing?: number;
  playingCodec?: string;
  /** 请求的音轨本机不支持时，它的编码 */
  skippedCodec?: string;
  /** 转码器启动失败的原因 */
  transcodeError?: string;
}

export class StreamAttachment {
  private hls: HlsType | null = null;
  private remuxer: import('./mkv/remux').MkvRemuxer | null = null;
  remuxAudio: RemuxAudioResult | null = null;
  /** 服务器不支持分段读取、只能从头播放时，原本要续播的位置（秒） */
  remuxRestartedFrom = 0;
  /** 内嵌字幕（本地转封装时从 MKV 里读出所有字幕轨，在网页里显示） */
  embeddedSubs: import('./mkv/subs').EmbeddedSubtitles | null = null;
  /** 补读当前时刻正在显示的字幕（刚选中字幕时） */
  loadSubtitleAt(t: number) {
    void this.remuxer?.loadSubtitleAt(t);
  }
  /** 正在挂载（尝试多种方式时 <video> 可能短暂报错，播放器应忽略） */
  attaching = false;
  private remuxStage = '';
  /** 本地转封装的诊断信息 */
  remuxDebug(): string {
    return this.remuxer ? this.remuxer.debug() : this.remuxStage;
  }
  private Hls: HlsCtor | null = null;
  private destroyed = false;
  private networkRetries = 0;
  private mediaRecoveries = 0;

  constructor(
    private video: HTMLVideoElement,
    private onFatal: (reason: string) => void,
  ) {}

  async attach(plan: StreamPlan, startTime: number): Promise<void> {
    this.attaching = true;
    try {
      await this.attachInner(plan, startTime);
    } finally {
      this.attaching = false;
    }
  }

  private async attachInner(plan: StreamPlan, startTime: number): Promise<void> {
    const caps = detectCapabilities();
    const v = this.video;
    const seekOnReady = () => {
      if (startTime > 0 && Math.abs(v.currentTime - startTime) > 1) {
        try {
          v.currentTime = startTime;
        } catch {
          /* ignore */
        }
      }
    };

    if (plan.remux) {
      this.remuxStage = 'loading';
      const m = await loadRemux();
      if (this.destroyed) return;
      const audioOrder = plan.audioOrder;
      this.remuxStage = 'probe（读取文件头）';
      let probe: Awaited<ReturnType<RemuxModule['probeMkv']>>;
      try {
        probe = await m.probeMkv(plan.remuxUrls || [plan.url], audioOrder);
      } catch (e) {
        throw new Error(`${(e as Error).message} [${m.mseSummary()}]`);
      }
      this.remuxStage = `probe ok: ${probe.videoCodec}`;
      if (this.destroyed) return;
      const subs = new m.EmbeddedSubtitles(probe.info.tracks, () => v.currentTime);
      this.embeddedSubs = subs;
      const r = new m.MkvRemuxer(v, {
        size: plan.mediaSource.Size || probe.size,
        audioOrder,
        bitrate: plan.mediaSource.Bitrate,
        subtitles: subs,
        onFatal: (e) => this.onFatal(`Remux:${e.message}`),
        log: (...a) => console.warn('[remux]', ...a),
      });
      this.remuxer = r;
      try {
        await r.open(probe, startTime);
      } catch (e) {
        throw new Error(`${(e as Error).message} [${r.debug()} · ${m.mseSummary(probe.videoCodec)}]`);
      }
      const codecName = (id?: string) => (id || '').replace(/^A_/, '').replace('EAC3', 'EAC3').split('/')[0];
      this.remuxRestartedFrom = r.restartedFromZero;
      this.remuxAudio = {
        playing: r.audioTrack?.order,
        playingCodec: codecName(r.audioTrack?.codecId),
        skippedCodec: r.audioSkipped ? codecName(r.audioSkipped.codecId) : undefined,
        transcodeError: r.transcodeError || undefined,
      };
      return;
    }

    if (plan.isHls && !caps.useNativeHls) {
      const Hls = await loadHls();
      if (this.destroyed) return;
      if (!Hls.isSupported()) {
        this.onFatal('HlsNotSupported');
        return;
      }
      this.Hls = Hls;
      const hls = new Hls({
        enableWorker: true,
        startPosition: startTime > 0 ? startTime : -1,
        maxBufferLength: 60,
        maxMaxBufferLength: 180,
        backBufferLength: 30,
        // Emby 转码需要时间启动，首个分片放宽超时
        fragLoadPolicy: {
          default: {
            maxTimeToFirstByteMs: 30_000,
            maxLoadTimeMs: 120_000,
            timeoutRetry: { maxNumRetry: 4, retryDelayMs: 1000, maxRetryDelayMs: 8000 },
            errorRetry: { maxNumRetry: 6, retryDelayMs: 1000, maxRetryDelayMs: 8000 },
          },
        },
        manifestLoadPolicy: {
          default: {
            maxTimeToFirstByteMs: 30_000,
            maxLoadTimeMs: 60_000,
            timeoutRetry: { maxNumRetry: 3, retryDelayMs: 1000, maxRetryDelayMs: 4000 },
            errorRetry: { maxNumRetry: 3, retryDelayMs: 1000, maxRetryDelayMs: 4000 },
          },
        },
      });
      this.hls = hls;
      hls.on(Hls.Events.ERROR, (_e, data: ErrorData) => this.handleHlsError(data));
      hls.loadSource(plan.url);
      hls.attachMedia(v);
      return;
    }

    v.addEventListener('loadedmetadata', seekOnReady, { once: true });
    v.src = plan.url;
    v.load();
  }

  private handleHlsError(data: ErrorData) {
    const Hls = this.Hls;
    if (!data.fatal || !this.hls || !Hls || this.destroyed) return;
    if (data.type === Hls.ErrorTypes.NETWORK_ERROR && this.networkRetries < 3) {
      this.networkRetries++;
      setTimeout(() => this.hls?.startLoad(), 1000 * this.networkRetries);
      return;
    }
    if (data.type === Hls.ErrorTypes.MEDIA_ERROR && this.mediaRecoveries < 2) {
      this.mediaRecoveries++;
      if (this.mediaRecoveries === 2) this.hls.swapAudioCodec();
      this.hls.recoverMediaError();
      return;
    }
    this.onFatal(`${data.type}:${data.details}`);
  }

  destroy() {
    this.destroyed = true;
    if (this.remuxer) {
      this.remuxer.destroy();
      this.remuxer = null;
    }
    if (this.hls) {
      this.hls.destroy();
      this.hls = null;
    }
    const v = this.video;
    v.removeAttribute('src');
    try {
      v.load();
    } catch {
      /* ignore */
    }
  }
}
