// 音频转码 Worker：解码和编码都在这里进行，不占用页面主线程
import { createHandler, type ToWorker } from './protocol';

const scope = self as unknown as { postMessage(m: unknown, t?: Transferable[]): void; onmessage: ((e: MessageEvent) => void) | null };
const handle = createHandler((m, t) => scope.postMessage(m, t || []));
// 消息必须按顺序处理（初始化是异步的）
let chain: Promise<void> = Promise.resolve();
scope.onmessage = (e: MessageEvent<ToWorker>) => {
  chain = chain.then(() => handle(e.data));
};
