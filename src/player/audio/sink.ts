// 主线程一侧：把 MKV 音频块交给转码器（优先放在 Worker 中），收到的 MP4 片段通过回调交给 SourceBuffer
import type { MkvFrame, MkvTrack } from '../mkv/matroska';
import type { Mp4Track } from '../mkv/mp4';
import { transcodeKind } from './kinds';
import { loadTranscoderModule } from './loader';
import type { FromWorker, ToWorker } from './protocol';
import type { AudioSink } from './tcpacker';
import TcWorker from './tc.worker?worker&inline';

export interface TranscodeOutput {
  init?: Uint8Array;
  seg?: Uint8Array;
}

export class WorkerTranscodeSink implements AudioSink {
  readonly transcoded = true;
  track: Mp4Track | null = null;
  backlog = 0;
  /** 运行位置（诊断用） */
  where: 'worker' | 'main' = 'worker';
  private epoch = 0;
  private send!: (m: ToWorker, t?: Transferable[]) => void;
  private worker: Worker | null = null;
  private errored = '';

  private constructor(
    public mkv: MkvTrack,
    private emit: (o: TranscodeOutput) => void,
    private onError: (msg: string) => void,
  ) {}

  /** 创建并等待转码器就绪；失败时抛出错误 */
  static async create(mkv: MkvTrack, id: number, emit: (o: TranscodeOutput) => void, onError: (msg: string) => void): Promise<WorkerTranscodeSink> {
    const kind = transcodeKind(mkv.codecId);
    if (kind < 0) throw new Error(`不需要转码：${mkv.codecId}`);
    const module = await loadTranscoderModule();
    const s = new WorkerTranscodeSink(mkv, emit, onError);
    const init: ToWorker = { type: 'init', module, kind, track: mkv, id };
    try {
      await s.startWorker(init);
    } catch (e) {
      // Worker 不可用（例如某些浏览器从本地文件打开时）：在主线程运行
      console.warn('[audiotc] worker unavailable, using main thread', e);
      s.worker?.terminate();
      s.worker = null;
      await s.startMain(init);
    }
    return s;
  }

  private startWorker(init: ToWorker): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const w = new TcWorker();
      this.worker = w;
      let ready = false;
      const timer = window.setTimeout(() => !ready && reject(new Error('worker timeout')), 15000);
      w.onmessage = (e: MessageEvent<FromWorker>) => {
        const m = e.data;
        if (!ready) {
          if (m.type === 'ready') {
            ready = true;
            clearTimeout(timer);
            resolve();
          } else if (m.type === 'error') {
            clearTimeout(timer);
            reject(new Error(m.message));
          }
          return;
        }
        this.receive(m);
      };
      w.onerror = (e) => {
        e.preventDefault?.();
        if (!ready) {
          clearTimeout(timer);
          reject(new Error(e.message || 'worker error'));
        } else this.fail(e.message || 'worker error');
      };
      this.send = (m, t) => w.postMessage(m, t || []);
      this.where = 'worker';
      this.send(init);
    });
  }

  private async startMain(init: ToWorker) {
    const { createHandler } = await import('./protocol');
    let ready = false;
    let err = '';
    const handle = createHandler((m) => {
      if (m.type === 'ready') ready = true;
      else if (m.type === 'error') {
        if (!ready) err = m.message;
        else this.fail(m.message);
      } else this.receive(m);
    });
    await handle(init);
    if (!ready) throw new Error(err || '音频解码器初始化失败');
    // 主线程模式：排队分片处理，每片最多约 15 毫秒，处理完一片让出主线程
    const queue: ToWorker[] = [];
    let running = false;
    const ch = new MessageChannel();
    const run = async () => {
      const t0 = performance.now();
      while (queue.length && performance.now() - t0 < 15) await handle(queue.shift()!);
      if (queue.length) ch.port2.postMessage(0);
      else running = false;
    };
    ch.port1.onmessage = () => void run();
    this.send = (m) => {
      queue.push(m);
      if (!running) {
        running = true;
        ch.port2.postMessage(0);
      }
    };
    this.where = 'main';
  }

  private receive(m: FromWorker) {
    if (m.type === 'error') return this.fail(m.message);
    if (m.type !== 'out') return;
    this.backlog = Math.max(0, this.backlog - m.done);
    if (m.epoch !== this.epoch) return;
    if (m.codec && !this.track) this.track = { codec: m.codec, label: m.label || 'AAC' } as Mp4Track;
    if (m.init || m.seg) this.emit({ init: m.init, seg: m.seg });
  }

  private fail(msg: string) {
    if (this.errored) return;
    this.errored = msg;
    this.onError(msg);
  }

  push(f: MkvFrame): { init?: Uint8Array; seg?: Uint8Array } {
    if (this.errored) return {};
    // 帧数据是大块缓冲区的一部分：复制出来再转移给 Worker
    const data = f.data.slice();
    this.backlog++;
    this.send({ type: 'feed', epoch: this.epoch, pts: f.pts, data }, [data.buffer]);
    return {};
  }

  flush(): Uint8Array | null {
    if (!this.errored) this.send({ type: 'flush', epoch: this.epoch });
    return null;
  }

  reset() {
    this.epoch++;
    this.send({ type: 'reset', epoch: this.epoch });
  }

  close() {
    try {
      this.send({ type: 'close' });
    } catch {
      /* ignore */
    }
    const w = this.worker;
    if (w) setTimeout(() => w.terminate(), 1000);
    this.worker = null;
  }
}
