// Draws apple-touch-icon.png: logo.svg's 3x3 pixel C on an opaque square.
// iOS ignores SVG icons for the home screen and fills any transparency with
// black, so it needs this PNG. Run after changing the logo:
//   node scripts/make-touch-icon.js
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const S = 180; // iOS's home-screen size
const BG = [0x11, 0x11, 0x11], FG = [0xee, 0xee, 0xee], OFF = 0.12;
const LOGO = 100, PAD = (S - LOGO) / 2; // logo.svg's 100-unit box, centred with room for iOS's rounded corners
const cells = [0, 1, 1, 1, 0, 0, 0, 1, 1]; // lit cells, row by row, as in logo.svg

// Is (x, y), in logo units, inside cell i's rounded rect?
const inCell = (x, y, i) => {
  const cx = (i % 3) * 35.5, cy = Math.floor(i / 3) * 35.5, w = 29, r = 7.25;
  if (x < cx || y < cy || x > cx + w || y > cy + w) return false;
  const dx = Math.max(cx + r - x, x - (cx + w - r), 0), dy = Math.max(cy + r - y, y - (cy + w - r), 0);
  return dx * dx + dy * dy <= r * r;
};

const N = 4; // 4x4 samples per pixel for smooth edges
const raw = Buffer.alloc(S * (S * 3 + 1));
for (let py = 0; py < S; py++) {
  raw[py * (S * 3 + 1)] = 0; // filter: none
  for (let px = 0; px < S; px++) {
    let a = 0;
    for (let sy = 0; sy < N; sy++) for (let sx = 0; sx < N; sx++) {
      const x = px + (sx + 0.5) / N - PAD, y = py + (sy + 0.5) / N - PAD;
      for (let i = 0; i < 9; i++) if (inCell(x, y, i)) { a += cells[i] ? 1 : OFF; break; }
    }
    a /= N * N;
    const o = py * (S * 3 + 1) + 1 + px * 3;
    for (let c = 0; c < 3; c++) raw[o + c] = Math.round(BG[c] + (FG[c] - BG[c]) * a);
  }
}

const crcTable = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc = (b) => { let c = ~0; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };
const chunk = (type, data) => {
  const t = Buffer.concat([Buffer.from(type), data]), len = Buffer.alloc(4), sum = Buffer.alloc(4);
  len.writeUInt32BE(data.length); sum.writeUInt32BE(crc(t));
  return Buffer.concat([len, t, sum]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4); ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB, no alpha
const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
fs.writeFileSync(path.join(root, "apple-touch-icon.png"), png);
console.log(`apple-touch-icon.png ${png.length} bytes`);
