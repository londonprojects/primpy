// Renders the PWA / app-store icons from public/favicon.svg with Playwright (Chromium) and writes PNGs
// to public/icons/. Run after changing the logo:  node scripts/generate-icons.mjs
// The PNGs are committed, so a normal build doesn't need Playwright.
// If the Capacitor android/ project exists, also writes its launcher icons (legacy, round, adaptive foreground)
// and splash screens, replacing Capacitor's placeholder artwork.
//
// - icon-192.png / icon-512.png        "any" purpose: the favicon as drawn (rounded teal square)
// - maskable-192.png / maskable-512.png full-bleed teal, drop scaled into the 80% safe zone (Android adaptive masks)
// - apple-touch-icon.png (180)          full-bleed (iOS rounds the corners itself; transparency turns black)
import { existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const svg = readFileSync(join(root, 'public/favicon.svg'), 'utf8');
const TEAL = (svg.match(/fill="(#[0-9a-f]{6})"/i) || [])[1] || '#0b7b73';
// The white drop path from the favicon (32x32 viewBox).
const drop = (svg.match(/<path[^>]*\/>/) || [])[0];
if (!drop) throw new Error('favicon.svg: no <path> found');

/** Full-bleed square with the drop scaled to `scale` of the canvas, centred. */
const fullBleed = (scale) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <rect width="32" height="32" fill="${TEAL}"/>
  <g transform="translate(16 16) scale(${scale}) translate(-16 -16)">${drop}</g>
</svg>`;

const outputs = [
  { file: 'icon-192.png', size: 192, svg },
  { file: 'icon-512.png', size: 512, svg },
  { file: 'maskable-192.png', size: 192, svg: fullBleed(0.8) },
  { file: 'maskable-512.png', size: 512, svg: fullBleed(0.8) },
  { file: 'apple-touch-icon.png', size: 180, svg: fullBleed(0.95) },
];

for (const o of outputs) o.file = `public/icons/${o.file}`;

/** Transparent canvas, drop only (adaptive-icon foreground: 108dp canvas, art inside the 66dp safe zone). */
const dropOnly = (scale) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <g transform="translate(16 16) scale(${scale}) translate(-16 -16)">${drop}</g></svg>`;
const circle = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <circle cx="16" cy="16" r="16" fill="${TEAL}"/>
  <g transform="translate(16 16) scale(0.9) translate(-16 -16)">${drop}</g></svg>`;
/** Splash: teal page, white drop centred. */
const splash = (w, h) => {
  const s = Math.min(w, h) * 0.45;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">
  <rect width="${w}" height="${h}" fill="${TEAL}"/>
  <g transform="translate(${w / 2 - s / 2} ${h / 2 - s / 2}) scale(${s / 32})">${drop}</g></svg>`;
};

const res = join(root, 'android/app/src/main/res');
if (existsSync(res)) {
  const dens = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 };
  for (const [d, px] of Object.entries(dens)) {
    outputs.push({ file: `android/app/src/main/res/mipmap-${d}/ic_launcher.png`, size: px, svg });
    outputs.push({ file: `android/app/src/main/res/mipmap-${d}/ic_launcher_round.png`, size: px, svg: circle });
    outputs.push({ file: `android/app/src/main/res/mipmap-${d}/ic_launcher_foreground.png`, size: Math.round(px * 2.25), svg: dropOnly(1.2) });
  }
  const splashes = {
    drawable: [480, 320], 'drawable-land-mdpi': [480, 320], 'drawable-land-hdpi': [800, 480], 'drawable-land-xhdpi': [1280, 720],
    'drawable-land-xxhdpi': [1600, 960], 'drawable-land-xxxhdpi': [1920, 1280], 'drawable-port-mdpi': [320, 480],
    'drawable-port-hdpi': [480, 800], 'drawable-port-xhdpi': [720, 1280], 'drawable-port-xxhdpi': [960, 1600], 'drawable-port-xxxhdpi': [1280, 1920],
  };
  for (const [dir, [w, h]] of Object.entries(splashes)) {
    outputs.push({ file: `android/app/src/main/res/${dir}/splash.png`, size: w, height: h, svg: splash(w, h) });
  }
}

// iOS (Capacitor ios/ project): 1024 App Store icon (opaque, full-bleed; iOS rounds it) and the 2732 splash.
const xc = join(root, 'ios/App/App/Assets.xcassets');
if (existsSync(xc)) {
  outputs.push({ file: 'ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png', size: 1024, svg: fullBleed(0.95) });
  for (const f of ['splash-2732x2732.png', 'splash-2732x2732-1.png', 'splash-2732x2732-2.png']) {
    outputs.push({ file: `ios/App/App/Assets.xcassets/Splash.imageset/${f}`, size: 2732, svg: splash(2732, 2732) });
  }
}

mkdirSync(join(root, 'public/icons'), { recursive: true });
const browser = await chromium.launch();
try {
  for (const o of outputs) {
    const w = o.size;
    const h = o.height || o.size;
    const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
    const html = `<!doctype html><html><body style="margin:0;background:transparent">
      <img src="data:image/svg+xml;base64,${Buffer.from(o.svg).toString('base64')}" width="${w}" height="${h}" style="display:block"></body></html>`;
    await page.setContent(html);
    await page.waitForFunction(() => document.images[0]?.complete);
    const png = await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: w, height: h } });
    writeFileSync(join(root, o.file), png);
    console.log(`${o.file} (${w}x${h})`);
    await page.close();
  }
} finally {
  await browser.close();
}
