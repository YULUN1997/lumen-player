import type { MkvTrack } from '../mkv/matroska';
import { AudioTranscoder } from './audiotc';
import { TranscodePacker } from './tcpacker';

export type ToWorker =
  | { type: 'init'; module: WebAssembly.Module; kind: number; track: MkvTrack; id: number }
  | { type: 'feed'; epoch: number; pts: number; data: Uint8Array }
  | { type: 'flush'; epoch: number }
  | { type: 'reset'; epoch: number }
  | { type: 'close' };

export type FromWorker =
  | { type: 'ready' }
  | { type: 'error'; message: string }
  | { type: 'out'; epoch: number; init?: Uint8Array; seg?: Uint8Array; codec?: string; label?: string; done: number };

/** 在任意线程里处理消息：Worker 与主线程共用 */
export function createHandler(post: (m: FromWorker, transfer?: Transferable[]) => void) {
  let packer: TranscodePacker | null = null;
  let failed = false;
  return async (m: ToWorker) => {
    try {
      if (m.type === 'init') {
        const tc = await AudioTranscoder.create(m.kind, m.module);
        packer = new TranscodePacker(m.track, m.id, tc);
        post({ type: 'ready' });
        return;
      }
      if (!packer || failed) return;
      if (m.type === 'feed') {
        const r = packer.push({ track: 0, pts: m.pts, data: m.data, keyframe: true });
        out(m.epoch, r.init, r.seg, 1);
      } else if (m.type === 'flush') {
        out(m.epoch, undefined, packer.flush() || undefined, 0);
      } else if (m.type === 'reset') {
        packer.reset();
      } else if (m.type === 'close') {
        packer.close();
        packer = null;
      }
    } catch (e) {
      failed = true;
      post({ type: 'error', message: (e as Error)?.message || String(e) });
    }
  };
  function out(epoch: number, init: Uint8Array | undefined, seg: Uint8Array | undefined, done: number) {
    const t = packer!.track;
    const transfer: Transferable[] = [];
    if (init) transfer.push(init.buffer);
    if (seg) transfer.push(seg.buffer);
    post({ type: 'out', epoch, init, seg, codec: init ? t?.codec : undefined, label: init ? t?.label : undefined, done }, transfer);
  }
}
