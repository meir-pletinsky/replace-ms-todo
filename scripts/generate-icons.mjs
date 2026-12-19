#!/usr/bin/env node
// Regenerates the raster icons from the SVG artwork (run `npm run icons`, then commit the result):
//   public/favicon.ico         16, 32 and 48 px, from the simplified favicon (public/favicon.svg)
//   public/apple-touch-icon.png 180 px, from the full logo (branding/alttodo-logo.svg), full-bleed
//                               because iOS applies its own rounded mask to the square image
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';

const root = resolve(import.meta.dirname, '..');
const read = (path) => readFileSync(resolve(root, path), 'utf8');

const FAVICON_SIZES = [16, 32, 48];

async function renderPng(browser, svg, size) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  const source = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
  await page.setContent(
    `<style>html,body{margin:0;background:transparent}img{display:block}</style><img src="${source}" width="${size}" height="${size}" alt="">`,
  );
  await page.waitForFunction('document.images[0]?.complete === true');
  const png = await page.screenshot({ omitBackground: true, type: 'png' });
  await page.close();
  return png;
}

/** An .ico file whose images are embedded PNGs (supported by every current browser). */
export function buildIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length + images.length * 16;
  const entries = images.map(({ size, png }) => {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size >= 256 ? 0 : size, 0);
    entry.writeUInt8(size >= 256 ? 0 : size, 1);
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += png.length;
    return entry;
  });
  return Buffer.concat([header, ...entries, ...images.map(({ png }) => png)]);
}

const browser = await chromium.launch();
try {
  const favicon = read('public/favicon.svg');
  const images = [];
  for (const size of FAVICON_SIZES) {
    images.push({ size, png: await renderPng(browser, favicon, size) });
  }
  writeFileSync(resolve(root, 'public/favicon.ico'), buildIco(images));

  const fullBleed = read('branding/alttodo-logo.svg').replace(' rx="224"', ' rx="0"');
  writeFileSync(
    resolve(root, 'public/apple-touch-icon.png'),
    await renderPng(browser, fullBleed, 180),
  );
  console.log('Wrote public/favicon.ico and public/apple-touch-icon.png');
} finally {
  await browser.close();
}
