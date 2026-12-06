// 生成测试用 PGS 字幕（.sup）：每 4 秒显示一块带条纹和编号的图形，持续 3 秒
import fs from 'node:fs';
const [, , out, durationArg = '60', W = '1280', H = '720'] = process.argv;
const width = Number(W), height = Number(H), duration = Number(durationArg);
const u16 = (v) => [(v >> 8) & 255, v & 255];
const u32 = (v) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
const segs = [];
function seg(type, body, pts) {
  const t = Math.round(pts * 90000);
  segs.push(Buffer.from([0x50, 0x47, ...u32(t), ...u32(t), type, ...u16(body.length), ...body]));
}
// 3x5 数字点阵
const DIG = ['111101101101111', '010110010010111', '111001111100111', '111001111001111', '101101111001001', '111100111001111', '111100111101111', '111001001001001', '111101111101111', '111101111001111'];
function bitmap(n, w, h) {
  const px = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const border = x < 4 || y < 4 || x >= w - 4 || y >= h - 4;
    px[y * w + x] = border ? 1 : ((x + y) >> 3) % 2 ? 2 : 3;
  }
  const s = String(n);
  for (let k = 0; k < s.length; k++) {
    const g = DIG[+s[k]];
    for (let gy = 0; gy < 5; gy++) for (let gx = 0; gx < 3; gx++) if (g[gy * 3 + gx] === '1')
      for (let yy = 0; yy < 8; yy++) for (let xx = 0; xx < 8; xx++) px[(12 + gy * 8 + yy) * w + 20 + k * 32 + gx * 8 + xx] = 1;
  }
  return px;
}
function rle(px, w, h) {
  const o = [];
  for (let y = 0; y < h; y++) {
    let x = 0;
    while (x < w) {
      const c = px[y * w + x];
      let n = 1;
      while (x + n < w && px[y * w + x + n] === c && n < 16383) n++;
      if (c !== 0 && n < 3) { for (let i = 0; i < n; i++) o.push(c); }
      else if (c === 0) { if (n < 64) o.push(0, n); else o.push(0, 0x40 | (n >> 8), n & 255); }
      else { if (n < 64) o.push(0, 0x80 | n, c); else o.push(0, 0xc0 | (n >> 8), n & 255, c); }
      x += n;
    }
    o.push(0, 0);
  }
  return o;
}
let comp = 0;
for (let t = 1, n = 1; t + 3 < duration; t += 4, n++) {
  const w = 240, h = 64, x = Math.round((width - w) / 2), y = height - h - 40;
  // 显示
  seg(0x16, [...u16(width), ...u16(height), 0x10, ...u16(comp++), 0x80, 0, 0, 1, ...u16(0), 0, 0, ...u16(x), ...u16(y)], t);
  seg(0x17, [1, 0, ...u16(x), ...u16(y), ...u16(w), ...u16(h)], t);
  // 调色板：1 白，2 黄，3 蓝（YCrCb）
  seg(0x14, [0, 0, 1, 235, 128, 128, 255, 2, 210, 146, 16, 255, 3, 41, 110, 240, 200], t);
  const data = rle(bitmap(n, w, h), w, h);
  seg(0x15, [...u16(0), 0, 0xc0, ...[(data.length + 4) >> 16, ((data.length + 4) >> 8) & 255, (data.length + 4) & 255], ...u16(w), ...u16(h), ...data], t);
  seg(0x80, [], t);
  // 清屏
  seg(0x16, [...u16(width), ...u16(height), 0x10, ...u16(comp++), 0, 0, 0, 0], t + 3);
  seg(0x17, [1, 0, ...u16(x), ...u16(y), ...u16(w), ...u16(h)], t + 3);
  seg(0x80, [], t + 3);
}
fs.writeFileSync(out, Buffer.concat(segs));
console.log('wrote', out, segs.length, 'segments');
