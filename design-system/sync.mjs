#!/usr/bin/env node
// node design-system/sync.mjs          คัดลอก CSS กลางไปยังทั้งสอง UI
// node design-system/sync.mjs --check  ตรวจว่าไฟล์ตรงกันและสีผ่าน contrast (exit 1 ถ้าไม่ผ่าน)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const source = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(source);
const files = ['tokens.css', 'components.css'];
const targets = ['Banklongcake-admin', 'Banklongcake-cDevice-UI'].map((repo) => path.join(root, '..', repo, 'src/styles/design-system'));
const check = process.argv.includes('--check');
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n') : null);
const problems = [];

for (const target of targets) {
  for (const file of files) {
    const from = read(path.join(source, file));
    const destination = path.join(target, file);
    if (read(destination) === from) continue;
    if (check) {
      problems.push(`ไม่ตรงกับต้นฉบับ: ${path.relative(root, destination)}`);
    } else {
      fs.mkdirSync(target, { recursive: true });
      fs.writeFileSync(destination, from);
      console.log(`อัปเดต ${path.relative(root, destination)}`);
    }
  }
}

// ── Contrast ตาม WCAG 2.2 AA: ข้อความ 4.5:1, ขอบ control และ focus ring 3:1 ──
const colors = Object.fromEntries(
  [...read(path.join(source, 'tokens.css')).matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})/gi)]
    .map(([, name, value]) => [name.replace(/^color-/, ''), value]),
);
const luminance = (hex) => {
  const [r, g, b] = [1, 3, 5]
    .map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [hi, lo] = [luminance(colors[a]), luminance(colors[b])].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const text = [
  ...['fg', 'fg-secondary', 'fg-muted', 'primary'].flatMap((fg) => ['canvas', 'surface', 'surface-sunken'].map((bg) => [fg, bg])),
  ...['primary', 'primary-hover', 'primary-active'].map((bg) => ['on-primary', bg]),
  ...['danger', 'danger-hover', 'danger-active', 'fg'].map((bg) => ['on-dark', bg]),
  ...['secondary', 'secondary-hover', 'secondary-active'].map((bg) => ['on-secondary', bg]),
  ['on-disabled', 'disabled'],
  ['fg-secondary', 'secondary'],
  ...['primary', 'success', 'warning', 'danger', 'info', 'slot-available', 'slot-unavailable', 'slot-stocked', 'slot-empty', 'slot-dispensing', 'slot-error']
    .flatMap((name) => [[name, `${name}-soft`], [name, 'surface']]),
].map((pair) => [...pair, 4.5]);
const nonText = [['line-strong', 'surface'], ['line-strong', 'canvas'], ['focus-ring-color', 'surface'], ['focus-ring-color', 'canvas']]
  .map((pair) => [...pair, 3]);

const pairs = [...text, ...nonText];
for (const [fg, bg, minimum] of pairs) {
  const value = ratio(fg, bg);
  if (value < minimum) problems.push(`contrast ไม่ผ่าน: ${fg} บน ${bg} = ${value.toFixed(2)} (ต้อง ${minimum})`);
}

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`ผ่าน: ${files.length} ไฟล์ตรงกันใน ${targets.length} UI, contrast ${pairs.length} คู่`);
