import { mkdirSync, writeFileSync } from 'node:fs';
import { PNG } from 'pngjs';

const output = new URL('../public/icons/', import.meta.url);
mkdirSync(output, { recursive: true });

const glyphs = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
};

function icon(size, maskable = false) {
  const png = new PNG({ width: size, height: size });
  const radius = maskable ? 0 : Math.round(size * 0.22);
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
    const dx = Math.max(radius - x, 0, x - (size - radius - 1));
    const dy = Math.max(radius - y, 0, y - (size - radius - 1));
    const outside = radius && dx * dx + dy * dy > radius * radius;
    const t = (x + y) / (size * 2);
    const i = (y * size + x) * 4;
    png.data[i] = outside ? 0 : Math.round(7 + 11 * t);
    png.data[i + 1] = outside ? 0 : Math.round(24 + 34 * t);
    png.data[i + 2] = outside ? 0 : Math.round(37 + 38 * t);
    png.data[i + 3] = outside ? 0 : 255;
  }
  const cell = Math.floor(size / 14);
  const top = Math.floor((size - cell * 7) / 2);
  const left = Math.floor((size - cell * 11) / 2);
  for (const [letterIndex, letter] of ['A', 'F'].entries()) {
    glyphs[letter].forEach((row, gy) => [...row].forEach((pixel, gx) => {
      if (pixel !== '1') return;
      const startX = left + letterIndex * cell * 6 + gx * cell;
      const startY = top + gy * cell;
      for (let y = startY; y < startY + cell; y += 1) for (let x = startX; x < startX + cell; x += 1) {
        const i = (y * size + x) * 4;
        png.data[i] = letterIndex ? 245 : 35;
        png.data[i + 1] = letterIndex ? 251 : 213;
        png.data[i + 2] = letterIndex ? 255 : 195;
        png.data[i + 3] = 255;
      }
    }));
  }
  return PNG.sync.write(png);
}

writeFileSync(new URL('icon-192.png', output), icon(192));
writeFileSync(new URL('icon-512.png', output), icon(512));
writeFileSync(new URL('icon-maskable-512.png', output), icon(512, true));
