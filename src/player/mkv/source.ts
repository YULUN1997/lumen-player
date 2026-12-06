// 读取远程文件的字节：优先按 Range 分段读取；服务器不支持 Range 时退化为从头顺序读取。

export class SourceError extends Error {
  constructor(public code: string, message?: string) {
    super(message || code);
  }
}

/** 已下载字节数（诊断用）；busyMs/busyBytes：有请求在进行时的累计时间和字节，用来计算真实可达速度 */
export const netStats = { bytes: 0, requests: 0, lastStatus: 0, busyMs: 0, busyBytes: 0, inflight: 0, busySince: 0, connections: 1 };

function busyEnter() {
  if (netStats.inflight++ === 0) netStats.busySince = performance.now();
}
function busyLeave() {
  if (--netStats.inflight === 0) netStats.busyMs += performance.now() - netStats.busySince;
}

/** 最近的真实下载速度（Mbps，只统计正在下载的时间） */
export function activeMbps(): number {
  const ms = netStats.busyMs + (netStats.inflight ? performance.now() - netStats.busySince : 0);
  return ms > 200 ? (netStats.busyBytes * 8) / (ms / 1000) / 1e6 : 0;
}

/** 让速度统计更关注最近的情况 */
export function decayNetStats() {
  if (netStats.busyMs > 20000) {
    netStats.busyMs /= 2;
    netStats.busyBytes /= 2;
  }
}

const STALL_MS = 15000;

function stallGuard(ctrl: AbortController) {
  let timer = 0;
  const state = { stalled: false };
  const arm = () => {
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      state.stalled = true;
      ctrl.abort();
    }, STALL_MS);
  };
  const stop = () => clearTimeout(timer);
  return { arm, stop, state };
}

/**
 * 读取 [start, end)：按流读取，读够就停；15 秒没有数据就中止。
 * 返回 status，调用方据此判断服务器是否支持 Range（206）。
 */
export async function fetchRange(url: string, start: number, end: number, signal?: AbortSignal): Promise<{ data: Uint8Array; status: number; total?: number }> {
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  signal?.addEventListener('abort', onAbort);
  const g = stallGuard(ctrl);
  g.arm();
  busyEnter();
  try {
    netStats.requests++;
    const res = await fetch(url, { headers: { Range: `bytes=${start}-${end - 1}` }, signal: ctrl.signal });
    netStats.lastStatus = res.status;
    if (!res.ok) throw new SourceError('HTTP', `HTTP ${res.status}`);
    let total: number | undefined;
    const cr = res.headers.get('Content-Range');
    const m = cr && /\/(\d+)/.exec(cr);
    if (m) total = Number(m[1]);
    if (res.status === 200 && start > 0) {
      ctrl.abort();
      throw new SourceError('NoRange', '服务器不支持按范围读取文件');
    }
    const want = end - start;
    const out = new Uint8Array(want);
    let got = 0;
    if (res.body && 'getReader' in res.body) {
      const reader = res.body.getReader();
      while (got < want) {
        const { done, value } = await reader.read();
        if (done) break;
        g.arm();
        const n = Math.min(value.length, want - got);
        out.set(n === value.length ? value : value.subarray(0, n), got);
        got += n;
        netStats.bytes += n;
        netStats.busyBytes += n;
      }
      if (got >= want) reader.cancel().catch(() => undefined);
    } else {
      const buf = new Uint8Array(await res.arrayBuffer());
      got = Math.min(want, buf.length);
      out.set(buf.subarray(0, got));
      netStats.bytes += got;
    }
    return { data: got === want ? out : out.subarray(0, got), status: res.status, total };
  } catch (e) {
    if (g.state.stalled) throw new SourceError('NetworkStalled', '读取文件超时');
    throw e;
  } finally {
    busyLeave();
    g.stop();
    signal?.removeEventListener('abort', onAbort);
  }
}

/** 从某个位置开始持续读取的流 */
export interface ByteStream {
  /** 下一块数据；null 表示读完 */
  read(): Promise<Uint8Array | null>;
  close(): void;
}

