// Erzeugt die App-Icons: Schallplatte, halb blau, halb rot
import { deflateSync, crc32 } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';

const dir = new URL('../icons/', import.meta.url);
mkdirSync(dir, { recursive: true });
const chunk = (type, data) => {
  const b = Buffer.alloc(12 + data.length);
  b.writeUInt32BE(data.length, 0);
  b.write(type, 4);
  data.copy(b, 8);
  b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length);
  return b;
};
const color = (x, y) => {
  const r = Math.hypot(x, y);
  if (r > 0.78) return [27, 28, 31];
  if (r > 0.72) return x < 0 ? [26, 156, 198] : [221, 58, 70];
  if (r > 0.3) return Math.floor(r * 40) % 2 ? [12, 12, 14] : [30, 31, 35];
  if (r > 0.05) return x < 0 ? [26, 156, 198] : [221, 58, 70];
  return [240, 240, 240];
};
for (const n of [180, 192, 512]) {
  const raw = Buffer.alloc(n * (n * 3 + 1));
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const sum = [0, 0, 0];
      for (let s = 0; s < 9; s++) {
        const c = color(((x + (s % 3) / 3 + 1 / 6) / n) * 2 - 1, ((y + Math.floor(s / 3) / 3 + 1 / 6) / n) * 2 - 1);
        c.forEach((v, i) => (sum[i] += v));
      }
      sum.forEach((v, i) => (raw[y * (n * 3 + 1) + 1 + x * 3 + i] = v / 9));
    }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(n, 0);
  head.writeUInt32BE(n, 4);
  head.set([8, 2, 0, 0, 0], 8);
  writeFileSync(new URL(`icon-${n}.png`, dir), Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]));
}
