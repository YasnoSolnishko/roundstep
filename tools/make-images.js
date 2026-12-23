// Renders og.png (1200x630) and apple-touch-icon.png (180x180). Run: node tools/make-images.js
const { chromium } = require('playwright');
const path = require('path');
const root = path.join(__dirname, '..');

// the DnB two-step, drawn like the app's circle
const LAYERS = [
  { colour: '#ff6b4a', steps: 'x.........x.....' },
  { colour: '#ffd166', steps: '....x.......x...' },
  { colour: '#5ee6c8', steps: 'x.x.x.x.x.x.x.x.' },
  { colour: '#c9a3ff', steps: '.......o.o......' }
];

function circle() {
  const pt = (r, i) => {
    const a = (-90 + i * 22.5) * Math.PI / 180;
    return [(200 + r * Math.cos(a)).toFixed(2), (200 + r * Math.sin(a)).toFixed(2)];
  };
  let out = '';
  LAYERS.forEach((_, k) => { out += `<circle cx="200" cy="200" r="${180 - k * 32}" fill="none" stroke="#342c44"/>`; });
  LAYERS.forEach((l, k) => {
    const r = 180 - k * 32;
    const hits = [...l.steps].map((c, i) => ({ c, i })).filter(h => h.c !== '.');
    out += `<polygon points="${hits.map(h => pt(r, h.i).join(',')).join(' ')}" fill="${l.colour}" fill-opacity="0.1" stroke="${l.colour}" stroke-width="2.5" stroke-linejoin="round"/>`;
    for (const h of hits) {
      const [x, y] = pt(r, h.i);
      out += h.c === 'x' ? `<circle cx="${x}" cy="${y}" r="10" fill="${l.colour}"/>`
        : `<circle cx="${x}" cy="${y}" r="7" fill="#15121c" stroke="${l.colour}" stroke-width="3"/>`;
    }
  });
  return `<svg viewBox="0 0 400 400" width="540" height="540">${out}</svg>`;
}

const OG = `<!doctype html><meta charset="utf-8">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400&family=Unbounded:wght@800&display=swap">
<style>
html,body{margin:0;width:1200px;height:630px;overflow:hidden;background:#15121c;color:#efe9f7}
body{display:flex;align-items:center;gap:56px;padding:0 60px;box-sizing:border-box}
svg{flex:none}
h1{margin:0 0 20px;font:800 58px/1.1 Unbounded,system-ui,sans-serif}
p{margin:0;color:#9a8fb0;font:28px/1.5 "JetBrains Mono",ui-monospace,monospace}
</style>
${circle()}<div><h1>Roundstep</h1><p>Draw a drum loop on a clock.<br>Export MIDI or WAV.</p></div>`;

// the favicon motif, full-bleed (iOS rounds the corners itself)
const ICON = `<!doctype html><style>html,body{margin:0}svg{display:block}</style>
<svg viewBox="0 0 64 64" width="180" height="180"><rect width="64" height="64" fill="#15121c"/>
<circle cx="32" cy="32" r="20" fill="none" stroke="#ff6b4a" stroke-width="5"/>
<circle cx="32" cy="12" r="7" fill="#ffd166"/></svg>`;

(async () => {
  const browser = await chromium.launch();
  for (const [file, width, height, html] of [['og.png', 1200, 630, OG], ['apple-touch-icon.png', 180, 180, ICON]]) {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    await page.setContent(html, { waitUntil: 'load' });
    const fonts = await page.evaluate(async () => {
      await document.fonts.ready;
      return [...document.fonts].filter(f => f.status === 'loaded').map(f => f.family);
    });
    if (file === 'og.png' && !fonts.length) console.warn('warning: web fonts did not load; og.png uses fallback fonts');
    await page.screenshot({ path: path.join(root, file) });
    console.log('wrote ' + file);
    await page.close();
  }
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
