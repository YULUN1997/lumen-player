// Matroska (MKV) 流式解析器：只做“拆封装”，不解码。
// 解析 EBML 头、Info、Tracks、Cues，并逐块输出音视频帧（时间单位：秒）。

export const ID = {
  EBML: 0x1a45dfa3,
  Segment: 0x18538067,
  SeekHead: 0x114d9b74,
  Seek: 0x4dbb,
  SeekID: 0x53ab,
  SeekPosition: 0x53ac,
  Info: 0x1549a966,
  TimecodeScale: 0x2ad7b1,
  Duration: 0x4489,
  Tracks: 0x1654ae6b,
  TrackEntry: 0xae,
  TrackNumber: 0xd7,
  TrackType: 0x83,
  CodecID: 0x86,
  CodecPrivate: 0x63a2,
  DefaultDuration: 0x23e383,
  Language: 0x22b59c,
  Name: 0x536e,
  Video: 0xe0,
  PixelWidth: 0xb0,
  PixelHeight: 0xba,
  Audio: 0xe1,
  SamplingFrequency: 0xb5,
  OutputSamplingFrequency: 0x78b5,
  Channels: 0x9f,
  BitDepth: 0x6264,
  ContentEncodings: 0x6d80,
  ContentEncoding: 0x6240,
  ContentCompression: 0x5034,
  ContentCompAlgo: 0x4254,
  ContentCompSettings: 0x4255,
  BlockAdditionMapping: 0x41e4,
  BlockAddIDType: 0x41e7,
  BlockAddIDExtraData: 0x41ed,
  CodecDelay: 0x56aa,
  Cluster: 0x1f43b675,
  Timecode: 0xe7,
  SimpleBlock: 0xa3,
  BlockGroup: 0xa0,
  Block: 0xa1,
  BlockDuration: 0x9b,
  ReferenceBlock: 0xfb,
  Cues: 0x1c53bb6b,
  CuePoint: 0xbb,
  CueTime: 0xb3,
  CueTrackPositions: 0xb7,
  CueTrack: 0xf7,
  CueClusterPosition: 0xf1,
  CueRelativePosition: 0xf0,
  CueDuration: 0xb2,
  Void: 0xec,
  CRC32: 0xbf,
} as const;

/** 带子元素的主元素（需要“进入”而不是跳过） */
const MASTER_IN_STREAM = new Set<number>([ID.Segment, ID.Cluster, ID.BlockGroup]);
/** 可能很大、流式解析时直接跳过数据的顶层元素 */
const UNKNOWN_SIZE = -1;

export interface MkvTrack {
  number: number;
  /** 在 Tracks 中的顺序（0 起），对应 Emby / ffprobe 的流序号 */
  order: number;
  type: 'video' | 'audio' | 'subtitle' | 'other';
  codecId: string;
  codecPrivate?: Uint8Array;
  defaultDuration?: number; // 秒
  language?: string;
  name?: string;
  width?: number;
  height?: number;
  sampleRate?: number;
  channels?: number;
  bitDepth?: number;
  /** 头压缩（Header Stripping）需要还原的字节 */
  strippedHeader?: Uint8Array;
  /** 不支持的内容编码（zlib 等） */
  unsupportedEncoding?: boolean;
  /** 数据经过 zlib 压缩（字幕轨常见；音视频轨不支持） */
  zlib?: boolean;
  /** 杜比视界配置：BlockAddIDType（'dvcC' / 'dvvC'）及数据 */
  doviType?: string;
  doviConfig?: Uint8Array;
}

export interface MkvInfo {
  timecodeScale: number; // 纳秒
  duration: number; // 秒
  segmentDataStart: number; // Segment 数据区在文件中的偏移
  tracks: MkvTrack[];
  cuesPosition?: number; // 文件绝对偏移
  firstClusterPosition?: number;
}

export interface CuePoint {
  time: number; // 秒
  position: number; // 文件绝对偏移
}

export interface MkvFrame {
  track: number;
  pts: number; // 秒
  keyframe: boolean;
  data: Uint8Array;
  duration?: number;
}

// ---------------- EBML 基础读取 ----------------