export interface ByteSource {
  readonly mode: 'range' | 'linear';
  readonly url: string;
  /** 能否高效地随机读取（决定是否读取 Cues、跳转是否快速） */
  readonly seekable: boolean;
  read(start: number, end: number, signal?: AbortSignal): Promise<Uint8Array>;
  /**
   * 从 start 开始持续读取。知道文件大小时用多个连接并行下载相邻的分段，按顺序交付；
   * 高码率片源在单个连接速度不够时可以明显提速
   */
  openStream(start: number, opts?: StreamOptions): ByteStream;
  close(): void;
}

export interface StreamOptions {
  /** 文件大小（并行下载需要） */
  size?: number;
  /** 并行连接数 */
  connections?: number;
  /** 每段大小（字节） */
  chunk?: number;
}

interface Segment {
  start: number;
  end: number;
  /** 已收到的位置 */
  pos: number;
  chunks: Uint8Array[];
  done: boolean;
  error: unknown;
  wake: (() => void) | null;
}

/**
 * 多连接并行下载：同时请求后面的几段，按顺序交付。
 * 队首那一段边下边交付（起播和跳转不用等整段下完），后面几段在后台预先下载。
 */
class ParallelStream implements ByteStream {
  private queue: Segment[] = [];
  private next: number;
  private closed = false;
  private ctrl = new AbortController();
  private count = 0;

  constructor(
    private url: string,
    start: number,
    private size: number,
    private conns: number,
    private chunk: number,
  ) {
    this.next = start;
  }

  /** 分段大小逐渐增大 */
  private segLen() {
    const ramp = [256 * 1024, 512 * 1024, 512 * 1024, 1024 * 1024, 1024 * 1024, 2 * 1024 * 1024, 2 * 1024 * 1024, 4 * 1024 * 1024];
    return Math.min(this.chunk, ramp[this.count++] ?? this.chunk);
  }

  private schedule() {
    while (!this.closed && this.queue.length < this.conns && this.next < this.size) {
      const s = this.next;
      const e = Math.min(this.size, s + this.segLen());
      this.next = e;
      const seg: Segment = { start: s, end: e, pos: s, chunks: [], done: false, error: null, wake: null };
      this.queue.push(seg);
      void this.run(seg);
    }
  }

  private notify(seg: Segment) {
    const w = seg.wake;
    seg.wake = null;
    w?.();
  }

  private async run(seg: Segment) {
    let tries = 0;
    while (seg.pos < seg.end && !this.closed) {
      const ctrl = new AbortController();
      const onAbort = () => ctrl.abort();
      this.ctrl.signal.addEventListener('abort', onAbort);
      const g = stallGuard(ctrl);
      g.arm();
      busyEnter();
      try {
        netStats.requests++;
        const res = await fetch(this.url, { headers: { Range: `bytes=${seg.pos}-${seg.end - 1}` }, signal: ctrl.signal });
        netStats.lastStatus = res.status;
        if (!res.ok || !res.body) throw new SourceError('HTTP', `HTTP ${res.status}`);
        if (res.status === 200 && seg.pos > 0) {
          ctrl.abort();
          throw new SourceError('NoRange', '服务器不支持按范围读取文件');
        }
        const reader = res.body.getReader();
        let ended = true;
        while (seg.pos < seg.end) {
          const { done, value } = await reader.read();
          if (done || !value) break;
          g.arm();
          const n = Math.min(value.length, seg.end - seg.pos);
          seg.chunks.push(n === value.length ? value : value.subarray(0, n));
          seg.pos += n;
          netStats.bytes += n;
          netStats.busyBytes += n;
          tries = 0;
          this.notify(seg);
          ended = false;
        }
        if (seg.pos >= seg.end) reader.cancel().catch(() => undefined);
        else if (ended) break; // 文件提前结束
      } catch (e) {
        if (this.closed) break;
        const err = g.state.stalled ? new SourceError('NetworkStalled', '读取文件超时') : e;
        if ((err as SourceError).code === 'NoRange' || ++tries > 4) {
          seg.error = err;
          break;
        }
        await new Promise((r) => setTimeout(r, 600 * tries));
      } finally {
        busyLeave();
        g.stop();
        this.ctrl.signal.removeEventListener('abort', onAbort);
      }
    }
    seg.done = true;
    this.notify(seg);
  }

