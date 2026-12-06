// 在浏览器里把 MKV 转成分片 MP4 交给 MSE 播放：服务器只负责按字节范围发送原始文件，
// 不需要转码，也不需要服务器转封装。视频/音频数据原样保留（无损）。

import { ClusterReader, parseCues, parseHeader, parseLoneBlock, parseTrackCues, readElementHeader, type CuePoint, type MkvFrame, type MkvInfo, type MkvTrack, type TrackCue } from './matroska';
import type { EmbeddedSubtitles } from './subs';
export { EmbeddedSubtitles } from './subs';
import { activeMbps, decayNetStats, netStats, openSource, type ByteSource, type ByteStream, type StreamOptions } from './source';
import { isIOS, isIPhone } from '../../lib/platform';
import { UnsupportedCodecError, initSegment, makeTrack, mediaSegment, type Mp4Sample, type Mp4Track } from './mp4';
import type { AudioSink } from '../audio/tcpacker';
import { transcodeKind } from '../audio/kinds';
import { transcoderAvailable } from '../audio/kinds';
import type { WorkerTranscodeSink } from '../audio/sink';

type MSClass = typeof MediaSource;
export function getMediaSourceClass(): MSClass | null {
  const w = window as unknown as { ManagedMediaSource?: MSClass; MediaSource?: MSClass };
  return w.ManagedMediaSource || w.MediaSource || null;
}

const CHUNK = 1024 * 1024;