export function readVint(buf: Uint8Array, pos: number): { value: number; length: number } | null {
  if (pos >= buf.length) return null;
  const first = buf[pos];
  if (first === 0) return { value: NaN, length: 1 };
  let length = 1;
  let mask = 0x80;
  while (!(first & mask)) {
    mask >>= 1;
    length++;
  }
  if (pos + length > buf.length) return null;
  let value = first & (mask - 1);
  let allOnes = value === mask - 1;
  for (let i = 1; i < length; i++) {
    const b = buf[pos + i];
    if (b !== 0xff) allOnes = false;
    value = value * 256 + b;
  }
  return { value: allOnes ? UNKNOWN_SIZE : value, length };
}

export function readId(buf: Uint8Array, pos: number): { id: number; length: number } | null {
  if (pos >= buf.length) return null;
  const first = buf[pos];
  let length = 1;
  let mask = 0x80;
  while (length <= 4 && !(first & mask)) {
    mask >>= 1;
    length++;
  }
  if (length > 4 || pos + length > buf.length) return length > 4 ? { id: -1, length: 1 } : null;
  let id = 0;
  for (let i = 0; i < length; i++) id = id * 256 + buf[pos + i];
  return { id, length };
}

export interface ElementHeader {
  id: number;
  size: number; // -1 = 未知大小
  headerSize: number;
}

export function readElementHeader(buf: Uint8Array, pos: number): ElementHeader | null {
  const id = readId(buf, pos);
  if (!id) return null;
  const size = readVint(buf, pos + id.length);
  if (!size) return null;
  return { id: id.id, size: size.value, headerSize: id.length + size.length };
}

function readUint(buf: Uint8Array, pos: number, len: number): number {
  let v = 0;
  for (let i = 0; i < len; i++) v = v * 256 + buf[pos + i];
  return v;
}

function readFloat(buf: Uint8Array, pos: number, len: number): number {
  const dv = new DataView(buf.buffer, buf.byteOffset + pos, len);
  return len === 4 ? dv.getFloat32(0) : len === 8 ? dv.getFloat64(0) : 0;
}

function readString(buf: Uint8Array, pos: number, len: number): string {
  let s = '';
  for (let i = 0; i < len; i++) {
    const c = buf[pos + i];
    if (c === 0) break;
    s += String.fromCharCode(c);
  }
  return s;
}

function readUtf8(buf: Uint8Array, pos: number, len: number): string {
  try {
    return new TextDecoder().decode(buf.subarray(pos, pos + len)).replace(/\0+$/, '');
  } catch {
    return readString(buf, pos, len);
  }
}

/** 遍历一段完整数据中的子元素 */
function* children(buf: Uint8Array, start: number, end: number): Generator<{ id: number; dataStart: number; size: number }> {
  let pos = start;
  while (pos < end) {
    const h = readElementHeader(buf, pos);
    if (!h || h.id < 0) return;
    const size = h.size === UNKNOWN_SIZE ? end - pos - h.headerSize : h.size;
    yield { id: h.id, dataStart: pos + h.headerSize, size };
    pos += h.headerSize + size;
  }
}

// ---------------- 头部解析 ----------------

/**
 * 解析文件开头（需要包含 EBML 头、Segment 头、SeekHead、Info、Tracks）。
 * 如果数据不足，返回 { need: 需要的总字节数 }。
 */
