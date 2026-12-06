// MKV 内嵌字幕（PGS / SRT / ASS / SSA / WebVTT）：本地转封装时随音视频一起读出，在网页里显示。
// 所有字幕轨都会收集，切换字幕不需要重新加载视频，也不需要服务器提取字幕。
import type { Cue } from '../subtitles';
import { sanitizeCue } from '../subtitles';
import type { MkvTrack } from './matroska';

export type EmbeddedKind = 'pgs' | 'ass' | 'vtt';

export function embeddedKind(codecId: string): EmbeddedKind | null {
  if (codecId === 'S_HDMV/PGS') return 'pgs';
  if (codecId === 'S_TEXT/ASS' || codecId === 'S_TEXT/SSA' || codecId === 'S_ASS' || codecId === 'S_SSA') return 'ass';
  if (codecId === 'S_TEXT/UTF8' || codecId === 'S_TEXT/ASCII' || codecId === 'S_TEXT/WEBVTT') return 'vtt';
  return null;
}

/** Emby 的字幕编码名是否能在本地处理（只用于内嵌字幕） */
export function embeddedCodecSupported(codec?: string): boolean {
  return ['pgssub', 'hdmv_pgs_subtitle', 'pgs', 'subrip', 'srt', 'ass', 'ssa', 'webvtt', 'vtt', 'text', 'utf8'].includes((codec || '').toLowerCase());
}

export interface AssEvent {
  start: number;
  end: number;
  line: string;
}

/** 边读取边增加的文字字幕 */
export interface LiveText {
  kind: 'ass' | 'vtt';
  /** 按开始时间排序；数组对象本身不会被替换 */
  cues: Cue[];
  /** ASS：脚本头（[Script Info]、样式、[Events] Format） */
  assHeader: string;
  /** ASS：对白行，按开始时间排序 */
  events: AssEvent[];
  version: number;
}

export interface PgsTarget {
  push(pts: number, data: Uint8Array, duration?: number): void;
  clear(): void;
  resetDecoder(): void;
}

interface PgsStore {
  blocks: { pts: number; data: Uint8Array; duration?: number }[];
}