function concatBytes(parts: Uint8Array[], n: number) {
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
/** 预读的数据量上限（字节）：Safari 的 SourceBuffer 大约只有几百 MB */
/** 预读的字节预算：Mac 内存充足；iPhone / iPad 上浏览器会更早清理 */
function aheadBudget() {
  if (isIPhone) return 150 * 1024 * 1024;
  if (isIOS) return 250 * 1024 * 1024;
  return 500 * 1024 * 1024;
}
const BEHIND = 20; // 秒：保留已播放部分

export class RemuxError extends Error {
  constructor(public code: string, message?: string) {
    super(message || code);
  }
}

export interface RemuxOptions {
  /** 文件大小（MediaSource.Size），未知时从响应头读取 */
  size?: number;
  /** Emby 的音频流序号（= MKV 轨道顺序） */
  audioOrder?: number;
  /** 内嵌字幕收集器：所有字幕轨都随音视频一起读出 */
  subtitles?: EmbeddedSubtitles;
  /** 码率（bit/s），用于决定预读秒数 */
  bitrate?: number;
  onFatal: (err: Error) => void;
  log?: (...a: unknown[]) => void;
}

/** 预检：解析文件头，判断本机能否通过本地转封装播放 */
export interface RemuxProbe {
  info: MkvInfo;
  video: MkvTrack;
  audio?: MkvTrack;
  videoCodec: string;
  /** 所有音轨及其是否可在本机播放 */
  audioTracks: { track: MkvTrack; playable: boolean }[];
  source: ByteSource;
  /** 读取方式说明（诊断用） */
  sourceNote: string;
}

function audioCodecString(t: MkvTrack): string | null {
  const c = t.codecId;
  // DTS / TrueHD：在浏览器里转码为 AAC
  if (transcodeKind(c) >= 0) return transcoderAvailable() ? 'mp4a.40.2' : null;
  if (c === 'A_EAC3') return 'ec-3';
  if (c === 'A_AC3') return 'ac-3';
  if (c === 'A_AAC' || c.startsWith('A_AAC/')) {
    const aot = t.codecPrivate && t.codecPrivate.length >= 2 ? t.codecPrivate[0] >> 3 : /HE|SBR/.test(c) ? 5 : 2;
    return `mp4a.40.${aot || 2}`;
  }
  return null;
}

export function audioPlayable(t: MkvTrack): boolean {
  const MS = getMediaSourceClass();
  const codec = audioCodecString(t);
  return !!MS && !!codec && !t.unsupportedEncoding && MS.isTypeSupported(`audio/mp4; codecs="${codec}"`);
}

/** 本机 MSE 能力摘要（诊断用） */
export function mseSummary(videoCodec?: string): string {
  const w = window as unknown as { ManagedMediaSource?: MSClass; MediaSource?: MSClass };
  const MS = getMediaSourceClass();
  const yn = (t: string) => (MS ? (MS.isTypeSupported(t) ? '✓' : '✗') : '?');
  return [
    `MMS=${w.ManagedMediaSource ? '✓' : '✗'} MSE=${w.MediaSource ? '✓' : '✗'}`,
    videoCodec && `${videoCodec}=${yn(`video/mp4; codecs="${videoCodec}"`)}`,
    `hvc1=${yn('video/mp4; codecs="hvc1.2.4.L153.B0"')}`,
    `dvh1=${yn('video/mp4; codecs="dvh1.05.06"')}`,
    `ec-3=${yn('audio/mp4; codecs="ec-3"')}`,
    `ac-3=${yn('audio/mp4; codecs="ac-3"')}`,
  ]
    .filter(Boolean)
    .join(' ');
}

/** 读取 MKV 头部并检查本机能否播放其中的视频轨 */
export async function probeMkv(urls: string[], audioOrder?: number): Promise<RemuxProbe & { size?: number }> {
  const MS = getMediaSourceClass();
  if (!MS) throw new RemuxError('NoMSE');
  let want = 512 * 1024;
  let opened: Awaited<ReturnType<typeof openSource>>;
  try {
    opened = await openSource(urls, want);
  } catch (e) {
    const err = e as Error;
    throw new RemuxError('Fetch', err.message.startsWith('读取') ? err.message : `读取文件失败（${err.name}: ${err.message}）`);
  }
  const source = opened.source;
  let head = opened.head;
  const size = opened.total;
  let info: MkvInfo | null = null;
  for (let attempt = 0; attempt < 6 && !info; attempt++) {
    if (attempt > 0) head = await source.read(0, want);
    let p: ReturnType<typeof parseHeader>;
    try {
      p = parseHeader(head, 0);
    } catch (e) {
      throw new RemuxError('Header', `MKV 头解析失败：${(e as Error).message}`);
    }
    if ('need' in p) want = Math.max(p.need + 64 * 1024, want * 2);
    else info = p;
  }
  if (!info) throw new RemuxError('BadHeader');
  const video = info.tracks.find((t) => t.type === 'video');
  if (!video) throw new RemuxError('NoVideo');
  let mp4v: Mp4Track;
  try {
    mp4v = makeTrack(video, 1);
  } catch (e) {
    throw new RemuxError('VideoCodec', `无法识别视频参数 ${video.codecId}: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!MS.isTypeSupported(`video/mp4; codecs="${mp4v.codec}"`)) {
    throw new RemuxError('VideoCodec', `本浏览器不支持此视频格式 ${mp4v.label}（${mp4v.codec}）`);
  }
  const audioTracks = info.tracks.filter((t) => t.type === 'audio').map((track) => ({ track, playable: audioPlayable(track) }));
  let audio = audioTracks.find((a) => a.track.order === audioOrder)?.track;
  if (audioOrder === undefined || !audio) audio = audioTracks[0]?.track;
  return { info, video, audio, videoCodec: mp4v.codec, audioTracks, size, source, sourceNote: `${source.mode}${opened.note ? ' · ' + opened.note : ''}` };
}

// ---------------- 帧 → MP4 样本 ----------------

/**
 * 视频：MKV 只有显示时间（PTS），MP4 还需要解码时间（DTS）。
 * 有 B 帧时，按解码顺序第 i 帧的 DTS = 所有 PTS 中第 i 小的值；用一个滑动窗口实时计算，延迟只有十几帧。
 */
const REORDER_WINDOW = 16;
export class VideoPacker {
  private frames: MkvFrame[] = [];
  private pool: number[] = []; // 待分配的 PTS（升序）
  private ready: { f: MkvFrame; dts: number }[] = [];
  private lastDts = -Infinity;
  private waitKey = true;
  private seq = 1;
  constructor(public track: Mp4Track, private frameDur: number) {}

  reset() {
    this.frames = [];
    this.pool = [];
    this.ready = [];
    this.lastDts = -Infinity;
    this.waitKey = true;
  }

  push(f: MkvFrame) {
    if (this.waitKey && !f.keyframe) return;
    this.waitKey = false;
    if (f.duration && f.duration > 0) this.frameDur = f.duration;
    this.frames.push(f);
    let lo = 0;
    let hi = this.pool.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (this.pool[m] < f.pts) lo = m + 1;
      else hi = m;
    }
    this.pool.splice(lo, 0, f.pts);
    while (this.frames.length > REORDER_WINDOW) this.assign();
  }

  private assign() {
    const f = this.frames.shift()!;
    let d = this.pool.shift()!;
    const tick = 1 / this.track.timescale;
    if (d <= this.lastDts) d = this.lastDts + tick;
    this.lastDts = d;
    this.ready.push({ f, dts: d });
  }

  /** 取出已经能确定时长的样本，打成一个片段；end=true 时全部输出 */
  segment(end = false): Uint8Array | null {
    if (end) while (this.frames.length) this.assign();
    const n = end ? this.ready.length : this.ready.length - 1;
    if (n <= 0 || (!end && n < 8)) return null;
    const ts = this.track.timescale;
    const items = this.ready.splice(0, n);
    const samples: Mp4Sample[] = items.map((it, i) => {
      const next = i + 1 < items.length ? items[i + 1].dts : this.ready[0]?.dts ?? it.dts + this.frameDur;
      return {
        data: it.f.data,
        duration: Math.max(1, Math.round(next * ts) - Math.round(it.dts * ts)),
        cto: Math.round(it.f.pts * ts) - Math.round(it.dts * ts),
        keyframe: it.f.keyframe,
      };
    });
    return mediaSegment(this.track, this.seq++, Math.round(items[0].dts * ts), samples);
  }
}

/** 音频：每批帧打成一个片段 */
export class AudioPacker implements AudioSink {
  private pending: MkvFrame[] = [];
  private seq = 1;
  private nextTs = -1;
  track: Mp4Track | null = null;
  constructor(public mkv: MkvTrack, private id: number) {}

  push(f: MkvFrame): { init?: Uint8Array; seg?: Uint8Array } {
    const r: { init?: Uint8Array; seg?: Uint8Array } = {};
    if (!this.track) {
      this.track = makeTrack(this.mkv, this.id, f.data);
      r.init = initSegment(this.track);
    }
    this.pending.push(f);
    if (this.pending.length >= 48) r.seg = this.flush() || undefined;
    return r;
  }

  reset() {
    this.pending = [];
    this.nextTs = -1;
  }

  flush(): Uint8Array | null {
    const p = this.pending;
    this.pending = [];
    if (!p.length || !this.track) return null;
    const ts = this.track.timescale;
    const fd = this.track.frameDuration || 0.032;
    const nominal0 = Math.round(fd * ts);
    let base = Math.round(p[0].pts * ts);
    // 与上一段首尾相接，避免毫秒级时间戳造成的缝隙/重叠
    if (this.nextTs >= 0 && Math.abs(base - this.nextTs) < nominal0 / 2) base = this.nextTs;
    // 用固定帧长构造连续时间线（MKV 时间戳只有毫秒精度，逐帧取会造成抖动）
    let t = base;
    const samples: Mp4Sample[] = p.map((f, i) => {
      const nominal = Math.round(fd * ts);
      let dur = nominal;
      if (i + 1 < p.length) {
        const nextPts = Math.round(p[i + 1].pts * ts);
        // 时间戳出现明显跳变（断流/拼接）时按实际间隔
        if (Math.abs(nextPts - (t + nominal)) > nominal) dur = Math.max(1, nextPts - t);
      }
      t += dur;
      return { data: f.data, duration: dur, cto: 0, keyframe: true };
    });
    this.nextTs = t;
    return mediaSegment(this.track, this.seq++, base, samples);
  }
}

// ---------------- SourceBuffer 队列 ----------------

class SbQueue {
  private q: { data?: Uint8Array; remove?: [number, number]; init?: boolean }[] = [];
  private busy = false;
  private idleWaiters: (() => void)[] = [];
  error: Error | null = null;
  /** 队列清空时（可以继续读取） */
  onDrain?: () => void;
  constructor(
    public sb: SourceBuffer,
    private onError: (e: Error) => void,
    /** 空间不足：返回可以删除到的时间点（0 表示暂时没有可删的） */
    private onQuota: () => number,
  ) {
    sb.addEventListener('updateend', () => {
      this.busy = false;
      this.next();
    });
    sb.addEventListener('error', () => this.onError(new RemuxError('SourceBufferError')));
  }
  append(data: Uint8Array, init = false) {
    this.q.push({ data, init });
    this.next();
  }
  remove(a: number, b: number) {
    if (b > a) {
      this.q.push({ remove: [a, b] });
      this.next();
    }
  }
  /** 丢弃排队中的媒体数据（初始化段保留） */
  clear() {
    this.q = this.q.filter((x) => x.init);
  }
  get pending() {
    return this.q.length + (this.busy ? 1 : 0);
  }
  idle(): Promise<void> {
    if (!this.busy && !this.q.length) return Promise.resolve();
    return new Promise((r) => this.idleWaiters.push(r));
  }
  private next() {
    if (this.busy || this.sb.updating) return;
    const item = this.q.shift();
    if (!item) {
      const w = this.idleWaiters;
      this.idleWaiters = [];
      w.forEach((f) => f());
      this.onDrain?.();
      return;
    }
    try {
      this.busy = true;
      if (item.data) this.sb.appendBuffer(item.data as unknown as BufferSource);
      else if (item.remove) this.sb.remove(item.remove[0], item.remove[1]);
    } catch (e) {
      this.busy = false;
      if (e instanceof DOMException && e.name === 'QuotaExceededError' && item.data) {
        // 空间不足：先删除已播放部分（排在这段数据之前），删不了就等播放往前走
        this.q.unshift(item);
        const end = this.onQuota();
        let canRemove = false;
        try {
          canRemove = end > 0 && this.sb.buffered.length > 0 && this.sb.buffered.start(0) < end - 0.5;
        } catch {
          /* ignore */
        }
        if (canRemove) {
          this.q.unshift({ remove: [0, end] });
          this.next();
        } else setTimeout(() => this.next(), 1000);
        return;
      }
      this.onError(e instanceof Error ? e : new RemuxError('Append'));
    }
  }
}

// ---------------- 主类 ----------------

export class MkvRemuxer {
  private ms: MediaSource | null = null;
  private objectUrl = '';
  private vq: SbQueue | null = null;
  private aq: SbQueue | null = null;
  private vpack: VideoPacker | null = null;
  private apack: AudioSink | null = null;
  private reader: ClusterReader | null = null;
  private cues: CuePoint[] = [];
  private filePos = 0;
  private size = 0;
  private ahead = 45; // 秒：预读
  /** 最近读到的视频帧时间，以及上次重新定位的目标时间 */
  private lastFed = -1;
  private target = 0;
  private gen = 0;
  private abort: AbortController | null = null;
  private pumping = false;
  private destroyed = false;
  private eos = false;
  private info!: MkvInfo;
  private src!: ByteSource;
  private stream: ByteStream | null = null;
  private retries = 0;
  private bitrate = 0;
  private streamOpts: StreamOptions | undefined;
  private quotaHits = 0;
  /** 浏览器缓冲区能容纳的秒数（满过之后才知道） */
  private capacity = 0;
  /** 播放中缓冲耗尽的次数（诊断用） */
  stalls = 0;
  private speed = { t: 0, bytes: 0, mbps: 0 };
  /** 因为不能分段读取而放弃的续播位置（秒） */
  restartedFromZero = 0;
  /** MediaSource 的挂载方式（诊断用） */
  attachMode = '';
  private probe!: RemuxProbe & { size?: number };
  private listeners: [string, EventListener][] = [];
  /** 当前播放的音轨（可能与请求的不同：请求的音轨本机不支持时自动换） */
  audioTrack?: MkvTrack;
  audioSkipped?: MkvTrack;
  /** 转码器启动失败的原因 */
  transcodeError = '';
  /** 当前阶段（诊断用） */
  stage = 'init';
  lastError = '';
  private gapTimer = 0;

  constructor(private video: HTMLVideoElement, private opts: RemuxOptions) {}

  get videoCodecLabel() {
    return this.vpack?.track.label || '';
  }

  async open(probe: RemuxProbe & { size?: number }, startTime: number): Promise<void> {
    this.probe = probe;
    this.info = probe.info;
    this.src = probe.source;
    this.size = this.opts.size || probe.size || 0;
    if (!this.size) throw new RemuxError('NoSize');
    const bitrate = this.opts.bitrate || (this.info.duration > 0 ? (this.size * 8) / this.info.duration : 0);
    this.bitrate = bitrate;
    // 预读：按设备内存定一个字节预算，高码率片源也至少预读 15 秒
    if (bitrate > 0) this.ahead = Math.max(15, Math.min(120, (aheadBudget() * 8) / bitrate));
    // 并行下载：每段约 2 秒的数据（2–16 MB）
    this.streamOpts = {
      size: this.size,
      connections: Number(localStorage.getItem('lumen.connections')) || (isIPhone ? 3 : 4),
      chunk: Math.max(2, Math.min(16, bitrate > 0 ? (bitrate / 8 / 1048576) * 2 : 8)) * 1048576,
    };

    // 音轨：请求的不支持时换一个支持的；都不支持就只放视频
    let audio = probe.audio;
    if (audio && !audioPlayable(audio)) {
      this.audioSkipped = audio;
      audio = probe.audioTracks.find((a) => a.playable)?.track;
    }
    // DTS / TrueHD：先准备好转码器（下载编译 WebAssembly、启动 Worker）；失败时换一条能直接播放的音轨
    let tcSink: WorkerTranscodeSink | null = null;
    if (audio && transcodeKind(audio.codecId) >= 0) {
      this.stage = 'audio-decoder';
      try {
        const { WorkerTranscodeSink } = await import('../audio/sink');
        tcSink = await WorkerTranscodeSink.create(
          audio,
          2,
          (o) => {
            if (o.init) this.aq?.append(o.init, true);
            if (o.seg) this.aq?.append(o.seg);
            void this.pump();
          },
          (msg) => this.fail(new RemuxError('AudioTranscode', `音频转码失败：${msg}`)),
        );
      } catch (e) {
        this.opts.log?.('audio transcoder failed', e);
        this.transcodeError = (e as Error)?.message || String(e);
        this.audioSkipped = audio;
        audio = probe.audioTracks.find((a) => a.playable && transcodeKind(a.track.codecId) < 0)?.track;
      }
      if (this.destroyed) {
        tcSink?.close();
        return;
      }
    }
    this.audioTrack = audio;

    this.stage = 'sourceopen';
    const v = this.video;
    const ms = await this.attachMediaSource();
    this.ms = ms;
    if (this.destroyed) return;
    if (this.info.duration > 0) ms.duration = this.info.duration;

    const vt = makeTrack(probe.video, 1);
    this.vpack = new VideoPacker(vt, probe.video.defaultDuration || 1 / 24);
    const onErr = (e: Error) => this.fail(e);
    this.vq = new SbQueue(ms.addSourceBuffer(`video/mp4; codecs="${vt.codec}"`), onErr, () => this.onQuota());
    this.vq.onDrain = () => void this.pump();
    this.vq.append(initSegment(vt), true);
    if (audio) {
      const codec = audioCodecString(audio)!;
      this.aq = new SbQueue(ms.addSourceBuffer(`audio/mp4; codecs="${codec}"`), onErr, () => this.onQuota());
      this.apack = tcSink || new AudioPacker(audio, 2);
    }

    // 读取 Cues（用于跳转）
    this.stage = 'cues';
    if (this.src.seekable && this.info.cuesPosition && this.info.cuesPosition < this.size) {
      try {
        const head = await this.src.read(this.info.cuesPosition, Math.min(this.size, this.info.cuesPosition + 16));
        // 先读元素头拿到大小，再读整个 Cues
        const h = readElementHeader(head, 0);
        if (h && h.size > 0 && h.size < 64 * 1024 * 1024) {
          const all = await this.src.read(this.info.cuesPosition, Math.min(this.size, this.info.cuesPosition + h.headerSize + h.size));
          this.cues = parseCues(all, this.info, probe.video.number);
          const st = this.opts.subtitles?.trackNumbers;
          if (st?.length) this.subCues = parseTrackCues(all, this.info, new Set(st));
        }
      } catch (e) {
        this.opts.log?.('cues failed', e);
      }
    }

    this.on(v, 'seeking', () => this.onSeeking());
    this.on(v, 'timeupdate', () => this.pump());
    this.on(v, 'waiting', () => {
      if (!v.seeking && v.currentTime > 0.5 && !this.eos && !v.paused) {
        this.stalls++;
        this.startRebuffer();
      }
      void this.pump();
    });

    this.stage = 'streaming';
    this.gapTimer = window.setInterval(() => {
      this.checkRebuffer();
      this.jumpGap();
      // 暂停时也继续缓冲
      void this.pump();
    }, 500);
    // 服务器不支持分段读取时，续播到很靠后的位置需要先下载前面所有内容：改为从头播放
    if (!this.src.seekable && startTime > 60) {
      this.restartedFromZero = startTime;
      startTime = 0;
    }
    this.startAt(startTime);
    if (startTime > 0) {
      const set = () => {
        try {
          v.currentTime = startTime;
        } catch {
          /* ignore */
        }
      };
      if (v.readyState >= 1) set();
      else v.addEventListener('loadedmetadata', set, { once: true });
    }
  }

  /**
   * 把 MediaSource 挂到 <video>。不同 Safari 版本 / 打开方式（例如 file:// 页面的 blob:null 地址）
   * 只接受其中一部分方式，所以依次尝试：srcObject、对象 URL；ManagedMediaSource、MediaSource。
   */
  private async attachMediaSource(): Promise<MediaSource> {
    const w = window as unknown as { ManagedMediaSource?: MSClass; MediaSource?: MSClass };
    const v = this.video as HTMLVideoElement & { srcObject: unknown };
    const kinds: [string, MSClass][] = [];
    if (w.ManagedMediaSource) kinds.push(['MMS', w.ManagedMediaSource]);
    if (w.MediaSource) kinds.push(['MSE', w.MediaSource]);
    const errors: string[] = [];
    for (const [name, Cls] of kinds) {
      for (const how of ['srcObject', 'url'] as const) {
        if (this.destroyed) throw new RemuxError('Destroyed');
        const ms = new Cls();
        let url = '';
        try {
          v.disableRemotePlayback = name === 'MMS';
          await new Promise<void>((resolve, reject) => {
            const cleanup = () => {
              clearTimeout(timer);
              ms.removeEventListener('sourceopen', onOpen);
              v.removeEventListener('error', onError);
            };
            const onOpen = () => {
              cleanup();
              resolve();
            };
            const onError = () => {
              cleanup();
              reject(new Error(`MediaError ${v.error?.code ?? '?'}`));
            };
            const timer = window.setTimeout(() => {
              cleanup();
              reject(new Error('timeout'));
            }, 8000);
            ms.addEventListener('sourceopen', onOpen);
            v.addEventListener('error', onError);
            try {
              if (how === 'srcObject') {
                v.removeAttribute('src');
                v.srcObject = ms;
              } else {
                v.srcObject = null;
                url = URL.createObjectURL(ms);
                v.src = url;
              }
            } catch (e) {
              cleanup();
              reject(e);
            }
          });
          this.objectUrl = url;
          this.attachMode = `${name}+${how}`;
          return ms;
        } catch (e) {
          errors.push(`${name}+${how}: ${(e as Error).message}`);
          if (url) URL.revokeObjectURL(url);
          try {
            v.srcObject = null;
          } catch {
            /* ignore */
          }
          v.removeAttribute('src');
          v.load();
        }
      }
    }
    throw new RemuxError('Attach', `无法挂载 MediaSource（${errors.join('; ')}）`);
  }

  /**
   * 缓冲耗尽时：浏览器拿到一点数据就会继续播放、马上又卡住，形成连续的小卡顿。
   * 这里先暂停，攒够几秒再继续（界面上显示为缓冲中，不算用户暂停）。
   */
  private rebuffering = false;
  private startRebuffer() {
    const v = this.video;
    const t = v.currentTime;
    if (this.rebuffering || this.buffered(t) - t > 1) return;
    this.rebuffering = true;
    v.dataset.lumenRebuffer = '1';
    v.pause();
  }

  private checkRebuffer() {
    if (!this.rebuffering) return;
    const v = this.video;
    // 用户在缓冲时自己点了暂停 / 播放：不再自动处理
    if (v.dataset.lumenRebuffer !== '1') {
      this.rebuffering = false;
      return;
    }
    const t = v.currentTime;
    const ahead = this.buffered(t) - t;
    const target = Math.min(5, this.ahead * 0.5);
    if (ahead >= target || this.eos || this.filePos >= this.size) {
      this.rebuffering = false;
      delete v.dataset.lumenRebuffer;
      v.play().catch(() => undefined);
    }
  }

  /** Safari 遇到缓冲区开头的小空隙会一直等待；这里像 hls.js 一样跳过去 */
  private jumpGap() {
    const v = this.video;
    if (v.paused && v.readyState >= 3) return;
    if (v.seeking && v.readyState >= 2) return;
    const t = v.currentTime;
    const b = v.buffered;
    for (let i = 0; i < b.length; i++) {
      if (b.start(i) <= t && b.end(i) > t + 0.2) return; // 当前位置有数据
    }
    for (let i = 0; i < b.length; i++) {
      const s = b.start(i);
      if (s > t && s - t < 3 && b.end(i) - s > 0.5) {
        this.opts.log?.('jump gap', t, '→', s);
        v.currentTime = s + 0.05;
        return;
      }
    }
  }

  /** 诊断信息：阶段、已下载、缓冲区、readyState */
  debug(): string {
    decayNetStats();
    const r = (sb?: SourceBuffer) => {
      if (!sb) return '-';
      try {
        const b = sb.buffered;
        const parts: string[] = [];
        for (let i = 0; i < b.length; i++) parts.push(`${b.start(i).toFixed(1)}-${b.end(i).toFixed(1)}`);
        return parts.join(',') || '空';
      } catch {
        return '?';
      }
    };
    const v = this.video;
    const now = performance.now();
    if (this.speed.t && now - this.speed.t > 500) {
      const inst = ((netStats.bytes - this.speed.bytes) * 8) / ((now - this.speed.t) / 1000) / 1e6;
      this.speed.mbps = this.speed.mbps ? this.speed.mbps * 0.6 + inst * 0.4 : inst;
    }
    if (!this.speed.t || now - this.speed.t > 500) this.speed = { t: now, bytes: netStats.bytes, mbps: this.speed.mbps };
    const ahead = this.buffered(v.currentTime) - v.currentTime;
    return [
      this.stage,
      `下载速度 ${(activeMbps() || this.speed.mbps).toFixed(1)} Mbps（${netStats.connections} 个连接）/ 片源 ${(this.bitrate / 1e6).toFixed(1)} Mbps${this.bitrate && activeMbps() && activeMbps() < this.bitrate / 1e6 * 1.15 ? ' ⚠️网速不足' : ''} · 已缓冲 ${Math.max(0, ahead).toFixed(1)}s/${Math.round(this.ahead)}s${this.quotaHits ? `（缓冲区满 ${this.quotaHits} 次）` : ''} · 卡顿 ${this.stalls} 次`,
      this.attachMode,
      this.probe?.sourceNote,
      `已下载 ${(netStats.bytes / 1048576).toFixed(1)}MB/${netStats.requests}次 HTTP${netStats.lastStatus}`,
      `视频 ${this.vpack?.track.codec || ''} [${r(this.vq?.sb)}] 队列${this.vq?.pending ?? 0}`,
      `音频 ${this.apack?.track?.codec || this.audioTrack?.codecId || '无'}${this.apack?.transcoded ? `(转码 ${(this.apack as WorkerTranscodeSink).where} 待处理${this.apack.backlog})` : ''} [${r(this.aq?.sb)}] 队列${this.aq?.pending ?? 0}`,
      `t=${v.currentTime.toFixed(1)} rs=${v.readyState} ns=${v.networkState} ms=${this.ms?.readyState || '-'}`,
      this.lastError && `错误 ${this.lastError}`,
    ]
      .filter(Boolean)
      .join(' · ');
  }

  private on(t: EventTarget, type: string, fn: EventListener) {
    t.addEventListener(type, fn);
    this.listeners.push([type, fn]);
  }

  private subCues: TrackCue[] = [];
  private _subNums: Set<number> | null = null;
  private get subNums(): Set<number> {
    if (!this._subNums) this._subNums = new Set(this.opts.subtitles?.trackNumbers || []);
    return this._subNums;
  }

  private wanted(): Set<number> {
    const s = new Set<number>([this.probe.video.number]);
    if (this.audioTrack) s.add(this.audioTrack.number);
    for (const n of this.opts.subtitles?.trackNumbers || []) s.add(n);
    return s;
  }

  /**
   * 补读 t 时刻正在显示的字幕：它可能位于更早的 Cluster 里。
   * 利用索引里字幕块的精确位置只读这几个小块，不需要往回多读视频。
   */
  async loadSubtitleAt(t: number) {
    const subs = this.opts.subtitles;
    const tn = subs?.selectedTrackNumber;
    if (!subs || tn === undefined || !this.src?.seekable || !this.subCues.length) return;
    const list = this.subCues
      .filter((c) => c.track === tn && c.rel !== undefined && c.time <= t + 0.5 && c.time >= t - 30 && (c.duration === undefined || c.time + c.duration > t - 0.5))
      .slice(-3);
    for (const c of list) {
      try {
        const ch = await this.src.read(c.cluster, c.cluster + 12);
        const h = readElementHeader(ch, 0);
        if (!h || this.destroyed) continue;
        const pos = c.cluster + h.headerSize + c.rel!;
        const bh = await this.src.read(pos, pos + 16);
        const e = readElementHeader(bh, 0);
        if (!e || e.size < 0 || e.size > 4 * 1024 * 1024) continue;
        const all = await this.src.read(pos, pos + e.headerSize + e.size);
        const b = parseLoneBlock(all, this.info);
        if (!b || b.track !== tn || this.destroyed) continue;
        subs.push(b.track, c.time, b.data, b.duration ?? c.duration);
      } catch (err) {
        this.opts.log?.('subtitle lookback failed', err);
      }
    }
  }

  /** 跳转目标对应的文件位置；没有 Cues 时按平均码率估算（需要重新对齐到 Cluster） */
  private cueFor(t: number): { pos: number; resync: boolean } {
    const first = this.info.firstClusterPosition ?? this.info.segmentDataStart;
    if (this.cues.length) {
      let pos = first;
      for (const c of this.cues) {
        if (c.time <= t + 0.001) pos = c.position;
        else break;
      }
      return { pos, resync: false };
    }
    if (t < 5 || !(this.info.duration > 0) || !this.size) return { pos: first, resync: false };
    // 往前多留一点（约 8 秒 + 2 MB），保证能落在目标之前的关键帧上
    const bytesPerSec = (this.size - first) / this.info.duration;
    const est = first + bytesPerSec * Math.max(0, t - 8) - 2 * 1024 * 1024;
    return { pos: Math.max(first, Math.floor(est)), resync: est > first };
  }

  private startAt(t: number) {
    this.gen++;
    this.stream?.close();
    this.stream = null;
    this.retries = 0;
    this.abort?.abort();
    this.abort = null;
    this.pumping = false;
    this.eos = false;
    const c = this.cueFor(t);
    this.filePos = c.pos;
    this.lastFed = -1;
    this.target = t;
    this.reader = new ClusterReader(this.info, this.filePos, this.wanted(), c.resync);
    this.vpack?.reset();
    this.apack?.reset();
    this.opts.subtitles?.onReset();
    void this.pump();
    void this.loadSubtitleAt(t);
  }

  private buffered(t: number): number {
    // 视频和音频都已缓冲到的位置
    const end = (sb?: SourceBuffer) => {
      if (!sb) return Infinity;
      const b = sb.buffered;
      for (let i = 0; i < b.length; i++) if (b.start(i) <= t + 0.3 && b.end(i) > t) return b.end(i);
      return t;
    };
    return Math.min(end(this.vq?.sb), end(this.aq?.sb));
  }

  private onSeeking() {
    const t = this.video.currentTime;
    if (this.buffered(t) > t + 1) return;
    // 不在缓冲范围内：从最近的关键帧位置重新读取
    this.vq?.clear();
    this.aq?.clear();
    this.startAt(t);
  }

  /** 浏览器的缓冲区满了：以后少预读一点，并删除已经播放过的部分 */
  private onQuota(): number {
    const t = this.video.currentTime;
    const be = this.buffered(t);
    // 浏览器能容纳的总秒数 ≈ 当前缓冲区的总长度；减去要保留的已播放部分就是可以预读的
    let start = t;
    try {
      const b = this.vq?.sb.buffered;
      if (b?.length) start = Math.min(t, b.start(0));
    } catch {
      /* ignore */
    }
    const capacity = be - start;
    this.capacity = this.capacity ? Math.min(this.capacity, capacity) : capacity;
    const lowered = Math.max(8, Math.min(this.ahead, this.capacity * 0.9 - this.behind));
    if (lowered < this.ahead - 1) {
      this.opts.log?.('quota: read-ahead', this.ahead.toFixed(0), '→', lowered.toFixed(0));
      this.ahead = lowered;
      this.quotaHits++;
    }
    return t - 3 > 0 ? t - 3 : 0;
  }


  private async pump(): Promise<void> {
    // 还没开始读取（例如还在读索引）时不处理
    if (this.pumping || this.destroyed || this.eos || !this.reader || !this.ms || this.ms.readyState === 'closed') return;
    this.pumping = true;
    const gen = this.gen;
    try {
      while (!this.destroyed && gen === this.gen) {
        const t = this.video.currentTime;
        const be = this.buffered(t);
        const ahead = be - t;
        // 读取位置和播放位置脱节（例如跳到了另一段已缓冲的区域）：从缓冲末尾重新定位
        if (ahead < this.ahead && this.lastFed >= this.target && (this.lastFed < be - 10 || this.lastFed > be + 90)) {
          this.pumping = false;
          this.startAt(be);
          return;
        }
        if (ahead > this.ahead || (this.vq && this.vq.pending > 6)) break;
        // 音频转码跟不上时先等一等，避免视频越读越多
        if ((this.apack?.backlog || 0) > 600) break;
        if (this.filePos >= this.size) {
          await this.finish(gen);
          break;
        }
        if (!this.stream) this.stream = this.src.openStream(this.filePos, this.streamOpts);
        // 攒够约 1 MB（或流结束）再交给解析器，减少大帧被反复拼接
        const parts: Uint8Array[] = [];
        let n = 0;
        let ended = false;
        try {
          while (n < CHUNK) {
            const c = await this.stream.read();
            if (gen !== this.gen || this.destroyed) return;
            if (!c) {
              ended = true;
              break;
            }
            parts.push(c);
            n += c.length;
          }
        } catch (e) {
          if (gen !== this.gen || this.destroyed) return;
          // 网络中断：保留已收到的数据，稍后从当前位置重新连接
          this.stream?.close();
          this.stream = null;
          if (++this.retries > 4) throw e;
          this.opts.log?.('stream retry', this.retries, e);
          if (!n) {
            await new Promise((r) => setTimeout(r, 800 * this.retries));
            if (gen !== this.gen || this.destroyed) return;
            continue;
          }
        }
        if (n) {
          this.retries = 0;
          const data = parts.length === 1 ? parts[0] : concatBytes(parts, n);
          this.filePos += data.length;
          this.feed(this.reader!.push(data));
          this.trimBehind(t);
        }
        if (ended) {
          this.stream?.close();
          this.stream = null;
          if (this.filePos < this.size && n === 0) this.filePos = this.size;
        }
      }
    } catch (e) {
      if (gen === this.gen && !this.destroyed) this.fail(e instanceof Error ? e : new RemuxError('Pump'));
    } finally {
      if (gen === this.gen) this.pumping = false;
    }
  }

  private feed(frames: MkvFrame[]) {
    const vnum = this.probe.video.number;
    for (const f of frames) {
      if (f.track !== vnum && this.subNums.has(f.track)) {
        this.opts.subtitles!.push(f.track, f.pts, f.data, f.duration);
      } else if (f.track === vnum) {
        this.vpack!.push(f);
        this.lastFed = f.pts;
      } else if (this.apack && f.track === this.apack.mkv.number) {
        try {
          const r = this.apack.push(f);
          if (r.init) this.aq!.append(r.init, true);
          if (r.seg) this.aq!.append(r.seg);
        } catch (e) {
          if (e instanceof UnsupportedCodecError) {
            this.opts.log?.('audio init failed', e);
            this.apack = null;
          } else throw e;
        }
      }
    }
    const v = this.vpack?.segment();
    if (v) this.vq!.append(v);
    const a = this.apack?.flush();
    if (a) this.aq!.append(a);
  }

  /** 保留多少秒已播放的部分：码率越高保留越少，把空间留给预读 */
  private get behind(): number {
    let keep = this.bitrate > 0 ? (aheadBudget() * 0.15 * 8) / this.bitrate : BEHIND;
    // 浏览器缓冲区容量已知（满过）时，已播放部分最多占 15%
    if (this.capacity) keep = Math.min(keep, this.capacity * 0.15);
    return Math.max(4, Math.min(BEHIND, keep));
  }

  private trimBehind(t: number) {
    const keep = this.behind;
    if (t > keep + 3) {
      for (const q of [this.vq, this.aq]) {
        if (!q) continue;
        const b = q.sb.buffered;
        if (b.length && b.start(0) < t - keep - 3) q.remove(0, t - keep);
      }
    }
  }

  private async finish(gen: number) {
    const v = this.vpack?.segment(true);
    if (v) this.vq!.append(v);
    const a = this.apack?.flush();
    if (a) this.aq!.append(a);
    await Promise.all([this.vq?.idle(), this.aq?.idle()]);
    if (gen !== this.gen || this.destroyed) return;
    this.eos = true;
    this.stage = 'ended';
    try {
      if (this.ms?.readyState === 'open') this.ms.endOfStream();
    } catch {
      /* ignore */
    }
  }

  private fail(e: Error) {
    if (this.destroyed) return;
    this.lastError = e.message;
    this.opts.log?.('remux fatal', e);
    this.opts.onFatal(e);
  }

  destroy() {
    this.destroyed = true;
    delete this.video.dataset.lumenRebuffer;
    this.gen++;
    clearInterval(this.gapTimer);
    this.stream?.close();
    this.stream = null;
    this.abort?.abort();
    for (const [type, fn] of this.listeners) this.video.removeEventListener(type, fn);
    this.listeners = [];
    try {
      if (this.ms?.readyState === 'open') this.ms.endOfStream();
    } catch {
      /* ignore */
    }
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    try {
      (this.video as HTMLVideoElement & { srcObject: unknown }).srcObject = null;
    } catch {
      /* ignore */
    }
    this.src?.close();
    this.apack?.close?.();
    this.apack = null;
    this.ms = null;
  }
}
