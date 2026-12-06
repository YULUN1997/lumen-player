// fMP4（分片 MP4）打包：生成初始化段（ftyp+moov）和媒体段（moof+mdat）。
// 只重新封装，不改动音视频数据本身。

import type { MkvTrack } from './matroska';

// ---------------- 盒子工具 ----------------

type Part = Uint8Array | number[];

function concat(parts: Part[]): Uint8Array {
  let len = 0;
  for (const p of parts) len += p.length;
  const out = new Uint8Array(len);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function box(type: string, ...payload: Part[]): Uint8Array {
  const body = concat(payload);
  const out = new Uint8Array(8 + body.length);
  const size = out.length;
  out[0] = (size >>> 24) & 255;
  out[1] = (size >>> 16) & 255;
  out[2] = (size >>> 8) & 255;
  out[3] = size & 255;
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  return out;
}

function fullBox(type: string, version: number, flags: number, ...payload: Part[]) {
  return box(type, [version, (flags >>> 16) & 255, (flags >>> 8) & 255, flags & 255], ...payload);
}

const u8 = (v: number) => [v & 255];
const u16 = (v: number) => [(v >>> 8) & 255, v & 255];
const u32 = (v: number) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
const i32 = (v: number) => u32(v < 0 ? v + 0x100000000 : v);
const u64 = (v: number) => {
  const hi = Math.floor(v / 0x100000000);
  return [...u32(hi), ...u32(v - hi * 0x100000000)];
};
const zeros = (n: number) => new Array(n).fill(0);
const MATRIX = [...u32(0x10000), ...u32(0), ...u32(0), ...u32(0), ...u32(0x10000), ...u32(0), ...u32(0), ...u32(0), ...u32(0x40000000)];

// ---------------- 位读取 ----------------

class Bits {
  private pos = 0;
  constructor(private b: Uint8Array) {}
  read(n: number): number {
    let v = 0;
    for (let i = 0; i < n; i++) {
      const byte = this.b[this.pos >> 3] ?? 0;
      v = v * 2 + ((byte >> (7 - (this.pos & 7))) & 1);
      this.pos++;
    }
    return v;
  }
  skip(n: number) {
    this.pos += n;
  }
}

// ---------------- 轨道描述 ----------------

export interface Mp4Track {
  id: number;
  kind: 'video' | 'audio';
  timescale: number;
  /** MSE 使用的 codecs 字符串 */
  codec: string;
  /** stsd 中的样本描述 */
  sampleEntry: Uint8Array;
  /** 每个音频帧的固定时长（秒），视频为空 */
  frameDuration?: number;
  /** HEVC/AVC 的 NAL 长度字段大小 */
  nalLengthSize?: number;
  width?: number;
  height?: number;
  label: string;
}

export class UnsupportedCodecError extends Error {}

function hex2(v: number) {
  return v.toString(16).padStart(2, '0');
}

function reverseBits32(v: number) {
  let r = 0;
  for (let i = 0; i < 32; i++) {
    r = r * 2 + (v & 1);
    v >>>= 1;
  }
  return r >>> 0;
}

function visualEntry(type: string, w: number, h: number, ...extra: Uint8Array[]) {
  const name = zeros(32);
  return box(
    type,
    zeros(6),
    u16(1), // data_reference_index
    zeros(16),
    u16(w),
    u16(h),
    u32(0x00480000),
    u32(0x00480000),
    u32(0),
    u16(1),
    name,
    u16(0x18),
    u16(0xffff),
    ...extra,
  );
}

function audioEntry(type: string, channels: number, sampleRate: number, ...extra: Uint8Array[]) {
  return box(type, zeros(6), u16(1), zeros(8), u16(channels), u16(16), zeros(4), u32(Math.round(sampleRate) * 65536 >>> 0), ...extra);
}

/** 从 MKV 轨道生成 MP4 轨道描述；不支持的编码抛出 UnsupportedCodecError */
export function makeTrack(t: MkvTrack, id: number, firstFrame?: Uint8Array): Mp4Track {
  const cid = t.codecId;
  if (t.unsupportedEncoding) throw new UnsupportedCodecError('ContentEncoding');

  if (cid === 'V_MPEGH/ISO/HEVC') {
    const c = t.codecPrivate;
    if (!c || c.length < 23) throw new UnsupportedCodecError('hvcC');
    const space = c[1] >> 6;
    const tier = (c[1] >> 5) & 1;
    const profile = c[1] & 31;
    const compat = ((c[2] << 24) | (c[3] << 16) | (c[4] << 8) | c[5]) >>> 0;
    const constraints = Array.from(c.subarray(6, 12));
    while (constraints.length && constraints[constraints.length - 1] === 0) constraints.pop();
    const level = c[12];
    const hvcString =
      `hvc1.${['', 'A', 'B', 'C'][space]}${profile}.${reverseBits32(compat).toString(16)}.${tier ? 'H' : 'L'}${level}` +
      (constraints.length ? '.' + constraints.map((b) => b.toString(16).toUpperCase()).join('.') : '');
    const hvcC = box('hvcC', c);
    const w = t.width || 1920;
    const h = t.height || 1080;

    // 杜比视界
    if (t.doviConfig && t.doviConfig.length >= 4) {
      const d = t.doviConfig;
      const dvProfile = d[2] >> 1;
      const dvLevel = ((d[2] & 1) << 5) | (d[3] >> 3);
      const doviBox = box(dvProfile > 7 ? 'dvvC' : 'dvcC', d);
      if (dvProfile === 5) {
        // Profile 5 只有杜比视界层，必须用 dvh1
        return {
          id, kind: 'video', timescale: 90000, codec: `dvh1.${hex2(dvProfile)}.${hex2(dvLevel)}`,
          sampleEntry: visualEntry('dvh1', w, h, hvcC, doviBox), nalLengthSize: (c[21] & 3) + 1, width: w, height: h,
          label: `Dolby Vision P${dvProfile}`,
        };
      }
      if (dvProfile === 8) {
        // Profile 8：基础层兼容 HDR10/SDR，用 hvc1 + dvvC，播放器不支持杜比视界时回退
        return {
          id, kind: 'video', timescale: 90000, codec: hvcString, sampleEntry: visualEntry('hvc1', w, h, hvcC, doviBox),
          nalLengthSize: (c[21] & 3) + 1, width: w, height: h, label: `Dolby Vision P8 (HDR10 兼容)`,
        };
      }
      // Profile 7（蓝光原盘双层）：只播放基础层 HDR10
    }
    return {
      id, kind: 'video', timescale: 90000, codec: hvcString, sampleEntry: visualEntry('hvc1', w, h, hvcC),
      nalLengthSize: (c[21] & 3) + 1, width: w, height: h, label: 'HEVC',
    };
  }

  if (cid === 'V_MPEG4/ISO/AVC') {
    const c = t.codecPrivate;
    if (!c || c.length < 7) throw new UnsupportedCodecError('avcC');
    const w = t.width || 1920;
    const h = t.height || 1080;
    return {
      id, kind: 'video', timescale: 90000, codec: `avc1.${hex2(c[1])}${hex2(c[2])}${hex2(c[3])}`,
      sampleEntry: visualEntry('avc1', w, h, box('avcC', c)), nalLengthSize: (c[4] & 3) + 1, width: w, height: h, label: 'H.264',
    };
  }

  if (cid === 'A_AAC' || cid.startsWith('A_AAC/')) {
    let asc = t.codecPrivate;
    const sr = t.sampleRate || 48000;
    const ch = t.channels || 2;
    if (!asc || asc.length < 2) asc = buildAsc(cid, sr, ch);
    const aot = asc[0] >> 3;
    const esds = fullBox(
      'esds', 0, 0,
      [0x03, 23 + asc.length, 0, 0, 0],
      [0x04, 15 + asc.length, 0x40, 0x15, 0, 0, 0, ...u32(0), ...u32(0)],
      [0x05, asc.length], asc,
      [0x06, 1, 0x02],
    );
    return {
      id, kind: 'audio', timescale: Math.round(sr), codec: `mp4a.40.${aot || 2}`, sampleEntry: audioEntry('mp4a', ch, sr, esds),
      frameDuration: 1024 / sr, label: 'AAC',
    };
  }

  if (cid === 'A_AC3') {
    if (!firstFrame) throw new UnsupportedCodecError('need-frame');
    const p = parseAc3(firstFrame);
    const dac3 = box('dac3', packBits([[p.fscod, 2], [p.bsid, 5], [p.bsmod, 3], [p.acmod, 3], [p.lfeon, 1], [p.frmsizecod >> 1, 5], [0, 5]]));
    const sr = [48000, 44100, 32000][p.fscod] || 48000;
    return {
      id, kind: 'audio', timescale: sr, codec: 'ac-3', sampleEntry: audioEntry('ac-3', channelsOf(p.acmod, p.lfeon), sr, dac3),
      frameDuration: 1536 / sr, label: 'AC3',
    };
  }

  if (cid === 'A_EAC3') {
    if (!firstFrame) throw new UnsupportedCodecError('need-frame');
    const p = parseEac3(firstFrame);
    const sr = p.sampleRate;
    const fields: [number, number][] = [
      [Math.min(8191, Math.round(p.dataRate)), 13],
      [0, 3], // num_ind_sub - 1
      [p.fscod, 2],
      [p.bsid, 5],
      [0, 1],
      [0, 1], // asvc
      [p.bsmod, 3],
      [p.acmod, 3],
      [p.lfeon, 1],
      [0, 3],
      [p.numDepSub, 4],
    ];
    if (p.numDepSub > 0) fields.push([p.chanLoc, 9]);
    else fields.push([0, 1]);
    // Atmos(JOC) 元数据在码流里，解码器会自行识别；不写 dec3 扩展字段，避免误判
    const dec3 = box('dec3', packBits(fields));
    return {
      id, kind: 'audio', timescale: sr, codec: 'ec-3', sampleEntry: audioEntry('ec-3', channelsOf(p.acmod, p.lfeon), sr, dec3),
      frameDuration: (p.blocks * 256) / sr, label: p.atmos ? 'EAC3 Atmos' : 'EAC3',
    };
  }

  throw new UnsupportedCodecError(cid);
}

function buildAsc(cid: string, sr: number, ch: number): Uint8Array {
  const rates = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
  let idx = rates.indexOf(Math.round(sr));
  if (idx < 0) idx = 3;
  const aot = /HE|SBR/.test(cid) ? 5 : /LTP/.test(cid) ? 4 : /SSR/.test(cid) ? 3 : /MAIN/.test(cid) ? 1 : 2;
  return new Uint8Array([(aot << 3) | (idx >> 1), ((idx & 1) << 7) | (ch << 3)]);
}

function packBits(fields: [number, number][]): Uint8Array {
  const total = fields.reduce((a, [, n]) => a + n, 0);
  const out = new Uint8Array(Math.ceil(total / 8));
  let pos = 0;
  for (const [v, n] of fields) {
    for (let i = n - 1; i >= 0; i--) {
      if (Math.floor(v / Math.pow(2, i)) & 1) out[pos >> 3] |= 0x80 >> (pos & 7);
      pos++;
    }
  }
  return out;
}

function channelsOf(acmod: number, lfe: number) {
  return [2, 1, 2, 3, 3, 4, 4, 5][acmod] + lfe;
}

function findSync(b: Uint8Array): number {
  for (let i = 0; i + 1 < b.length; i++) if (b[i] === 0x0b && b[i + 1] === 0x77) return i;
  throw new UnsupportedCodecError('no-syncword');
}

function parseAc3(frame: Uint8Array) {
  const s = findSync(frame);
  const r = new Bits(frame.subarray(s + 2));
  r.skip(16); // crc1
  const fscod = r.read(2);
  const frmsizecod = r.read(6);
  const bsid = r.read(5);
  const bsmod = r.read(3);
  const acmod = r.read(3);
  if ((acmod & 1) && acmod !== 1) r.skip(2);
  if (acmod & 4) r.skip(2);
  if (acmod === 2) r.skip(2);
  const lfeon = r.read(1);
  return { fscod, frmsizecod, bsid, bsmod, acmod, lfeon };
}

function parseEac3(frame: Uint8Array) {
  let off = findSync(frame);
  const first = parseEac3Header(frame.subarray(off));
  // 统计附属子流（7.1 等）与 Atmos 标志
  let numDepSub = 0;
  let chanLoc = 0;
  let bytes = 0;
  let frames = 0;
  let atmos = first.atmos;
  while (off + 6 < frame.length && frame[off] === 0x0b && frame[off + 1] === 0x77) {
    const h = parseEac3Header(frame.subarray(off));
    if (h.strmtyp === 1) {
      numDepSub++;
      chanLoc |= h.chanLoc;
    } else frames++;
    atmos = atmos || h.atmos;
    bytes += h.frameSize;
    off += h.frameSize;
    if (h.frameSize <= 0) break;
  }
  const frameDur = (first.blocks * 256) / first.sampleRate;
  const dataRate = frames ? (bytes * 8) / (frames * frameDur) / 1000 : 640;
  return { ...first, numDepSub, chanLoc, dataRate, atmos };
}

function parseEac3Header(b: Uint8Array) {
  const r = new Bits(b.subarray(2));
  const strmtyp = r.read(2);
  r.skip(3); // substreamid
  const frmsiz = r.read(11);
  const fscod = r.read(2);
  let blocks = 6;
  let sampleRate = [48000, 44100, 32000][fscod];
  if (fscod === 3) {
    const fscod2 = r.read(2);
    sampleRate = [24000, 22050, 16000][fscod2] || 48000;
  } else {
    blocks = [1, 2, 3, 6][r.read(2)];
  }
  const acmod = r.read(3);
  const lfeon = r.read(1);
  const bsid = r.read(5);
  // dialnorm / compr
  r.skip(5);
  if (r.read(1)) r.skip(8);
  if (acmod === 0) {
    r.skip(5);
    if (r.read(1)) r.skip(8);
  }
  let chanLoc = 0;
  if (strmtyp === 1 && r.read(1)) {
    const chanmap = r.read(16);
    // dec3 的 chan_loc 取 chanmap 的高 9 位（去掉 L/C/R 等基本声道）
    chanLoc = (chanmap >> 5) & 0x1ff;
  }
  // 完整解析 mixmdat 等字段很繁琐；Atmos(JOC) 通过简单启发式判断：比特率高且 5.1 的 EAC3 流中含有 EMDF 同步字
  let atmos = false;
  for (let i = 0; i + 1 < Math.min(b.length, (frmsiz + 1) * 2); i++) {
    if (b[i] === 0x58 && b[i + 1] === 0x38) {
      atmos = true; // EMDF syncword 0x5838
      break;
    }
  }
  return { strmtyp, frameSize: (frmsiz + 1) * 2, fscod: fscod === 3 ? 0 : fscod, sampleRate, blocks, acmod, lfeon, bsid, bsmod: 0, chanLoc, atmos, atmosComplexity: 16 };
}

// ---------------- 初始化段 ----------------

export function initSegment(track: Mp4Track): Uint8Array {
  const ftyp = box('ftyp', [...'isom'].map((c) => c.charCodeAt(0)), u32(0x200), ...['isom', 'iso6', 'mp41', 'dby1'].map((s) => [...s].map((c) => c.charCodeAt(0))));
  const mvhd = fullBox('mvhd', 0, 0, u32(0), u32(0), u32(1000), u32(0), u32(0x00010000), u16(0x0100), zeros(10), MATRIX, zeros(24), u32(track.id + 1));
  const isVideo = track.kind === 'video';
  const tkhd = fullBox(
    'tkhd', 0, 3, u32(0), u32(0), u32(track.id), u32(0), u32(0), zeros(8), u16(0), u16(0), u16(isVideo ? 0 : 0x0100), u16(0), MATRIX,
    u32((track.width || 0) * 65536), u32((track.height || 0) * 65536),
  );
  const mdhd = fullBox('mdhd', 0, 0, u32(0), u32(0), u32(track.timescale), u32(0), u16(0x55c4), u16(0));
  const hdlr = fullBox('hdlr', 0, 0, u32(0), [...(isVideo ? 'vide' : 'soun')].map((c) => c.charCodeAt(0)), zeros(12), [...'Lumen'].map((c) => c.charCodeAt(0)), [0]);
  const xmhd = isVideo ? fullBox('vmhd', 0, 1, zeros(8)) : fullBox('smhd', 0, 0, zeros(4));
  const dinf = box('dinf', fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1)));
  const stbl = box(
    'stbl',
    fullBox('stsd', 0, 0, u32(1), track.sampleEntry),
    fullBox('stts', 0, 0, u32(0)),
    fullBox('stsc', 0, 0, u32(0)),
    fullBox('stsz', 0, 0, u32(0), u32(0)),
    fullBox('stco', 0, 0, u32(0)),
  );
  const trak = box('trak', tkhd, box('mdia', mdhd, hdlr, box('minf', xmhd, dinf, stbl)));
  const mvex = box('mvex', fullBox('trex', 0, 0, u32(track.id), u32(1), u32(0), u32(0), u32(0)));
  return concat([ftyp, box('moov', mvhd, trak, mvex)]);
}

