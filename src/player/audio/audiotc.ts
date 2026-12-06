// 浏览器内音频转码（DTS / TrueHD / MLP → AAC），WebAssembly 模块由 wasm/audiotc.c 编译而来（FFmpeg 子集，LGPL 2.1+）。

interface Exports {
  memory: WebAssembly.Memory;
  _initialize?: () => void;
  tc_open(kind: number, bitrate: number): number;
  tc_feed(ctx: number, data: number, size: number): number;
  tc_reset(ctx: number): void;
  tc_out(ctx: number): number;
  tc_out_len(ctx: number): number;
  tc_sample_rate(ctx: number): number;
  tc_channels(ctx: number): number;
  tc_ready(ctx: number): number;
  tc_padding(ctx: number): number;
  tc_extradata(ctx: number): number;
  tc_extradata_size(ctx: number): number;
  tc_error(ctx: number): number;
  tc_close(ctx: number): void;
  tc_malloc(n: number): number;
  tc_free(p: number): void;
}

export { transcodeKind } from './kinds';

/** 最小的 WASI 实现：模块只会用到时钟、环境变量和向 stderr 打印 */
function wasi(getMem: () => WebAssembly.Memory) {
  const ENOSYS = 52;
  const EBADF = 8;
  const dv = () => new DataView(getMem().buffer);
  return {
    environ_sizes_get(countPtr: number, sizePtr: number) {
      dv().setUint32(countPtr, 0, true);
      dv().setUint32(sizePtr, 0, true);
      return 0;
    },
    environ_get() {
      return 0;
    },
    clock_time_get(_id: number, _prec: bigint, out: number) {
      dv().setBigUint64(out, BigInt(Math.round(performance.now() * 1e6)), true);
      return 0;
    },
    fd_write(fd: number, iovs: number, n: number, written: number) {
      const d = dv();
      let total = 0;
      let text = '';
      for (let i = 0; i < n; i++) {
        const p = d.getUint32(iovs + i * 8, true);
        const len = d.getUint32(iovs + i * 8 + 4, true);
        text += new TextDecoder().decode(new Uint8Array(getMem().buffer, p, len));
        total += len;
      }
      if (fd === 1 || fd === 2) {
        const t = text.trim();
        if (t) console.debug('[audiotc]', t);
      }
      d.setUint32(written, total, true);
      return 0;
    },
    fd_close: () => 0,
    fd_fdstat_get: () => EBADF,
    fd_fdstat_set_flags: () => ENOSYS,
    fd_prestat_get: () => EBADF,
    fd_prestat_dir_name: () => EBADF,
    fd_read: () => EBADF,
    fd_seek: () => EBADF,
    path_open: () => ENOSYS,
    proc_exit(code: number) {
      throw new Error(`audiotc exit ${code}`);
    },
  };
}

/** 一个转码实例：输入 MKV 音频块，输出 AAC 原始帧 */
export class AudioTranscoder {
  private ex!: Exports;
  private ctx = 0;
  private inPtr = 0;
  private inCap = 0;

  static async create(kind: number, mod: WebAssembly.Module, bitrate = 0): Promise<AudioTranscoder> {
    const t = new AudioTranscoder();
    let mem: WebAssembly.Memory | null = null;
    const inst = await WebAssembly.instantiate(mod, { wasi_snapshot_preview1: wasi(() => mem!) });
    t.ex = inst.exports as unknown as Exports;
    mem = t.ex.memory;
    t.ex._initialize?.();
    t.ctx = t.ex.tc_open(kind, bitrate);
    if (!t.ctx) throw new Error('无法创建音频解码器');
    return t;
  }

  private get u8() {
    return new Uint8Array(this.ex.memory.buffer);
  }

  /** 输入一个音频块，返回新产生的 AAC 帧 */
  feed(data: Uint8Array): Uint8Array[] {
    if (data.length > this.inCap) {
      if (this.inPtr) this.ex.tc_free(this.inPtr);
      this.inCap = Math.max(65536, data.length * 2);
      this.inPtr = this.ex.tc_malloc(this.inCap);
    }
    this.u8.set(data, this.inPtr);
    const n = this.ex.tc_feed(this.ctx, this.inPtr, data.length);
    if (n < 0) throw new Error(`音频转码失败：${this.error()}`);
    if (!n) return [];
    const p = this.ex.tc_out(this.ctx);
    const len = this.ex.tc_out_len(this.ctx);
    const buf = this.u8.slice(p, p + len);
    const dv = new DataView(buf.buffer);
    const out: Uint8Array[] = [];
    for (let o = 0; o + 4 <= len; ) {
      const sz = dv.getUint32(o, true);
      out.push(buf.subarray(o + 4, o + 4 + sz));
      o += 4 + sz;
    }
    return out;
  }

  reset() {
    this.ex.tc_reset(this.ctx);
  }

  get ready() {
    return !!this.ex.tc_ready(this.ctx);
  }
  get sampleRate() {
    return this.ex.tc_sample_rate(this.ctx);
  }
  get channels() {
    return this.ex.tc_channels(this.ctx);
  }
  /** 编码器开头的填充样本数（AAC 为 1024） */
  get padding() {
    return this.ex.tc_padding(this.ctx);
  }
  get extradata(): Uint8Array {
    const p = this.ex.tc_extradata(this.ctx);
    const n = this.ex.tc_extradata_size(this.ctx);
    return p && n ? this.u8.slice(p, p + n) : new Uint8Array(0);
  }

  error(): string {
    const p = this.ex.tc_error(this.ctx);
    if (!p) return '';
    const u8 = this.u8;
    let e = p;
    while (u8[e] && e - p < 128) e++;
    return new TextDecoder().decode(u8.subarray(p, e));
  }

  close() {
    if (!this.ctx) return;
    this.ex.tc_close(this.ctx);
    if (this.inPtr) this.ex.tc_free(this.inPtr);
    this.ctx = 0;
  }
}