export function parseHeader(buf: Uint8Array, fileOffset = 0): MkvInfo | { need: number } {
  let pos = 0;
  const ebml = readElementHeader(buf, pos);
  if (!ebml || ebml.id !== ID.EBML) throw new Error('NotMatroska');
  pos += ebml.headerSize + ebml.size;
  const seg = readElementHeader(buf, pos);
  if (!seg) return { need: pos + 64 };
  if (seg.id !== ID.Segment) throw new Error('NoSegment');
  const segmentDataStart = fileOffset + pos + seg.headerSize;
  pos += seg.headerSize;

  const info: MkvInfo = { timecodeScale: 1_000_000, duration: 0, segmentDataStart, tracks: [] };
  let gotInfo = false;
  let gotTracks = false;
  let tracksPos: number | undefined;
  let infoPos: number | undefined;

  while (pos < buf.length) {
    const h = readElementHeader(buf, pos);
    if (!h) {
      if (gotInfo && gotTracks) break; // 已经拿到需要的信息，剩下的交给 ClusterReader 跳过
      return { need: pos + 64 };
    }
    if (h.id === ID.Cluster) {
      info.firstClusterPosition = fileOffset + pos;
      break;
    }
    const dataStart = pos + h.headerSize;
    if (h.size === UNKNOWN_SIZE) throw new Error('UnknownSizeHeaderElement');
    const end = dataStart + h.size;
    const needsData = h.id === ID.SeekHead || h.id === ID.Info || h.id === ID.Tracks;
    if (needsData && end > buf.length) return { need: end + 64 };

    if (h.id === ID.SeekHead) {
      for (const seek of children(buf, dataStart, end)) {
        if (seek.id !== ID.Seek) continue;
        let sid = 0;
        let spos = -1;
        for (const c of children(buf, seek.dataStart, seek.dataStart + seek.size)) {
          if (c.id === ID.SeekID) sid = readUint(buf, c.dataStart, c.size);
          if (c.id === ID.SeekPosition) spos = readUint(buf, c.dataStart, c.size);
        }
        if (spos < 0) continue;
        const abs = segmentDataStart + spos;
        if (sid === ID.Cues) info.cuesPosition = abs;
        if (sid === ID.Tracks) tracksPos = abs;
        if (sid === ID.Info) infoPos = abs;
        if (sid === ID.Cluster && info.firstClusterPosition === undefined) info.firstClusterPosition = abs;
      }
    } else if (h.id === ID.Info) {
      parseInfo(buf, dataStart, end, info);
      gotInfo = true;
    } else if (h.id === ID.Tracks) {
      info.tracks = parseTracks(buf, dataStart, end);
      gotTracks = true;
    } else if (h.id === ID.Cues && info.cuesPosition === undefined) {
      info.cuesPosition = fileOffset + pos;
    }
    pos = end;
    if (gotInfo && gotTracks && info.firstClusterPosition !== undefined) break;
  }

  if (!gotTracks || !gotInfo) {
    // Info / Tracks 不在开头（极少见），按 SeekHead 指示的位置读取
    const target = Math.max(tracksPos ?? 0, infoPos ?? 0) - fileOffset;
    if (target > 0 && target + 4096 > buf.length) return { need: target + 256 * 1024 };
    if (!gotTracks && tracksPos !== undefined) {
      const p = tracksPos - fileOffset;
      const h = readElementHeader(buf, p);
      if (!h) return { need: p + 64 };
      if (p + h.headerSize + h.size > buf.length) return { need: p + h.headerSize + h.size + 64 };
      info.tracks = parseTracks(buf, p + h.headerSize, p + h.headerSize + h.size);
      gotTracks = true;
    }
    if (!gotInfo && infoPos !== undefined) {
      const p = infoPos - fileOffset;
      const h = readElementHeader(buf, p);
      if (!h) return { need: p + 64 };
      if (p + h.headerSize + h.size > buf.length) return { need: p + h.headerSize + h.size + 64 };
      parseInfo(buf, p + h.headerSize, p + h.headerSize + h.size, info);
      gotInfo = true;
    }
    if (!gotTracks) {
      if (pos >= buf.length) return { need: buf.length * 2 };
      throw new Error('NoTracks');
    }
  }
  if (info.firstClusterPosition === undefined) info.firstClusterPosition = fileOffset + pos;
  return info;
}

function parseInfo(buf: Uint8Array, start: number, end: number, info: MkvInfo) {
  let rawDuration = 0;
  for (const c of children(buf, start, end)) {
    if (c.id === ID.TimecodeScale) info.timecodeScale = readUint(buf, c.dataStart, c.size);
    if (c.id === ID.Duration) rawDuration = readFloat(buf, c.dataStart, c.size);
  }
  info.duration = (rawDuration * info.timecodeScale) / 1e9;
}

