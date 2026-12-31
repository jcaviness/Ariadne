// Writes two made-up pictures for the spaghetti detector: plain.ppm, and mess.ppm with a drawn tangle of orange strands.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
const S = 416, dir = process.argv[2];
let seed = 7;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
function picture(strands, length) {
  const b = Buffer.alloc(S * S * 3);
  for (let y = 0; y < S; y++) b.fill(70 + 20 * (y / S), y * S * 3, (y + 1) * S * 3);
  const dot = (x, y, col) => {
    for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) {
      const d = Math.hypot(i, j), X = Math.round(x + i), Y = Math.round(y + j);
      if (d <= 1.8 && X >= 0 && Y >= 0 && X < S && Y < S) for (let c = 0; c < 3; c++) b[(Y * S + X) * 3 + c] = col[c] * (1 - 0.5 * d / 1.8);
    }
  };
  for (let s = 0; s < strands; s++) {
    let x = 208 + (rnd() - 0.5) * 120, y = 230 + (rnd() - 0.5) * 80, a = rnd() * 6.28, t = (rnd() - 0.5) * 0.2;
    const shade = 0.7 + 0.3 * rnd(), col = [235 * shade, 120 * shade, 40 * shade];
    for (let i = 0; i < length; i++) {
      x += Math.cos(a); y += Math.sin(a); a += t; t = Math.max(-0.18, Math.min(0.18, t + (rnd() - 0.5) * 0.03));
      if (Math.hypot(x - 208, y - 230) > 120) a += 0.3;
      dot(x, y, col);
    }
  }
  return Buffer.concat([Buffer.from(`P6\n${S} ${S}\n255\n`), b]);
}
writeFileSync(join(dir, 'plain.ppm'), picture(0, 0));
writeFileSync(join(dir, 'mess.ppm'), picture(40, 600));
