/** 需要在浏览器里转码的 MKV 音频编码：0=DTS 1=TrueHD 2=MLP，-1 表示不需要 */
export function transcodeKind(codecId: string): number {
  if (codecId === 'A_DTS' || codecId.startsWith('A_DTS/')) return 0;
  if (codecId === 'A_TRUEHD') return 1;
  if (codecId === 'A_MLP') return 2;
  return -1;
}

/** 浏览器能否运行转码器 */
export function transcoderAvailable(): boolean {
  return typeof WebAssembly === 'object' && typeof WebAssembly.compile === 'function' && typeof BigInt === 'function';
}
