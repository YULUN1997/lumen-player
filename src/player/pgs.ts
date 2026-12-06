// PGS（蓝光图形字幕，S_HDMV/PGS）解码与渲染。
// 数据来自本地转封装时从 MKV 里读出的字幕块，不需要服务器烧录。

interface Palette {
  /** 256 个 RGBA（预乘前），打包为 0xAABBGGRR，便于直接写入 ImageData */
  rgba: Uint32Array;
}

interface PgsObject {
  width: number;
  height: number;
  /** 拼接中的 RLE 数据 */
  rle: Uint8Array;
  filled: number;
}

interface Composition {
  objectId: number;
  x: number;
  y: number;
  crop?: { x: number; y: number; w: number; h: number };
}

export interface PgsBitmap {
  x: number;
  y: number;
  canvas: HTMLCanvasElement;
}

export interface PgsCue {
  start: number;
  end: number;
  width: number;
  height: number;
  bitmaps: PgsBitmap[];
}

function ycbcrToRgba(y: number, cr: number, cb: number, a: number): number {
  // BT.709，有限范围
  const yy = 1.164 * (y - 16);
  const r = Math.max(0, Math.min(255, Math.round(yy + 1.793 * (cr - 128))));
  const g = Math.max(0, Math.min(255, Math.round(yy - 0.213 * (cb - 128) - 0.533 * (cr - 128))));
  const b = Math.max(0, Math.min(255, Math.round(yy + 2.112 * (cb - 128))));
  return ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
}

function decodeRle(rle: Uint8Array, w: number, h: number, pal: Uint32Array): ImageData | null {
  if (!w || !h) return null;
  const img = new ImageData(w, h);
  const px = new Uint32Array(img.data.buffer);
  let x = 0;
  let y = 0;
  let i = 0;
  const put = (len: number, color: number) => {
    const v = pal[color];
    const row = y * w;
    for (let k = 0; k < len && x < w; k++) px[row + x++] = v;
  };
  while (i < rle.length && y < h) {
    const b = rle[i++];
    if (b !== 0) {
      put(1, b);
      continue;
    }
    const b2 = rle[i++];
    if (b2 === 0) {
      // 行结束
      x = 0;
      y++;
      continue;
    }
    const flag = b2 >> 6;
    let len = b2 & 0x3f;
    if (flag & 1) len = (len << 8) | rle[i++];
    const color = flag & 2 ? rle[i++] : 0;
    put(len, color);
  }
  return img;
}

/** 按显示集（Display Set）解析 PGS 数据，维护跨显示集的调色板和对象 */
export class PgsDecoder {
  private palettes = new Map<number, Palette>();
  private objects = new Map<number, PgsObject>();
  private width = 1920;
  private height = 1080;

  reset() {
    this.palettes.clear();
    this.objects.clear();
  }

  /** 解析一个 MKV 字幕块（包含一个完整的显示集），返回要显示的位图（空数组表示清屏） */
  decode(block: Uint8Array): { width: number; height: number; bitmaps: PgsBitmap[] } | null {
    let i = 0;
    let comps: Composition[] | null = null;
    let paletteId = 0;
    const view = block;
    while (i + 3 <= view.length) {
      // 有的封装保留了 “PG” + PTS + DTS 头
      if (view[i] === 0x50 && view[i + 1] === 0x47 && i + 13 <= view.length) i += 10;
      const type = view[i];
      const size = (view[i + 1] << 8) | view[i + 2];
      const d = i + 3;
      const end = Math.min(view.length, d + size);
      if (type === 0x16) {
        // PCS
        this.width = (view[d] << 8) | view[d + 1];
        this.height = (view[d + 2] << 8) | view[d + 3];
        const state = view[d + 7];
        if (state & 0x80) {
          // Epoch start：清空之前的对象和调色板
          this.objects.clear();
          this.palettes.clear();
        }
        paletteId = view[d + 9];
        const n = view[d + 10];
        comps = [];
        let p = d + 11;
        for (let k = 0; k < n && p + 8 <= end; k++) {
          const objectId = (view[p] << 8) | view[p + 1];
          const cropped = view[p + 3] & 0x80;
          const x = (view[p + 4] << 8) | view[p + 5];
          const y = (view[p + 6] << 8) | view[p + 7];
          p += 8;
          let crop: Composition['crop'];
          if (cropped && p + 8 <= end) {
            crop = {
              x: (view[p] << 8) | view[p + 1],
              y: (view[p + 2] << 8) | view[p + 3],
              w: (view[p + 4] << 8) | view[p + 5],
              h: (view[p + 6] << 8) | view[p + 7],
            };
            p += 8;
          }
          comps.push({ objectId, x, y, crop });
        }
      } else if (type === 0x14) {
        // PDS
        const id = view[d];
        const pal = this.palettes.get(id) || { rgba: new Uint32Array(256) };
        for (let p = d + 2; p + 5 <= end; p += 5) {
          pal.rgba[view[p]] = ycbcrToRgba(view[p + 1], view[p + 2], view[p + 3], view[p + 4]);
        }
        this.palettes.set(id, pal);
      } else if (type === 0x15) {
        // ODS
        const id = (view[d] << 8) | view[d + 1];
        const seq = view[d + 3];
        if (seq & 0x80) {
          const len = (view[d + 4] << 16) | (view[d + 5] << 8) | view[d + 6];
          const w = (view[d + 7] << 8) | view[d + 8];
          const h = (view[d + 9] << 8) | view[d + 10];
          const obj: PgsObject = { width: w, height: h, rle: new Uint8Array(Math.max(0, len - 4)), filled: 0 };
          const chunk = view.subarray(d + 11, end);
          obj.rle.set(chunk.subarray(0, obj.rle.length));
          obj.filled = Math.min(chunk.length, obj.rle.length);
          this.objects.set(id, obj);
        } else {
          const obj = this.objects.get(id);
          if (obj) {
            const chunk = view.subarray(d + 4, end);
            const n = Math.min(chunk.length, obj.rle.length - obj.filled);
            obj.rle.set(chunk.subarray(0, n), obj.filled);
            obj.filled += n;
          }
        }
      } else if (type === 0x80) {
        // END：输出
        break;
      }
      i = d + size;
    }
    if (!comps) return null;
    const pal = this.palettes.get(paletteId)?.rgba;
    const bitmaps: PgsBitmap[] = [];
    for (const c of comps) {
      const obj = this.objects.get(c.objectId);
      if (!obj || !pal) continue;
      const img = decodeRle(obj.rle.subarray(0, obj.filled), obj.width, obj.height, pal);
      if (!img) continue;
      const canvas = document.createElement('canvas');
      const cx = c.crop ? c.crop.x : 0;
      const cy = c.crop ? c.crop.y : 0;
      canvas.width = c.crop ? c.crop.w : obj.width;
      canvas.height = c.crop ? c.crop.h : obj.height;
      canvas.getContext('2d')!.putImageData(img, -cx, -cy);
      bitmaps.push({ x: c.x, y: c.y, canvas });
    }
    return { width: this.width, height: this.height, bitmaps };
  }
}