const assTime = (t: number) => {
  const cs = Math.max(0, Math.round(t * 100));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const c = cs % 100;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`;
};

function insertSorted<T extends { start: number }>(arr: T[], item: T) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (arr[m].start <= item.start) lo = m + 1;
    else hi = m;
  }
  arr.splice(lo, 0, item);
}

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const DS = (globalThis as { DecompressionStream?: new (f: string) => TransformStream<Uint8Array, Uint8Array> }).DecompressionStream;
  if (!DS) throw new Error('no DecompressionStream');
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DS('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const PGS_KEEP_BEHIND = 300; // 秒：已经播过的图形字幕保留多久（限制内存）

export class EmbeddedSubtitles {
  private tracks = new Map<number, MkvTrack>(); // 轨道号 → 轨道
  private text = new Map<number, LiveText>(); // order → 文字字幕
  private pgs = new Map<number, PgsStore>(); // order → 图形字幕
  private seen = new Map<number, Set<string>>();
  private chains = new Map<number, Promise<void>>();
  private selected = -1;
  private pgsTarget: PgsTarget | null = null;
  private decoder = new TextDecoder();

  constructor(
    tracks: MkvTrack[],
    private now: () => number,
  ) {
    for (const t of tracks) {
      if (t.type !== 'subtitle') continue;
      const kind = embeddedKind(t.codecId);
      if (!kind) continue;
      if (t.unsupportedEncoding && !t.zlib) continue;
      this.tracks.set(t.number, t);
      this.seen.set(t.order, new Set());
      if (kind === 'pgs') this.pgs.set(t.order, { blocks: [] });
      else this.text.set(t.order, { kind, cues: [], assHeader: kind === 'ass' ? this.assHeader(t) : '', events: [], version: 0 });
    }
  }

  /** 需要读取的轨道号 */
  get trackNumbers(): number[] {
    return [...this.tracks.keys()];
  }

  has(order: number) {
    return this.text.has(order) || this.pgs.has(order);
  }

  kindOf(order: number): EmbeddedKind | null {
    if (this.pgs.has(order)) return 'pgs';
    return this.text.get(order)?.kind ?? null;
  }

  /** 当前选中的轨道号（MKV 内部编号），用于跳转后补读 */
  get selectedTrackNumber(): number | undefined {
    for (const t of this.tracks.values()) if (t.order === this.selected) return t.number;
    return undefined;
  }

  /** 选择文字字幕：返回实时数据（交给 SubtitleController 显示） */
  selectText(order: number): LiveText | null {
    this.selected = order;
    return this.text.get(order) || null;
  }

  /** 选择图形字幕：把已收集的显示集交给渲染器，之后新到的继续推送 */
  selectPgs(order: number, target: PgsTarget) {
    this.selected = order;
    this.pgsTarget = target;
    target.clear();
    for (const b of this.pgs.get(order)?.blocks || []) target.push(b.pts, b.data, b.duration);
  }

  unselect() {
    this.selected = -1;
    this.pgsTarget = null;
  }

  /** 重新从某个位置读取（跳转）：图形字幕解码状态要重置 */
  onReset() {
    if (this.pgs.has(this.selected)) this.pgsTarget?.resetDecoder();
  }

  /** 收到一个字幕块（来自转封装读取，或跳转后按索引单独读取） */
  push(trackNumber: number, pts: number, data: Uint8Array, duration?: number) {
    const t = this.tracks.get(trackNumber);
    if (!t) return;
    if (!t.zlib) {
      this.add(t, pts, data, duration);
      return;
    }
    // zlib 压缩：异步解压，同一轨道保持顺序
    const prev = this.chains.get(t.order) || Promise.resolve();
    const next = prev.then(async () => {
      try {
        this.add(t, pts, await inflate(data), duration);
      } catch {
        /* 跳过无法解压的块 */
      }
    });
    this.chains.set(t.order, next);
  }

  private add(t: MkvTrack, pts: number, data: Uint8Array, duration?: number) {
    const seen = this.seen.get(t.order)!;
    const p = this.pgs.get(t.order);
    if (p) {
      const key = String(Math.round(pts * 1000));
      if (seen.has(key)) return; // 跳转后重复读到
      seen.add(key);
      const item = { pts, data, duration, start: pts };
      insertSorted(p.blocks as (typeof item)[], item);
      // 限制内存：丢掉很早以前的
      const cut = this.now() - PGS_KEEP_BEHIND;
      if (p.blocks.length > 50 && p.blocks[0].pts < cut) {
        const keep = p.blocks.filter((b) => b.pts >= cut);
        for (const b of p.blocks) if (b.pts < cut) seen.delete(String(Math.round(b.pts * 1000)));
        p.blocks = keep;
      }
      if (t.order === this.selected) this.pgsTarget?.push(pts, data, duration);
      return;
    }
    const live = this.text.get(t.order);
    if (!live) return;
    const raw = this.decoder.decode(data).replace(/\0+$/, '');
    const key = `${Math.round(pts * 1000)}|${raw}`;
    if (seen.has(key)) return;
    seen.add(key);
    const end = pts + (duration && duration > 0 ? duration : 4);
    if (live.kind === 'ass') {
      // 块内容：ReadOrder, Layer, Style, Name, MarginL, MarginR, MarginV, Effect, Text
      const f = raw.split(',');
      if (f.length < 9) return;
      const layer = f[1];
      const rest = f.slice(2).join(',');
      const line = `Dialogue: ${layer},${assTime(pts)},${assTime(end)},${rest}`;
      insertSorted(live.events, { start: pts, end, line });
      const text = f
        .slice(8)
        .join(',')
        .replace(/\{[^}]*\}/g, '')
        .replace(/\\N/gi, '\n')
        .replace(/\\h/g, ' ')
        .trim();
      if (text) {
        const esc = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        insertSorted(live.cues, { start: pts, end, text, html: esc.replace(/\n/g, '<br>') });
      }
    } else {
      const body = raw.replace(/\r/g, '').trim();
      if (body) insertSorted(live.cues, { start: pts, end, ...sanitizeCue(body) });
    }
    live.version++;
  }

  private assHeader(t: MkvTrack): string {
    let h = t.codecPrivate ? this.decoder.decode(t.codecPrivate).replace(/\0+$/, '').replace(/\r/g, '') : '';
    if (!/\[script info\]/i.test(h)) h = `[Script Info]\nScriptType: v4.00+\n\n${h}`;
    if (!/\[events\]/i.test(h)) h += '\n\n[Events]\n';
    if (!/\[events\][^[]*\nformat:/i.test(h)) {
      h = h.replace(/\[events\]\s*/i, '[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n');
    }
    return h.trimEnd() + '\n';
  }
}
