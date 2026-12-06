// 在主线程下载并编译转码器的 WebAssembly 模块（编译好的模块可以直接传给 Worker）
import wasmUrl from './audiotc.wasm?url';

let modPromise: Promise<WebAssembly.Module> | null = null;

export function loadTranscoderModule(): Promise<WebAssembly.Module> {
  if (!modPromise) {
    modPromise = (async () => {
      const res = await fetch(wasmUrl);
      if (!res.ok && res.status !== 0) throw new Error(`加载音频解码器失败（HTTP ${res.status}）`);
      return WebAssembly.compile(await res.arrayBuffer());
    })();
    modPromise.catch(() => (modPromise = null));
  }
  return modPromise;
}

export { transcoderAvailable } from './kinds';
