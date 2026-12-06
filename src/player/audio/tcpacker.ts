// DTS / TrueHD → AAC 的封装逻辑（在 Worker 或主线程中运行）
import type { MkvFrame, MkvTrack } from '../mkv/matroska';
import { initSegment, makeTrack, mediaSegment, type Mp4Sample, type Mp4Track } from '../mkv/mp4';
import type { AudioTranscoder } from './audiotc';

/** 音频帧 → MP4 片段（直接封装或先转码） */
export interface AudioSink {
  mkv: MkvTrack;
  track: Mp4Track | null;
  /** 是否经过浏览器内转码 */
  transcoded?: boolean;
  push(f: MkvFrame): { init?: Uint8Array; seg?: Uint8Array };
  reset(): void;
  flush(): Uint8Array | null;
  close?(): void;
  /** 已送出、尚未处理完的帧数（转码在后台进行时） */
  backlog?: number;
}

/**
 * DTS / TrueHD：在浏览器里解码并重新编码为 AAC，再封装。
 * 时间线：重置后第一个输入块的时间作为起点，之后按输出的样本数连续累加（不会漂移）。
 */
export class TranscodePacker implements AudioSink {
  track: Mp4Track | null = null;
  readonly transcoded = true;
  private pending: Uint8Array[] = [];
  private pendingStart = 0; // 第一个待封装帧的序号
  private count = 0; // 重置以来输出的 AAC 帧数
  private base = -1; // 重置后第一个输入块的时间（秒）
  private seq = 1;
  failed = '';
  constructor(public mkv: MkvTrack, private id: number, private tc: AudioTranscoder) {}

  push(f: MkvFrame): { init?: Uint8Array; seg?: Uint8Array } {
    const r: { init?: Uint8Array; seg?: Uint8Array } = {};
    // 起点 = 第一个解码出声音的块的时间（TrueHD 跳转后要等到下一个同步点才有输出）
    if (!this.tc.ready) this.base = f.pts;
    const frames = this.tc.feed(f.data);
    if (!frames.length) return r;
    if (!this.track) {
      if (!this.tc.ready) return r;
      const asc = this.tc.extradata;
      this.track = makeTrack(
        { ...this.mkv, codecId: 'A_AAC', codecPrivate: asc.length ? asc : undefined, sampleRate: this.tc.sampleRate, channels: this.tc.channels },
        this.id,
      );
      this.track.label = `AAC（由 ${this.mkv.codecId.replace(/^A_/, '')} 转码）`;
      r.init = initSegment(this.track);
    }
    // 编码器开头有 1024 个样本的填充：第一帧不输出
    const skip = Math.ceil(this.tc.padding / 1024);
    for (const d of frames) {
      const k = this.count++;
      if (k < skip) continue;
      if (!this.pending.length) this.pendingStart = k - skip;
      this.pending.push(d);
    }
    if (this.pending.length >= 64) r.seg = this.flush() || undefined;
    return r;
  }

  reset() {
    this.tc.reset();
    this.pending = [];
    this.count = 0;
    this.base = -1;
  }

  flush(): Uint8Array | null {
    const p = this.pending;
    this.pending = [];
    if (!p.length || !this.track) return null;
    const sr = this.track.timescale;
    const baseDts = Math.round(this.base * sr) + this.pendingStart * 1024;
    const samples: Mp4Sample[] = p.map((data) => ({ data, duration: 1024, cto: 0, keyframe: true }));
    return mediaSegment(this.track, this.seq++, baseDts, samples);
  }

  close() {
    this.tc.close();
  }
}

