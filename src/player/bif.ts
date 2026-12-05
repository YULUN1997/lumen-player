// Emby 进度条缩略图（BIF 格式）解析：/Videos/{id}/index.bif

export interface BifIndex {
  times: number[]; // 秒
  offsets: number[];
  buffer: ArrayBuffer;
}

export function parseBif(buffer: ArrayBuffer): BifIndex | null {
  const view = new DataView(buffer);
  const magic = [0x89, 0x42, 0x49, 0x46, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < 8; i++) if (view.getUint8(i) !== magic[i]) return null;
  const count = view.getUint32(12, true);
  let multiplier = view.getUint32(16, true);
  if (!multiplier) multiplier = 1000;
  const times: number[] = [];
  const offsets: number[] = [];
  for (let i = 0; i <= count; i++) {
    const p = 64 + i * 8;
    if (p + 8 > buffer.byteLength) break;
    const ts = view.getUint32(p, true);
    const off = view.getUint32(p + 4, true);
    times.push(ts === 0xffffffff ? Infinity : (ts * multiplier) / 1000);
    offsets.push(off);
  }
  return times.length > 1 ? { times, offsets, buffer } : null;
}

const urlCache = new WeakMap<BifIndex, Map<number, string>>();

/** 取得某个时间点的缩略图 blob URL */
export function bifImageAt(bif: BifIndex, seconds: number): string | null {
  const { times, offsets, buffer } = bif;
  let lo = 0;
  let hi = times.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (times[mid] <= seconds) lo = mid;
    else hi = mid - 1;
  }
  let cache = urlCache.get(bif);
  if (!cache) urlCache.set(bif, (cache = new Map()));
  const hit = cache.get(lo);
  if (hit) return hit;
  const start = offsets[lo];
  const end = offsets[lo + 1];
  if (!(end > start)) return null;
  const url = URL.createObjectURL(new Blob([buffer.slice(start, end)], { type: 'image/jpeg' }));
  cache.set(lo, url);
  return url;
}

export function releaseBif(bif: BifIndex | null) {
  if (!bif) return;
  urlCache.get(bif)?.forEach((u) => URL.revokeObjectURL(u));
  urlCache.delete(bif);
}