function parseTracks(buf: Uint8Array, start: number, end: number): MkvTrack[] {
  const tracks: MkvTrack[] = [];
  let order = 0;
  for (const te of children(buf, start, end)) {
    if (te.id !== ID.TrackEntry) continue;
    const t: MkvTrack = { number: 0, order: order++, type: 'other', codecId: '' };
    for (const c of children(buf, te.dataStart, te.dataStart + te.size)) {
      switch (c.id) {
        case ID.TrackNumber:
          t.number = readUint(buf, c.dataStart, c.size);
          break;
        case ID.TrackType: {
          const v = readUint(buf, c.dataStart, c.size);
          t.type = v === 1 ? 'video' : v === 2 ? 'audio' : v === 17 ? 'subtitle' : 'other';
          break;
        }
        case ID.CodecID:
          t.codecId = readString(buf, c.dataStart, c.size);
          break;
        case ID.CodecPrivate:
          t.codecPrivate = buf.slice(c.dataStart, c.dataStart + c.size);
          break;
        case ID.DefaultDuration:
          t.defaultDuration = readUint(buf, c.dataStart, c.size) / 1e9;
          break;
        case ID.Language:
          t.language = readString(buf, c.dataStart, c.size);
          break;
        case ID.Name:
          t.name = readUtf8(buf, c.dataStart, c.size);
          break;
        case ID.Video:
          for (const v of children(buf, c.dataStart, c.dataStart + c.size)) {
            if (v.id === ID.PixelWidth) t.width = readUint(buf, v.dataStart, v.size);
            if (v.id === ID.PixelHeight) t.height = readUint(buf, v.dataStart, v.size);
          }
          break;
        case ID.Audio:
          for (const a of children(buf, c.dataStart, c.dataStart + c.size)) {
            if (a.id === ID.SamplingFrequency) t.sampleRate = readFloat(buf, a.dataStart, a.size);
            if (a.id === ID.OutputSamplingFrequency) t.sampleRate = readFloat(buf, a.dataStart, a.size);
            if (a.id === ID.Channels) t.channels = readUint(buf, a.dataStart, a.size);
            if (a.id === ID.BitDepth) t.bitDepth = readUint(buf, a.dataStart, a.size);
          }
          break;
        case ID.ContentEncodings:
          for (const enc of children(buf, c.dataStart, c.dataStart + c.size)) {
            if (enc.id !== ID.ContentEncoding) continue;
            for (const comp of children(buf, enc.dataStart, enc.dataStart + enc.size)) {
              if (comp.id !== ID.ContentCompression) continue;
              let algo = 0;
              let settings: Uint8Array | undefined;
              for (const x of children(buf, comp.dataStart, comp.dataStart + comp.size)) {
                if (x.id === ID.ContentCompAlgo) algo = readUint(buf, x.dataStart, x.size);
                if (x.id === ID.ContentCompSettings) settings = buf.slice(x.dataStart, x.dataStart + x.size);
              }
              if (algo === 3 && settings) t.strippedHeader = settings;
              else {
                if (algo === 0) t.zlib = true;
                t.unsupportedEncoding = true;
              }
            }
          }
          break;
        case ID.BlockAdditionMapping: {
          let type = '';
          let data: Uint8Array | undefined;
          for (const x of children(buf, c.dataStart, c.dataStart + c.size)) {
            if (x.id === ID.BlockAddIDType) {
              const v = readUint(buf, x.dataStart, x.size);
              type = String.fromCharCode((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
            }
            if (x.id === ID.BlockAddIDExtraData) data = buf.slice(x.dataStart, x.dataStart + x.size);
          }
          if ((type === 'dvcC' || type === 'dvvC') && data) {
            t.doviType = type;
            t.doviConfig = data;
          }
          break;
        }
      }
    }
    tracks.push(t);
  }
  return tracks;
}

/** 解析 Cues（需要完整的 Cues 元素数据），只保留指定轨道（通常是视频）的索引 */
export function parseCues(buf: Uint8Array, info: MkvInfo, videoTrack?: number): CuePoint[] {
  const h = readElementHeader(buf, 0);
  if (!h || h.id !== ID.Cues) return [];
  const end = Math.min(buf.length, h.headerSize + (h.size === UNKNOWN_SIZE ? buf.length : h.size));
  const out: CuePoint[] = [];
  for (const cp of children(buf, h.headerSize, end)) {
    if (cp.id !== ID.CuePoint) continue;
    let time = -1;
    for (const c of children(buf, cp.dataStart, cp.dataStart + cp.size)) {
      if (c.id === ID.CueTime) time = readUint(buf, c.dataStart, c.size);
      if (c.id === ID.CueTrackPositions && time >= 0) {
        let track = 0;
        let pos = -1;
        for (const x of children(buf, c.dataStart, c.dataStart + c.size)) {
          if (x.id === ID.CueTrack) track = readUint(buf, x.dataStart, x.size);
          if (x.id === ID.CueClusterPosition) pos = readUint(buf, x.dataStart, x.size);
        }
        if (pos >= 0 && (videoTrack === undefined || track === videoTrack)) {
          out.push({ time: (time * info.timecodeScale) / 1e9, position: info.segmentDataStart + pos });
        }
      }
    }
  }
  out.sort((a, b) => a.time - b.time);
  // 去重（同一个 Cluster 可能出现多次）
  return out.filter((c, i) => i === 0 || c.position !== out[i - 1].position);
}

/** 字幕轨的索引项：可以直接按位置读取某一条字幕（跳转后补上已经开始显示的那条） */
export interface TrackCue {
  track: number;
  time: number; // 秒
  /** Cluster 的文件绝对偏移 */
  cluster: number;
  /** 块相对于 Cluster 数据开头的偏移 */
  rel?: number;
  duration?: number; // 秒
}

export function parseTrackCues(buf: Uint8Array, info: MkvInfo, tracks: Set<number>): TrackCue[] {
  const h = readElementHeader(buf, 0);
  if (!h || h.id !== ID.Cues) return [];
  const end = Math.min(buf.length, h.headerSize + (h.size === UNKNOWN_SIZE ? buf.length : h.size));
  const scale = info.timecodeScale / 1e9;
  const out: TrackCue[] = [];
  for (const cp of children(buf, h.headerSize, end)) {
    if (cp.id !== ID.CuePoint) continue;
    let time = -1;
    for (const c of children(buf, cp.dataStart, cp.dataStart + cp.size)) {
      if (c.id === ID.CueTime) time = readUint(buf, c.dataStart, c.size);
      if (c.id === ID.CueTrackPositions && time >= 0) {
        const e: TrackCue = { track: 0, time: time * scale, cluster: -1 };
        for (const x of children(buf, c.dataStart, c.dataStart + c.size)) {
          if (x.id === ID.CueTrack) e.track = readUint(buf, x.dataStart, x.size);
          if (x.id === ID.CueClusterPosition) e.cluster = info.segmentDataStart + readUint(buf, x.dataStart, x.size);
          if (x.id === ID.CueRelativePosition) e.rel = readUint(buf, x.dataStart, x.size);
          if (x.id === ID.CueDuration) e.duration = readUint(buf, x.dataStart, x.size) * scale;
        }
        if (e.cluster >= 0 && tracks.has(e.track)) out.push(e);
      }
    }
  }
  return out.sort((a, b) => a.time - b.time);
}

/**
 * 解析单独读取的一个块元素（BlockGroup 或 SimpleBlock，位于 data 开头），返回轨道号、数据和时长。
 * 时间直接用索引里的 CueTime。
 */
export function parseLoneBlock(data: Uint8Array, info: MkvInfo): { track: number; data: Uint8Array; duration?: number } | null {
  const h = readElementHeader(data, 0);
  if (!h || h.size === UNKNOWN_SIZE) return null;
  const endPos = Math.min(data.length, h.headerSize + h.size);
  let block: Uint8Array | null = null;
  let duration: number | undefined;
  if (h.id === ID.SimpleBlock) block = data.subarray(h.headerSize, endPos);
  else if (h.id === ID.BlockGroup) {
    for (const c of children(data, h.headerSize, endPos)) {
      if (c.id === ID.Block) block = data.subarray(c.dataStart, c.dataStart + c.size);
      if (c.id === ID.BlockDuration) duration = (readUint(data, c.dataStart, c.size) * info.timecodeScale) / 1e9;
    }
  }
  if (!block) return null;
  const tn = readVint(block, 0);
  if (!tn) return null;
  const flags = block[tn.length + 2];
  if ((flags >> 1) & 3) return null; // 字幕块不会使用 lacing
  const track = info.tracks.find((t) => t.number === tn.value);
  let payload = block.slice(tn.length + 3);
  if (track?.strippedHeader) {
    const o = new Uint8Array(track.strippedHeader.length + payload.length);
    o.set(track.strippedHeader);
    o.set(payload, track.strippedHeader.length);
    payload = o;
  }
  return { track: tn.value, data: payload, duration };
}

// ---------------- 流式 Cluster 解析 ----------------

/**
 * 增量解析 Cluster 数据：不断 push 字节，取出完整的帧。
 * 解析是“扁平”的：进入 Segment / Cluster / BlockGroup，跳过其它元素。
 */
export class ClusterReader {
  private buf = new Uint8Array(0);
  /** buf[0] 对应的文件偏移 */
  private bufOffset = 0;
  private skipRemaining = 0;
  private clusterTimecode = 0;
  private group: { block?: Uint8Array; hasRef: boolean; duration?: number } | null = null;
  private groupEnd = -1;
  private tracks = new Map<number, MkvTrack>();

  constructor(
    private info: MkvInfo,
    startOffset: number,
    private wanted: Set<number>,
    /** 起点不一定在 Cluster 边界上（按码率估算的位置）：先找到下一个 Cluster 再开始解析 */
    private resync = false,
  ) {
    this.bufOffset = startOffset;
    for (const t of info.tracks) this.tracks.set(t.number, t);
  }

  /** 当前已消费到的文件位置 */
  get position() {
    return this.bufOffset;
  }

  push(chunk: Uint8Array): MkvFrame[] {
    if (this.skipRemaining > 0) {
      const n = Math.min(this.skipRemaining, chunk.length);
      this.skipRemaining -= n;
      this.bufOffset += n;
      chunk = chunk.subarray(n);
    }
    if (this.buf.length) {
      const merged = new Uint8Array(this.buf.length + chunk.length);
      merged.set(this.buf);
      merged.set(chunk, this.buf.length);
      this.buf = merged;
    } else {
      this.buf = chunk.slice();
    }
    const frames: MkvFrame[] = [];
    let pos = 0;
    const buf = this.buf;
    if (this.resync) {
      const at = findValidCluster(buf, 0);
      if (at < 0) {
        const keep = Math.min(buf.length, 16);
        this.bufOffset += buf.length - keep;
        this.buf = buf.slice(buf.length - keep);
        return frames;
      }
      this.resync = false;
      pos = at;
    }
    while (pos < buf.length) {
      // BlockGroup 结束
      if (this.group && this.bufOffset + pos >= this.groupEnd) this.finishGroup(frames);
      const h = readElementHeader(buf, pos);
      if (!h) break;
      if (h.id < 0) {
        // 数据损坏：向后寻找下一个 Cluster
        const next = findCluster(buf, pos + 1);
        if (next < 0) {
          pos = Math.max(pos, buf.length - 3);
          break;
        }
        pos = next;
        continue;
      }
      if (MASTER_IN_STREAM.has(h.id)) {
        if (h.id === ID.BlockGroup) {
          this.group = { hasRef: false };
          this.groupEnd = h.size === UNKNOWN_SIZE ? Infinity : this.bufOffset + pos + h.headerSize + h.size;
        }
        pos += h.headerSize;
        continue;
      }
      const total = h.headerSize + (h.size === UNKNOWN_SIZE ? 0 : h.size);
      const isFrameData = h.id === ID.SimpleBlock || h.id === ID.Block || h.id === ID.Timecode || h.id === ID.BlockDuration || h.id === ID.ReferenceBlock;
      if (!isFrameData) {
        // 跳过（Cues、Tags、Void、Attachments 等），可能跨越多个数据块
        if (pos + total > buf.length) {
          this.skipRemaining = pos + total - buf.length;
          pos = buf.length;
          break;
        }
        pos += total;
        continue;
      }
      if (pos + total > buf.length) break; // 等待更多数据
      const d = pos + h.headerSize;
      if (h.id === ID.Timecode) {
        this.clusterTimecode = readUint(buf, d, h.size);
      } else if (h.id === ID.SimpleBlock) {
        this.parseBlock(buf.subarray(d, d + h.size), true, undefined, frames);
      } else if (h.id === ID.Block && this.group) {
        this.group.block = buf.slice(d, d + h.size);
      } else if (h.id === ID.ReferenceBlock && this.group) {
        this.group.hasRef = true;
      } else if (h.id === ID.BlockDuration && this.group) {
        this.group.duration = readUint(buf, d, h.size);
      }
      pos += total;
    }
    if (this.group && this.bufOffset + pos >= this.groupEnd) this.finishGroup(frames);
    this.buf = buf.slice(pos);
    this.bufOffset += pos;
    return frames;
  }

  private finishGroup(frames: MkvFrame[]) {
    const g = this.group;
    this.group = null;
    this.groupEnd = -1;
    if (g?.block) this.parseBlock(g.block, !g.hasRef, g.duration, frames, true);
  }

  private parseBlock(b: Uint8Array, keyHint: boolean, durationTc: number | undefined, frames: MkvFrame[], fromGroup = false) {
    const tn = readVint(b, 0);
    if (!tn) return;
    const trackNum = tn.value;
    if (!this.wanted.has(trackNum)) return;
    const track = this.tracks.get(trackNum);
    if (!track) return;
    let p = tn.length;
    const rel = (b[p] << 24) >> 16 | b[p + 1]; // 有符号 16 位
    p += 2;
    const flags = b[p++];
    const keyframe = fromGroup ? keyHint : !!(flags & 0x80);
    const lacing = (flags >> 1) & 3;
    const scale = this.info.timecodeScale / 1e9;
    const pts = (this.clusterTimecode + rel) * scale;
    const duration = durationTc !== undefined ? durationTc * scale : undefined;

    const fix = (data: Uint8Array) => {
      if (!track.strippedHeader) return data;
      const out = new Uint8Array(track.strippedHeader.length + data.length);
      out.set(track.strippedHeader);
      out.set(data, track.strippedHeader.length);
      return out;
    };

    if (lacing === 0) {
      frames.push({ track: trackNum, pts, keyframe, data: fix(b.slice(p)), duration });
      return;
    }
    const count = b[p++] + 1;
    const sizes: number[] = [];
    if (lacing === 1) {
      // Xiph
      for (let i = 0; i < count - 1; i++) {
        let s = 0;
        let v: number;
        do {
          v = b[p++];
          s += v;
        } while (v === 255);
        sizes.push(s);
      }
    } else if (lacing === 3) {
      // EBML
      const first = readVint(b, p)!;
      p += first.length;
      sizes.push(first.value);
      let prev = first.value;
      for (let i = 1; i < count - 1; i++) {
        const v = readVint(b, p)!;
        p += v.length;
        const bias = Math.pow(2, 7 * v.length - 1) - 1;
        prev = prev + (v.value - bias);
        sizes.push(prev);
      }
    }
    const remaining = b.length - p;
    if (lacing === 2) {
      const each = remaining / count;
      for (let i = 0; i < count - 1; i++) sizes.push(each);
    }
    const used = sizes.reduce((a, s) => a + s, 0);
    sizes.push(remaining - used);
    const frameDur = duration !== undefined ? duration / count : track.defaultDuration;
    let off = p;
    sizes.forEach((s, i) => {
      frames.push({
        track: trackNum,
        pts: pts + (frameDur ? frameDur * i : 0),
        keyframe: keyframe && i === 0 ? true : keyframe,
        data: fix(b.slice(off, off + s)),
        duration: frameDur,
      });
      off += s;
    });
  }
}

/** 找一个可信的 Cluster：ID 之后是合法的大小，再之后是 Timecode(0xE7) 或 CRC-32(0xBF) */
function findValidCluster(buf: Uint8Array, from: number): number {
  for (let i = findCluster(buf, from); i >= 0; i = findCluster(buf, i + 1)) {
    const size = readVint(buf, i + 4);
    if (!size) return -1; // 数据不够，等下一块
    const next = buf[i + 4 + size.length];
    if (next === undefined) return -1;
    if (next === 0xe7 || next === 0xbf) return i;
  }
  return -1;
}

function findCluster(buf: Uint8Array, from: number): number {
  for (let i = from; i + 3 < buf.length; i++) {
    if (buf[i] === 0x1f && buf[i + 1] === 0x43 && buf[i + 2] === 0xb6 && buf[i + 3] === 0x75) return i;
  }
  return -1;
}
