// 字幕：VTT 解析 + 自绘渲染；ASS/SSA 交给 assjs（DOM 渲染，使用系统字体，中文无需额外字体文件）

import ASS from 'assjs';

export interface Cue {
  start: number;
  end: number;
  html: string;
  text: string;
}

function parseTimestamp(s: string): number {
  const m = s.trim().match(/(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/);
  if (!m) return NaN;
  const h = m[1] ? parseInt(m[1], 10) : 0;
  return h * 3600 + parseInt(m[2], 10) * 60 + parseInt(m[3], 10) + parseInt(m[4].padEnd(3, '0'), 10) / 1000;
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** 只保留 <i> <b> <u>，其余标签去除，防止 XSS */
function sanitizeCue(raw: string): { html: string; text: string } {
  const text = raw
    .replace(/<[^>]+>/g, '')
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
  let html = escapeHtml(raw.replace(/\{\\[^}]*\}/g, ''));
  html = html.replace(/&lt;(\/?)(i|b|u)&gt;/gi, '<$1$2>').replace(/&lt;\/?[^&]*&gt;/g, '');
  html = html.replace(/&amp;nbsp;/g, '&nbsp;').replace(/\n/g, '<br>');
  return { html, text };
}

/** 解析 WebVTT（也兼容 SRT） */
export function parseVtt(input: string): Cue[] {
  const text = input.replace(/\r\n?/g, '\n').replace(/^﻿/, '');
  const blocks = text.split(/\n{2,}/);
  const cues: Cue[] = [];
  for (const block of blocks) {
    const lines = block.split('\n');
    const idx = lines.findIndex((l) => l.includes('-->'));
    if (idx < 0) continue;
    const [a, b] = lines[idx].split('-->');
    const start = parseTimestamp(a);
    const end = parseTimestamp(b.trim().split(/\s+/)[0]);
    if (isNaN(start) || isNaN(end)) continue;
    const body = lines.slice(idx + 1).join('\n').trim();
    if (!body) continue;
    cues.push({ start, end, ...sanitizeCue(body) });
  }
  cues.sort((x, y) => x.start - y.start);
  return cues;
}

export function activeCues(cues: Cue[], time: number): Cue[] {
  // 字幕一般不超过几千条，二分定位后向前回看少量重叠条目
  let lo = 0;
  let hi = cues.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].start <= time) lo = mid + 1;
    else hi = mid - 1;
  }
  const out: Cue[] = [];
  for (let i = hi; i >= 0 && i > hi - 30; i--) {
    const c = cues[i];
    if (c.start <= time && c.end > time) out.unshift(c);
  }
  return out;
}

export type SubtitleKind = 'ass' | 'vtt';

/** 管理当前字幕：ASS 实例 / VTT cue 列表，以及 iPhone 原生全屏时使用的 TextTrack */
export class SubtitleController {
  private ass: ASS | null = null;
  private track: TextTrack | null = null;
  cues: Cue[] = [];
  kind: SubtitleKind | null = null;
  private loadId = 0;

  constructor(
    private video: HTMLVideoElement,
    private assContainer: HTMLElement,
  ) {}

  async load(kind: SubtitleKind, url: string): Promise<void> {
    this.clear();
    const my = ++this.loadId;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`subtitle HTTP ${res.status}`);
    const content = await res.text();
    if (my !== this.loadId) return;
    this.kind = kind;
    if (kind === 'ass') {
      this.ass = new ASS(content, this.video, { container: this.assContainer, resampling: 'video_height' });
      // 同时提取纯文本，供 iPhone 原生全屏时显示
      this.cues = assToCues(content);
    } else {
      this.cues = parseVtt(content);
    }
    this.buildNativeTrack();
  }

  /** iPhone 只能使用 video 原生全屏，此时自绘字幕不可见，需要 TextTrack */
  private buildNativeTrack() {
    if (typeof VTTCue === 'undefined') return;
    try {
      this.track = this.video.addTextTrack('subtitles', 'Lumen', 'und');
      this.track.mode = 'hidden';
      for (const c of this.cues) this.track.addCue(new VTTCue(c.start, c.end, c.text));
    } catch {
      this.track = null;
    }
  }

  setNativeVisible(visible: boolean) {
    if (this.track) this.track.mode = visible ? 'showing' : 'hidden';
  }

  set delay(d: number) {
    if (this.ass) this.ass.delay = d;
  }

  clear() {
    this.loadId++;
    if (this.ass) {
      try {
        this.ass.destroy();
      } catch {
        /* ignore */
      }
      this.ass = null;
    }
    this.assContainer.innerHTML = '';
    if (this.track) {
      this.track.mode = 'disabled';
      const list = this.track.cues ? Array.from(this.track.cues) : [];
      list.forEach((c) => this.track!.removeCue(c));
      this.track = null;
    }
    this.cues = [];
    this.kind = null;
  }
}

/** 从 ASS 中提取纯文本对白（仅用于原生全屏的降级显示） */
function assToCues(content: string): Cue[] {
  const cues: Cue[] = [];
  let format: string[] | null = null;
  let inEvents = false;
  for (const line of content.replace(/\r/g, '').split('\n')) {
    if (/^\[events\]/i.test(line)) {
      inEvents = true;
      continue;
    }
    if (/^\[/.test(line)) inEvents = false;
    if (!inEvents) continue;
    if (/^format:/i.test(line)) format = line.slice(7).split(',').map((s) => s.trim().toLowerCase());
    else if (/^dialogue:/i.test(line) && format) {
      const parts = line.slice(9).split(',');
      const textIdx = format.indexOf('text');
      const start = parseTimestamp(parts[format.indexOf('start')] || '');
      const end = parseTimestamp(parts[format.indexOf('end')] || '');
      const raw = parts.slice(textIdx).join(',');
      const text = raw.replace(/\{[^}]*\}/g, '').replace(/\\N/gi, '\n').replace(/\\h/g, ' ').trim();
      if (text && !isNaN(start) && !isNaN(end)) cues.push({ start, end, text, html: escapeHtml(text).replace(/\n/g, '<br>') });
    }
  }
  return cues.sort((a, b) => a.start - b.start);
}

const TEXT_CODECS = new Set(['srt', 'subrip', 'ass', 'ssa', 'vtt', 'webvtt', 'mov_text', 'text', 'ttml', 'smi', 'sami', 'microdvd', 'sub']);

export function isTextSubtitle(codec?: string, flag?: boolean): boolean {
  if (flag !== undefined) return flag;
  return TEXT_CODECS.has((codec || '').toLowerCase());
}

export function subtitleKind(codec?: string): SubtitleKind {
  const c = (codec || '').toLowerCase();
  return c === 'ass' || c === 'ssa' ? 'ass' : 'vtt';
}