/** 收集字幕显示集并在 <canvas> 上按播放时间绘制 */
export class PgsRenderer {
  private cues: PgsCue[] = [];
  private decoder = new PgsDecoder();
  private raf = 0;
  private shown: PgsCue | null | undefined;
  private lastW = 0;
  private lastH = 0;

  constructor(
    private video: HTMLVideoElement,
    private canvas: HTMLCanvasElement,
  ) {
    const loop = () => {
      this.draw();
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  /** 新的一段数据（例如跳转后重新读取）：解码状态要重置 */
  resetDecoder() {
    this.decoder.reset();
  }

  /** 加入一个字幕块（pts 秒，duration 可选） */
  push(pts: number, data: Uint8Array, duration?: number) {
    const r = this.decoder.decode(data);
    if (!r) return;
    // 同一时间点的显示集只保留一份（跳转后重复读取）
    let idx = this.cues.findIndex((c) => Math.abs(c.start - pts) < 0.002);
    if (idx >= 0) this.cues.splice(idx, 1);
    const cue: PgsCue = { start: pts, end: duration ? pts + duration : Infinity, width: r.width, height: r.height, bitmaps: r.bitmaps };
    idx = this.cues.findIndex((c) => c.start > pts);
    if (idx < 0) this.cues.push(cue);
    else this.cues.splice(idx, 0, cue);
    // 上一条在下一条开始时结束
    const at = this.cues.indexOf(cue);
    const prev = this.cues[at - 1];
    if (prev && prev.end > pts) prev.end = pts;
    const next = this.cues[at + 1];
    if (next && cue.end > next.start) cue.end = next.start;
    this.shown = undefined;
    this.prune(this.video.currentTime);
  }

  /** 丢掉已经远离播放位置的字幕，限制内存 */
  prune(t: number) {
    if (this.cues.length < 400) return;
    this.cues = this.cues.filter((c) => c.end > t - 120 && c.start < t + 600);
  }

  private current(t: number): PgsCue | null {
    // 二分查找最后一个 start <= t 的显示集
    let lo = 0;
    let hi = this.cues.length - 1;
    let found = -1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (this.cues[m].start <= t) {
        found = m;
        lo = m + 1;
      } else hi = m - 1;
    }
    if (found < 0) return null;
    const c = this.cues[found];
    return t < c.end && c.bitmaps.length ? c : null;
  }

  private draw() {
    const v = this.video;
    const cv = this.canvas;
    const cssW = cv.clientWidth;
    const cssH = cv.clientHeight;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const resized = Math.round(cssW * dpr) !== this.lastW || Math.round(cssH * dpr) !== this.lastH;
    const cue = this.current(v.currentTime);
    if (cue === this.shown && !resized) return;
    this.shown = cue;
    if (resized) {
      this.lastW = cv.width = Math.round(cssW * dpr);
      this.lastH = cv.height = Math.round(cssH * dpr);
    }
    const ctx = cv.getContext('2d')!;
    ctx.clearRect(0, 0, cv.width, cv.height);
    if (!cue || !cv.width) return;
    // 视频画面在元素中的实际区域（等比缩放、居中）
    const vw = v.videoWidth || cue.width;
    const vh = v.videoHeight || cue.height;
    const scale = Math.min(cv.width / vw, cv.height / vh);
    const dw = vw * scale;
    const dh = vh * scale;
    const ox = (cv.width - dw) / 2;
    const oy = (cv.height - dh) / 2;
    // 字幕坐标基于 PCS 的画面尺寸
    const sx = dw / cue.width;
    const sy = dh / cue.height;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    for (const b of cue.bitmaps) {
      ctx.drawImage(b.canvas, ox + b.x * sx, oy + b.y * sy, b.canvas.width * sx, b.canvas.height * sy);
    }
  }

  clear() {
    this.cues = [];
    this.decoder.reset();
    this.shown = undefined;
    const ctx = this.canvas.getContext('2d');
    ctx?.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.clear();
  }
}

export function isPgs(codec?: string) {
  const c = (codec || '').toLowerCase();
  return c === 'pgssub' || c === 'hdmv_pgs_subtitle' || c === 'pgs';
}