// ---------------- 媒体段 ----------------

export interface Mp4Sample {
  data: Uint8Array;
  duration: number; // timescale 单位
  cto: number; // 合成时间偏移（可为负）
  keyframe: boolean;
}

export function mediaSegment(track: Mp4Track, seq: number, baseDts: number, samples: Mp4Sample[]): Uint8Array {
  const isVideo = track.kind === 'video';
  const flags = 0x001 | 0x100 | 0x200 | (isVideo ? 0x400 | 0x800 : 0);
  const perSample = 8 + (isVideo ? 8 : 0);
  const trunLen = 12 + 8 + samples.length * perSample;
  const tfhd = fullBox('tfhd', 0, 0x020000, u32(track.id));
  const tfdt = fullBox('tfdt', 1, 0, u64(Math.max(0, Math.round(baseDts))));
  const mfhd = fullBox('mfhd', 0, 0, u32(seq));
  // 先计算 moof 大小以得到 data_offset
  const trafLen = 8 + tfhd.length + tfdt.length + trunLen;
  const moofLen = 8 + mfhd.length + trafLen;
  const dataOffset = moofLen + 8;
  const trunBody: number[] = [...u32(samples.length), ...i32(dataOffset)];
  for (const s of samples) {
    trunBody.push(...u32(Math.max(0, Math.round(s.duration))), ...u32(s.data.length));
    if (isVideo) {
      trunBody.push(...u32(s.keyframe ? 0x02000000 : 0x01010000), ...i32(Math.round(s.cto)));
    }
  }
  const trun = fullBox('trun', 1, flags, trunBody);
  const moof = box('moof', mfhd, box('traf', tfhd, tfdt, trun));
  let mdatLen = 8;
  for (const s of samples) mdatLen += s.data.length;
  const out = new Uint8Array(moof.length + mdatLen);
  out.set(moof, 0);
  let off = moof.length;
  out[off] = (mdatLen >>> 24) & 255;
  out[off + 1] = (mdatLen >>> 16) & 255;
  out[off + 2] = (mdatLen >>> 8) & 255;
  out[off + 3] = mdatLen & 255;
  out.set([0x6d, 0x64, 0x61, 0x74], off + 4);
  off += 8;
  for (const s of samples) {
    out.set(s.data, off);
    off += s.data.length;
  }
  return out;
}

// u8 保留给将来的盒子使用
void u8;
