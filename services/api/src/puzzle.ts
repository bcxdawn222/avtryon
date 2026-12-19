import { randomInt } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';

const WIDTH = 320;
const HEIGHT = 108;
const TILE = 48;

function chunk(name: string, data: Buffer): Buffer {
  const result = Buffer.alloc(data.length + 12);
  result.writeUInt32BE(data.length);
  result.write(name, 4, 'ascii');
  data.copy(result, 8);
  result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4);
  return result;
}

function png(width: number, pixels: Buffer): string {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(HEIGHT, 4);
  header[8] = 8;
  header[9] = 6;
  const bytes = Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels, { level: 1 })), chunk('IEND', Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${bytes.toString('base64')}`;
}

function inside(x: number, y: number): boolean {
  const square = x >= 2 && x < 38 && y >= 10 && y < 46;
  const knob = (x - 20) ** 2 + (y - 9) ** 2 < 49 || (x - 39) ** 2 + (y - 28) ** 2 < 49;
  return (square || knob) && (x - 2) ** 2 + (y - 28) ** 2 > 49;
}

/** Render both images on the server. Each PNG scanline starts with a zero filter byte. */
export function makePuzzle() {
  const offset = randomInt(68, WIDTH - TILE - 4);
  const top = randomInt(8, HEIGHT - TILE - 8);
  const phase = randomInt(0, 360);
  const sky = Buffer.alloc(HEIGHT * (WIDTH * 4 + 1));
  const tile = Buffer.alloc(HEIGHT * (TILE * 4 + 1));
  for (let x = 0; x < WIDTH; x++) {
    const wave = Math.sin((x + phase) / 30);
    const ridge = 67 + 11 * wave + 5 * Math.cos((x + phase) / 12);
    const foreground = 85 + 13 * Math.sin(x / 52 - phase);
    for (let y = 0; y < HEIGHT; y++) {
      const p = y * (WIDTH * 4 + 1) + 1 + x * 4;
      const glow = Math.exp(-(((y - 41 - wave * 19) / 24) ** 2));
      const star = y < 48 && (x * 173 + y * 283 + phase) % 139 === 0;
      if (star) sky.writeUInt32BE(0xe0eaffff, p);
      else if (y > foreground) sky.writeUInt32BE(0x1d1a45ff, p);
      else if (y > ridge) sky.writeUInt32BE(0x48418aff, p);
      else {
        sky[p] = 47 + y + (62 - wave * 52) * glow;
        sky[p + 1] = 42 + y + (56 + wave * 36) * glow;
        sky[p + 2] = 109 + y * 0.7 + 83 * glow;
        sky[p + 3] = 255;
      }
      const u = x - offset;
      const v = y - top;
      if (!inside(u, v)) continue;
      const q = y * (TILE * 4 + 1) + 1 + u * 4;
      const edge = !inside(u - 1, v) || !inside(u + 1, v) || !inside(u, v - 1) || !inside(u, v + 1);
      tile.writeUInt32BE(edge ? 0xffffffff : sky.readUInt32BE(p), q);
      sky.writeUInt32BE(edge ? 0xb5b3e4ff : 0x16132eff, p);
    }
  }
  return { offset, image: png(WIDTH, sky), piece: png(TILE, tile) };
}