  async read(): Promise<Uint8Array | null> {
    for (;;) {
      if (this.closed) return null;
      this.schedule();
      const head = this.queue[0];
      if (!head) return null;
      if (head.chunks.length) {
        const parts = head.chunks;
        head.chunks = [];
        if (parts.length === 1) return parts[0];
        let n = 0;
        for (const x of parts) n += x.length;
        const out = new Uint8Array(n);
        let o = 0;
        for (const x of parts) {
          out.set(x, o);
          o += x.length;
        }
        return out;
      }
      if (head.error) throw head.error;
      if (head.done) {
        this.queue.shift();
        if (head.pos < head.end) return null; // 文件结束
        continue;
      }
      await new Promise<void>((r) => (head.wake = r));
    }
  }

  close() {
    this.closed = true;
    for (const s of this.queue) this.notify(s);
    this.queue = [];
    this.ctrl.abort();
  }
}

class RangeSource implements ByteSource {
  readonly mode = 'range' as const;
  readonly seekable = true;
  constructor(readonly url: string) {}
  async read(start: number, end: number, signal?: AbortSignal) {
    return (await fetchRange(this.url, start, end, signal)).data;
  }
  openStream(start: number, opts?: StreamOptions): ByteStream {
    if (opts?.size && (opts.connections || 1) > 1) {
      netStats.connections = opts.connections!;
      return new ParallelStream(this.url, start, opts.size, opts.connections!, opts.chunk || 8 * 1024 * 1024);
    }
    netStats.connections = 1;
    const ctrl = new AbortController();
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    let closed = false;
    const url = this.url;
    const withStall = async <T>(p: Promise<T>): Promise<T> => {
      let timer = 0;
      try {
        return await Promise.race([
          p,
          new Promise<never>((_, reject) => {
            timer = window.setTimeout(() => {
              ctrl.abort();
              reject(new SourceError('NetworkStalled', '读取文件超时'));
            }, STALL_MS);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    };
    return {
      async read() {
        if (closed) return null;
        if (!reader) {
          netStats.requests++;
          const res = await withStall(fetch(url, { headers: { Range: `bytes=${start}-` }, signal: ctrl.signal }));
          netStats.lastStatus = res.status;
          if (!res.ok || !res.body) throw new SourceError('HTTP', `HTTP ${res.status}`);
          if (res.status === 200 && start > 0) {
            ctrl.abort();
            throw new SourceError('NoRange', '服务器不支持按范围读取文件');
          }
          reader = res.body.getReader();
        }
        busyEnter();
        try {
          const { done, value } = await withStall(reader.read());
          if (done || !value) return null;
          netStats.bytes += value.length;
          netStats.busyBytes += value.length;
          return value;
        } finally {
          busyLeave();
        }
      },
      close() {
        closed = true;
        reader?.cancel().catch(() => undefined);
        ctrl.abort();
      },
    };
  }
  close() {}
}

const HEAD_MAX = 16 * 1024 * 1024;

/**
 * 服务器忽略 Range 时：只用一个连接从头顺序读取。
 * 文件开头的 16 MB 会缓存（文件头解析会回头读）；往回跳或跳到很远的位置需要从头重新读，比较慢。
 */
class LinearSource implements ByteSource {
  readonly mode = 'linear' as const;
  readonly seekable = false;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private ctrl: AbortController | null = null;
  private offset = 0; // 下一个要交付的字节位置
  private left: Uint8Array = new Uint8Array(0); // 已经从网络读到、尚未交付的数据（位于 offset）
  private head = new Uint8Array(0);
  private busy: Promise<unknown> = Promise.resolve();
  private readGen = 0;
  constructor(readonly url: string) {}

  read(start: number, end: number): Promise<Uint8Array> {
    // 串行执行，避免并发读同一个流；新的读取会让还在跳过数据的旧读取尽快放弃
    const g = ++this.readGen;
    const p = this.busy.then(() => this.doRead(start, end, g));
    this.busy = p.catch(() => undefined);
    return p;
  }

  private async restart() {
    this.close();
    this.ctrl = new AbortController();
    netStats.requests++;
    const g = stallGuard(this.ctrl);
    g.arm();
    try {
      const res = await fetch(this.url, { signal: this.ctrl.signal });
      netStats.lastStatus = res.status;
      if (!res.ok || !res.body) throw new SourceError('HTTP', `HTTP ${res.status}`);
      this.reader = res.body.getReader();
    } catch (e) {
      if (g.state.stalled) throw new SourceError('NetworkStalled', '读取文件超时');
      throw e;
    } finally {
      g.stop();
    }
    this.offset = 0;
    this.left = new Uint8Array(0);
  }

  /** 从网络取下一块（位于 offset） */
  private async pull(): Promise<Uint8Array | null> {
    if (this.left.length) {
      const c = this.left;
      this.left = new Uint8Array(0);
      return c;
    }
    if (!this.reader) await this.restart();
    const ctrl = this.ctrl!;
    const g = stallGuard(ctrl);
    g.arm();
    try {
      const { done, value } = await this.reader!.read();
      if (done || !value) return null;
      netStats.bytes += value.length;
      if (this.offset < HEAD_MAX && this.offset === this.head.length) {
        const n = Math.min(value.length, HEAD_MAX - this.offset);
        const h = new Uint8Array(this.head.length + n);
        h.set(this.head);
        h.set(value.subarray(0, n), this.head.length);
        this.head = h;
      }
      return value;
    } catch (e) {
      if (g.state.stalled) throw new SourceError('NetworkStalled', '读取文件超时');
      throw e;
    } finally {
      g.stop();
    }
  }

  private async doRead(start: number, end: number, g: number): Promise<Uint8Array> {
    if (g !== this.readGen) throw new SourceError('Superseded');
    if (end <= this.head.length) return this.head.slice(start, end);
    const out = new Uint8Array(end - start);
    let got = 0;
    let pos = start;
    // 开头部分在缓存里，且缓存和流是连续的
    if (pos < this.offset) {
      if (this.offset <= this.head.length && pos < this.head.length) {
        const part = this.head.subarray(pos, this.offset);
        out.set(part);
        got = part.length;
        pos = this.offset;
      } else {
        await this.restart();
      }
    }
    while (got < out.length) {
      if (g !== this.readGen) throw new SourceError('Superseded');
      const c = await this.pull();
      if (!c) break;
      const cStart = this.offset;
      this.offset += c.length;
      if (this.offset <= pos) continue; // 跳过目标之前的数据
      const from = Math.max(0, pos - cStart);
      const n = Math.min(c.length - from, out.length - got);
      out.set(c.subarray(from, from + n), got);
      got += n;
      pos += n;
      const used = from + n;
      if (used < c.length) {
        // 多读的部分留到下次
        this.left = c.subarray(used);
        this.offset -= c.length - used;
      }
    }
    return got === out.length ? out : out.subarray(0, got);
  }

  openStream(start: number): ByteStream {
    let pos = start;
    let closed = false;
    return {
      read: async () => {
        if (closed) return null;
        const d = await this.read(pos, pos + 1024 * 1024);
        if (!d.length) return null;
        pos += d.length;
        return d;
      },
      close: () => {
        closed = true;
      },
    };
  }

  close() {
    this.reader?.cancel().catch(() => undefined);
    this.ctrl?.abort();
    this.reader = null;
    this.ctrl = null;
  }
}

/**
 * 依次尝试各个地址，找到支持 Range 的就用它；都不支持时从头顺序读取。
 * 同时返回文件开头的数据，避免重复下载。
 */
export async function openSource(urls: string[], headBytes: number): Promise<{ source: ByteSource; head: Uint8Array; total?: number; note: string }> {
  const notes: string[] = [];
  let lastErr: unknown;
  for (const url of urls) {
    try {
      const r = await fetchRange(url, 0, headBytes);
      if (r.status === 206) return { source: new RangeSource(url), head: r.data, total: r.total, note: notes.join('; ') };
      notes.push(`${shortName(url)}: HTTP ${r.status}（不支持 Range）`);
    } catch (e) {
      lastErr = e;
      notes.push(`${shortName(url)}: ${(e as Error).name}: ${(e as Error).message}`);
    }
  }
  if (notes.length && notes.every((n) => !/不支持 Range/.test(n))) {
    throw new SourceError('Fetch', `读取文件失败（${notes.join('; ')}）`);
  }
  void lastErr;
  const url = urls.find((_u, i) => /不支持 Range/.test(notes[i] || '')) || urls[0];
  const source = new LinearSource(url);
  const head = await source.read(0, headBytes);
  return { source, head, note: notes.join('; ') + '；改为顺序读取' };
}

function shortName(url: string) {
  try {
    const p = new URL(url).pathname;
    return p.split('/').slice(-2).join('/');
  } catch {
    return url.slice(0, 40);
  }
}
