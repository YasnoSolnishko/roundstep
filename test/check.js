// Verification list from ARCHITECTURE.md section 11. Run: node test/check.js
const { chromium } = require('playwright');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { pathToFileURL } = require('url');

const URL_ = pathToFileURL(path.join(__dirname, '..', 'index.html')).href;
const SHOTS = path.join(__dirname, 'shots');
const results = [];

async function check(name, fn) {
  try {
    const note = await fn();
    results.push(true);
    console.log('PASS  ' + name + (note ? '  (' + note + ')' : ''));
  } catch (e) {
    results.push(false);
    console.log('FAIL  ' + name + '\n      ' + e.message.split('\n').join('\n      '));
  }
}

const fontFailures = new Set();

// fresh context per check, so localStorage and undo history never leak between checks
async function open(browser, viewport = { width: 390, height: 844 }, init) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  const isFont = s => /fonts\.(googleapis|gstatic)\.com/.test(s);
  page.on('console', m => {
    if (m.type() !== 'error') return;
    if (isFont(m.text()) || isFont((m.location() || {}).url || '')) return;
    errors.push(m.text());
  });
  page.on('pageerror', e => errors.push(String(e)));
  page.on('requestfailed', r => { if (isFont(r.url())) fontFailures.add(r.url()); });
  if (init) await page.addInitScript(init);
  await page.goto(URL_);
  await page.waitForFunction(() => window.__roundstep);
  return { context, page, errors };
}

const getState = page => page.evaluate(() => JSON.parse(JSON.stringify(window.__roundstep.state())));
const pattern = l => l.steps.map(v => '.xo'[v]).join('');
const byId = (s, id) => s.layers.find(l => l.id === id);

async function clickWedge(page, step) {
  const box = await page.locator('#circle').boundingBox();
  const a = (-90 + step * 22.5) * Math.PI / 180;
  await page.mouse.click(box.x + (200 + 100 * Math.cos(a)) / 400 * box.width,
                         box.y + (200 + 100 * Math.sin(a)) / 400 * box.height);
}

function parseMidi(b) {
  const buf = Buffer.from(b);
  const header = {
    magic: buf.toString('ascii', 0, 4), format: buf.readUInt16BE(8),
    tracks: buf.readUInt16BE(10), ppq: buf.readUInt16BE(12)
  };
  assert.strictEqual(buf.toString('ascii', 14, 18), 'MTrk');
  assert.strictEqual(buf.readUInt32BE(18), buf.length - 22, 'track length');
  let i = 22, tick = 0, tempo = null, end = null;
  const ons = [], offs = [];
  const vlq = () => { let v = 0, c; do { c = buf[i++]; v = v * 128 + (c & 127); } while (c & 128); return v; };
  while (i < buf.length) {
    tick += vlq();
    const status = buf[i++];
    if (status === 0xff) {
      const type = buf[i++], len = vlq();
      if (type === 0x51) tempo = buf.readUIntBE(i, 3);
      if (type === 0x2f) end = tick;
      i += len;
    } else {
      const note = buf[i++], vel = buf[i++];
      ((status & 0xf0) === 0x90 ? ons : offs).push({ tick, ch: (status & 15) + 1, note, vel });
    }
  }
  return { header, tempo, end, ons, offs };
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });

  await check('1. load without console errors; default is the DnB two-step', async () => {
    const { context, page, errors } = await open(browser);
    await page.waitForTimeout(500);
    const s = await getState(page);
    assert.strictEqual(s.bpm, 174);
    assert.strictEqual(pattern(byId(s, 'kick')), 'x.........x.....');
    assert.strictEqual(pattern(byId(s, 'snare')), '....x.......x...');
    assert.strictEqual(pattern(byId(s, 'hat')), 'x.x.x.x.x.x.x.x.');
    assert.strictEqual(pattern(byId(s, 'ghost')), '.......o.o......');
    assert.deepStrictEqual(s.layers.filter(l => l.on).map(l => l.id), ['kick', 'snare', 'hat', 'ghost']);
    assert.deepStrictEqual(errors, []);
    await context.close();
  });

  await check('2. grid and circle wedge editing stay in step', async () => {
    const { context, page, errors } = await open(browser);
    const dots = () => page.locator('#circle g[data-layer=kick] .dot').count();
    const cell = page.locator('#cell-kick-6');
    const expect = async (value, word, count) => {
      assert.strictEqual(byId(await getState(page), 'kick').steps[6], value, 'state ' + word);
      assert.strictEqual(await cell.getAttribute('aria-label'), 'Kick step 2.3, ' + word);
      assert.strictEqual(await cell.getAttribute('aria-pressed'), String(value > 0));
      assert.ok((await cell.getAttribute('class')).includes(word), 'cell class ' + word);
      assert.strictEqual(await dots(), count, 'kick dots when ' + word);
    };
    await expect(0, 'off', 2);
    await cell.click();
    await expect(1, 'loud', 3);
    await clickWedge(page, 6);
    await expect(2, 'soft', 3);
    assert.strictEqual(await page.locator('#circle g[data-layer=kick] .dot.soft').count(), 1);
    await clickWedge(page, 6);
    await expect(0, 'off', 2);
    assert.deepStrictEqual(errors, []);
    await context.close();
  });

  await check('3. every preset loads; Undo restores the previous state', async () => {
    const { context, page, errors } = await open(browser);
    const presets = await page.evaluate(() => window.__roundstep.PRESETS);
    assert.strictEqual(presets.length, 6);
    await page.click('#undo');
    assert.strictEqual(await page.textContent('#status'), 'Nothing to undo');
    for (let i = 0; i < presets.length; i++) {
      await page.click('#cell-kick-3'); // make the "previous state" distinctive
      const before = await getState(page);
      await page.selectOption('#preset', String(i));
      const s = await getState(page), p = presets[i];
      assert.strictEqual(s.bpm, p.bpm, p.name + ' bpm');
      assert.strictEqual(s.swing, p.swing, p.name + ' swing');
      assert.strictEqual(await page.inputValue('#bpm'), String(p.bpm));
      for (const l of s.layers) {
        assert.strictEqual(l.on, l.id in p.layers, p.name + ' ' + l.id + ' on');
        assert.strictEqual(pattern(l), p.layers[l.id] || '................', p.name + ' ' + l.id);
      }
      await page.click('#undo');
      const after = await getState(page);
      assert.deepStrictEqual([after.layers, after.bpm, after.swing], [before.layers, before.bpm, before.swing], p.name + ' undo');
      await page.selectOption('#preset', String(i));
    }
    assert.deepStrictEqual(errors, []);
    await context.close();
  });

  await check('4. randomKick: 200 runs obey the rules', async () => {
    const { context, page } = await open(browser);
    const runs = await page.evaluate(() => {
      const out = [];
      for (let i = 0; i < 200; i++) {
        const blocked = i % 2 ? [4, 12] : [2, 3, 8, 14];
        out.push({ blocked, steps: window.__roundstep.randomKick(blocked, Math.random) });
      }
      return out;
    });
    for (const { blocked, steps } of runs) {
      assert.strictEqual(steps.length, 16);
      assert.strictEqual(steps[0], 1);
      blocked.forEach(i => assert.strictEqual(steps[i], 0, 'blocked step ' + i));
      const hits = steps.filter(Boolean).length;
      assert.ok(hits >= 2 && hits <= 4, 'hits ' + hits);
    }
    const before = await getState(page);
    await page.click('#random');
    const after = await getState(page);
    assert.notStrictEqual(pattern(byId(after, 'kick')), pattern(byId(before, 'kick')));
    await page.click('#undo');
    assert.strictEqual(pattern(byId(await getState(page), 'kick')), pattern(byId(before, 'kick')));
    await context.close();
  });

  await check('5. MIDI bytes', async () => {
    const { context, page } = await open(browser);
    const m = parseMidi(await page.evaluate(() => Array.from(window.__roundstep.encodeMidi(window.__roundstep.state()))));
    assert.deepStrictEqual(m.header, { magic: 'MThd', format: 0, tracks: 1, ppq: 96 });
    assert.strictEqual(m.tempo, 344828);
    const ticks = note => m.ons.filter(e => e.note === note && e.vel === 110).map(e => e.tick);
    assert.deepStrictEqual(ticks(36), [0, 240]);
    assert.deepStrictEqual(ticks(38), [96, 288]);
    assert.ok(m.ons.every(e => e.ch === 10));
    assert.strictEqual(m.offs.length, m.ons.length);
    assert.strictEqual(m.end, 384);
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#export-midi')]);
    assert.strictEqual(download.suggestedFilename(), 'roundstep-174bpm.mid');
    assert.strictEqual(await page.textContent('#status'), 'Saved roundstep-174bpm.mid');
    await context.close();
  });

  await check('6. WAV header, length and audio content', async () => {
    const { context, page } = await open(browser);
    const b64 = await page.evaluate(async () => {
      const bytes = await window.__roundstep.renderWav(window.__roundstep.state(), 1);
      let s = '';
      for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
      return btoa(s);
    });
    const w = Buffer.from(b64, 'base64');
    assert.strictEqual(w.toString('ascii', 0, 4), 'RIFF');
    assert.strictEqual(w.toString('ascii', 8, 12), 'WAVE');
    assert.strictEqual(w.readUInt16LE(20), 1, 'PCM');
    assert.strictEqual(w.readUInt16LE(22), 2, 'stereo');
    assert.strictEqual(w.readUInt32LE(24), 44100);
    assert.strictEqual(w.readUInt16LE(34), 16);
    const data = w.readUInt32LE(40);
    assert.ok(Math.abs(data - Math.round(1.37931 * 44100) * 4) <= 4, 'data length ' + data);
    assert.strictEqual(w.length, 44 + data);
    const rms = (from, dur) => {
      const a = Math.round(from * 44100), n = Math.round(dur * 44100);
      let sum = 0;
      for (let i = a; i < a + n; i++) sum += (w.readInt16LE(44 + i * 4) / 32768) ** 2;
      return Math.sqrt(sum / n);
    };
    const step = 60 / 174 / 4;
    const first = rms(0, 0.05), tenth = rms(10 * step, 0.05), quiet = rms(15.2 * step, 0.7 * step);
    assert.ok(first > 0.05 && first > quiet * 5, `step 0 rms ${first}, quiet ${quiet}`);
    assert.ok(tenth > 0.05 && tenth > quiet * 5, `step 10 rms ${tenth}, quiet ${quiet}`);
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#export-wav')]);
    assert.strictEqual(download.suggestedFilename(), 'roundstep-174bpm-2bar.wav');
    await context.close();
    return `rms step0 ${first.toFixed(3)}, step10 ${tenth.toFixed(3)}, quiet ${quiet.toFixed(4)}`;
  });

  await check('7. zipStore output passes unzip -t', async () => {
    const { context, page } = await open(browser);
    const zip = await page.evaluate(() => Array.from(window.__roundstep.zipStore([
      { name: 'roundstep-174bpm.mid', bytes: window.__roundstep.encodeMidi(window.__roundstep.state()) },
      { name: 'second.bin', bytes: new Uint8Array(5000).map((_, i) => i * 7) }
    ])));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roundstep-'));
    const file = path.join(dir, 'test.zip');
    fs.writeFileSync(file, Buffer.from(zip));
    const out = execFileSync('unzip', ['-t', file]).toString();
    fs.rmSync(dir, { recursive: true });
    assert.ok(/No errors detected/.test(out), out);
    await context.close();
  });

  await check('8. Play for 3 s moves the centre label; Stop', async () => {
    const { context, page, errors } = await open(browser);
    const label = () => page.textContent('#centre-label');
    assert.strictEqual(await label(), '174');
    await page.click('#play');
    const seen = new Set();
    for (let i = 0; i < 30; i++) { await page.waitForTimeout(100); seen.add(await label()); }
    assert.ok(seen.size > 3 && [...seen].every(t => /^[1-4]\.[0234]$/.test(t)), 'labels ' + [...seen]);
    assert.ok(await page.locator('#playhead').isVisible() || await page.locator('#playhead').getAttribute('transform'));
    assert.strictEqual(await page.locator('.cell.now').count(), 4);
    await page.click('#play');
    assert.strictEqual(await label(), '174');
    assert.strictEqual(await page.locator('.cell.now').count(), 0);
    // space bar toggles too
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press('Space');
    assert.strictEqual(await page.textContent('#play'), '■ Stop');
    await page.keyboard.press('Space');
    assert.strictEqual(await page.textContent('#play'), '▶ Play');
    assert.deepStrictEqual(errors, []);
    await context.close();
    return seen.size + ' distinct step labels seen';
  });

  await check('9. screenshots; no horizontal scroll at 340px', async () => {
    for (const [width, height] of [[390, 844], [1280, 800]]) {
      const { context, page, errors } = await open(browser, { width, height });
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: path.join(SHOTS, `${width}x${height}.png`) });
      if (process.env.FULL) await page.screenshot({ path: path.join(process.env.FULL, `full-${width}.png`), fullPage: true });
      assert.deepStrictEqual(errors, []);
      await context.close();
    }
    const { context, page } = await open(browser, { width: 340, height: 700 });
    for (const id of ['ohat', 'clap', 'perc', 'sub']) await page.click('#add-' + id); // worst case: all layers
    await page.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(new Error('no')); });
    await page.click('#btn-share');
    await page.locator('#share-url').waitFor({ state: 'visible' });
    const size = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      outside: [...document.querySelectorAll('main button, main select, main input, main svg')]
        .filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.left < 0 || r.right > 340.5); })
        .map(e => e.id),
      cell: document.querySelector('.cell').getBoundingClientRect().toJSON()
    }));
    assert.ok(size.scroll <= 340, 'scrollWidth ' + size.scroll);
    assert.deepStrictEqual(size.outside, []);
    assert.ok(size.cell.height >= 32 && size.cell.width >= 24, JSON.stringify(size.cell));
    await context.close();
    return `cell at 340px: ${size.cell.width.toFixed(1)}x${size.cell.height.toFixed(0)}`;
  });

  await check('extra: claude host saves a .zip; a declined save is reported', async () => {
    const { context, page, errors } = await open(browser, undefined, () => {
      window.__saved = [];
      window.claude = { use: async () => ({ save: async f => {
        if (window.__decline) throw { code: 'declined' };
        window.__saved.push({ filename: f.filename, head: Array.from(f.data.slice(0, 4)) });
      } }) };
    });
    await page.click('#export-midi');
    assert.deepStrictEqual(await page.evaluate(() => window.__saved),
      [{ filename: 'roundstep-174bpm.zip', head: [80, 75, 3, 4] }]);
    assert.strictEqual(await page.textContent('#status'), 'Saved as a .zip — unzip to get the .mid');
    await page.evaluate(() => { window.__decline = true; });
    await page.click('#export-midi');
    assert.strictEqual(await page.textContent('#status'), 'Save cancelled');
    assert.deepStrictEqual(errors, []);
    await context.close();
  });

  await check('extra: state survives a reload; bad stored data falls back', async () => {
    const { context, page, errors } = await open(browser);
    await page.click('#cell-snare-2');
    await page.reload();
    await page.waitForFunction(() => window.__roundstep);
    assert.strictEqual(byId(await getState(page), 'snare').steps[2], 1);
    await page.evaluate(() => localStorage.setItem('roundstep.v1', '{"v":1,"layers":[]}'));
    await page.reload();
    await page.waitForFunction(() => window.__roundstep);
    assert.strictEqual(byId(await getState(page), 'snare').steps[2], 0);
    assert.deepStrictEqual(errors, []);
    await context.close();
  });

  /* ---------- launch additions ---------- */

  const ORIGIN = 'https://roundstep.test/';
  const ROOT = path.join(__dirname, '..');
  const TYPES = { '.html': 'text/html', '.json': 'application/json', '.js': 'text/javascript', '.png': 'image/png' };

  // the folder served as a pretend https site (nothing leaves the machine); beacons are captured, not sent
  async function openWeb({ config, hash = '', init, context } = {}) {
    const external = [], beacons = [], errors = [];
    if (!context) {
      context = await browser.newContext({ viewport: { width: 390, height: 844 }, acceptDownloads: true, serviceWorkers: 'block' });
      await context.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin + '/' !== ORIGIN) return isFontUrl(url.href) ? route.continue() : route.abort();
        const file = path.join(ROOT, url.pathname === '/' ? 'index.html' : url.pathname);
        if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
        return route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(file)] });
      });
    }
    const page = await context.newPage();
    page.on('request', r => { const u = r.url(); if (/^https?:/.test(u) && !u.startsWith(ORIGIN) && !isFontUrl(u)) external.push(u); });
    page.on('pageerror', e => errors.push(String(e)));
    await page.exposeFunction('__beacon', u => beacons.push(u));
    await page.addInitScript(cfg => {
      /* tests start from a blank config whatever index.html ships with */
      window.__roundstepConfig = Object.assign({ PUBLIC_URL: '', GOATCOUNTER_CODE: '', FEEDBACK_URL: '' }, cfg || {});
      window.Image = function () { return { set src(u) { window.__beacon(u); } }; };
    }, config || null);
    if (init) await page.addInitScript(init);
    await page.goto(ORIGIN + 'index.html' + hash);
    await page.waitForFunction(() => window.__roundstep);
    // event names (p=) of e=true beacons, once they have arrived
    const events = async () => {
      await page.waitForTimeout(150);
      return beacons.map(u => new URL(u).searchParams).filter(q => q.get('e') === 'true').map(q => q.get('p'));
    };
    return { context, page, errors, external, beacons, events };
  }
  const isFontUrl = u => /^https:\/\/fonts\.(googleapis|gstatic)\.com\//.test(u);
  const CFG = { GOATCOUNTER_CODE: 'testcode' };
  const shared = s => ({ bpm: s.bpm, swing: s.swing, layers: s.layers.map(l => ({ id: l.id, on: l.on, steps: l.steps })) });
  const download = async (page, id) => {
    await Promise.all([page.waitForEvent('download'), page.click(id)]);
  };

  // every layer on, all three step values in each
  const fullState = page => page.evaluate(() => {
    const s = JSON.parse(JSON.stringify(window.__roundstep.state()));
    s.bpm = 200; s.swing = 0.57;
    s.layers.forEach((l, i) => { l.on = true; l.steps = l.steps.map((_, k) => (k + i) % 3); });
    s.layers[7].steps.fill(2); // largest value a layer can encode
    return s;
  });

  await check('10. share payload round-trips every preset and a full mixed pattern', async () => {
    const { context, page } = await open(browser);
    const states = [await fullState(page)];
    for (let i = 0; i < 6; i++) {
      await page.selectOption('#preset', String(i));
      states.push(await getState(page));
    }
    let longest = 0;
    for (const s of states) {
      const [payload, back] = await page.evaluate(s => {
        const p = window.__roundstep.encodeShare(s);
        return [p, window.__roundstep.decodeShare('#p=' + p)];
      }, s);
      assert.ok(/^[0-9a-z.]+$/.test(payload), 'URL-safe: ' + payload);
      assert.ok(payload.length < 200, 'length ' + payload.length);
      longest = Math.max(longest, payload.length);
      assert.deepStrictEqual(back, shared(s));
    }
    await context.close();
    return 'longest payload ' + longest + ' chars';
  });

  await check('11. garbage and truncated links are ignored', async () => {
    const { context, page, errors } = await open(browser);
    const good = await page.evaluate(s => window.__roundstep.encodeShare(s), await fullState(page));
    const bad = ['', '#', '#p=', '#p=hello', '#p=%E0%A4%A', '#x=1', '#p=2' + good.slice(1), '#p=' + good + 'a',
      '#p=1.59.0.01.' + '0'.repeat(40), '#p=1.201.0.01.' + '0'.repeat(40), '#p=1.120.61.01.' + '0'.repeat(40),
      '#p=1.120.0.00.' + '0'.repeat(40), '#p=1.120.0.01.' + 'z'.repeat(40)];
    for (let n = 1; n < good.length; n++) bad.push('#p=' + good.slice(0, n));
    const decoded = await page.evaluate(list => list.filter(h => window.__roundstep.decodeShare(h) !== null), bad);
    assert.deepStrictEqual(decoded, []);
    const start = shared(await getState(page));
    for (const hash of ['#p=hello', '#p=' + good.slice(0, 30)]) {
      const p = await context.newPage();
      p.on('pageerror', e => errors.push(String(e)));
      await p.goto(URL_ + hash);
      await p.waitForFunction(() => window.__roundstep);
      assert.deepStrictEqual(shared(await getState(p)), start);
      await p.close();
    }
    assert.deepStrictEqual(errors, []);
    await context.close();
    return bad.length + ' bad hashes';
  });

  await check('12. opening a link shows its pattern, beats stored data, is undoable; hashchange works', async () => {
    const probe = await open(browser);
    const full = await fullState(probe.page);
    const payload = await probe.page.evaluate(s => window.__roundstep.encodeShare(s), full);
    await probe.context.close();

    const first = await openWeb({ config: CFG });
    await first.page.click('#cell-snare-2'); // the visitor's own stored loop
    const own = shared(await getState(first.page));
    await first.page.close();

    const { context, page, errors, events } = await openWeb({ config: CFG, context: first.context, hash: '#p=' + payload });
    assert.deepStrictEqual(shared(await getState(page)), shared(full));
    assert.strictEqual(await page.evaluate(() => location.hash), '');
    assert.deepStrictEqual(await events(), ['open-shared']);
    await page.click('#undo');
    assert.deepStrictEqual(shared(await getState(page)), own);
    await page.evaluate(p => { location.hash = 'p=' + p; }, payload);
    await page.waitForFunction(() => location.hash === '');
    assert.deepStrictEqual(shared(await getState(page)), shared(full));
    await page.reload();
    await page.waitForFunction(() => window.__roundstep);
    assert.deepStrictEqual(shared(await getState(page)), shared(full), 'kept after reload');
    assert.deepStrictEqual(errors, []);
    await context.close();

    const file = await browser.newPage(); // the same over file://
    await file.goto(URL_ + '#p=' + payload);
    await file.waitForFunction(() => window.__roundstep);
    assert.deepStrictEqual(shared(await getState(file)), shared(full));
    await file.close();
  });

  await check('13. beacons for pageview, play, edit, preset, random kick, export and share', async () => {
    const { context, page, errors, beacons, events, external } = await openWeb({ config: CFG });
    await page.waitForTimeout(150);
    const view = beacons.map(u => new URL(u)).find(u => !u.searchParams.has('e'));
    assert.strictEqual(view.origin + view.pathname, 'https://testcode.goatcounter.com/count');
    assert.strictEqual(view.searchParams.get('p'), '/index.html');
    assert.ok(/^\d+,\d+,1$/.test(view.searchParams.get('s')) && view.searchParams.has('r') && view.searchParams.has('rnd'));
    for (let i = 0; i < 4; i++) await page.click('#play'); // twice on, twice off
    await page.click('#cell-kick-3');
    await page.click('#cell-kick-5');
    await page.selectOption('#preset', '4');
    await page.click('#random');
    await download(page, '#export-midi');
    await download(page, '#export-wav');
    await page.click('#btn-share');
    assert.deepStrictEqual((await events()).sort(), ['edit', 'export-midi', 'export-wav', 'play',
      'preset-uk-garage-2-step', 'random-kick', 'share-link', 'visit-day-1']);
    assert.deepStrictEqual(external, []);
    assert.deepStrictEqual(errors, []);
    await context.close();
  });

  await check('14. visit days: day-1, then day-2, then day-3plus, once per day', async () => {
    const { context, page, events } = await openWeb({ config: CFG });
    const visits = () => page.evaluate(() => JSON.parse(localStorage.getItem('roundstep.visits')));
    const reload = async () => { await page.reload(); await page.waitForFunction(() => window.__roundstep); };
    const age = () => page.evaluate(() => {
      const v = JSON.parse(localStorage.getItem('roundstep.visits'));
      v.last = '2000-01-01';
      localStorage.setItem('roundstep.visits', JSON.stringify(v));
    });
    assert.deepStrictEqual(await events(), ['visit-day-1']);
    assert.strictEqual((await visits()).days, 1);
    await reload();
    assert.deepStrictEqual(await events(), ['visit-day-1']);
    await age(); await reload();
    assert.deepStrictEqual(await events(), ['visit-day-1', 'visit-day-2']);
    await age(); await reload();
    await age(); await reload();
    assert.deepStrictEqual(await events(), ['visit-day-1', 'visit-day-2', 'visit-day-3plus', 'visit-day-3plus']);
    const v = await visits();
    assert.deepStrictEqual(Object.keys(v).sort(), ['days', 'first', 'last']);
    assert.strictEqual(v.days, 4);
    assert.ok(/^\d{4}-\d\d-\d\d$/.test(v.first) && /^\d{4}-\d\d-\d\d$/.test(v.last));
    await context.close();
  });

  await check('15. nothing is requested with empty config, Do Not Track, the claude host or file://', async () => {
    const use = async page => {
      await page.click('#play'); await page.click('#play');
      await page.click('#cell-kick-3');
      await page.selectOption('#preset', '1');
      await download(page, '#export-midi');
    };
    const cases = {
      'empty config': {},
      'Do Not Track': { config: CFG, init: () => Object.defineProperty(navigator, 'doNotTrack', { value: '1' }) },
      'claude host': { config: CFG, init: () => { window.claude = { use: async () => ({ save: async () => {} }) }; } }
    };
    for (const [name, options] of Object.entries(cases)) {
      const { context, page, beacons, external } = await openWeb(options);
      if (name === 'claude host') {
        await page.click('#play'); await page.click('#export-midi');
        assert.ok(await page.locator('#btn-share').isHidden(), 'share hidden without PUBLIC_URL');
      } else await use(page);
      await page.waitForTimeout(150);
      assert.deepStrictEqual([beacons, external], [[], []], name);
      await context.close();
    }
    // file:// with the real Image: no request but fonts, with the default config and with a code set
    for (const init of [undefined, () => { window.__roundstepConfig = { GOATCOUNTER_CODE: 'testcode' }; }]) {
      const context = await browser.newContext({ acceptDownloads: true });
      const page = await context.newPage(), requests = [];
      page.on('request', r => { if (/^(https?|wss?):/.test(r.url()) && !isFontUrl(r.url())) requests.push(r.url()); });
      if (init) await page.addInitScript(init);
      await page.goto(URL_);
      await page.waitForFunction(() => window.__roundstep);
      await use(page);
      await page.click('#btn-share');
      await page.waitForTimeout(200);
      assert.deepStrictEqual(requests, []);
      await context.close();
    }
  });

  await check('16. share button: copies the link; on failure shows it for copying by hand', async () => {
    const stub = fail => `Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: t => { window.__copied = t; return ${fail} ? Promise.reject(new Error('denied')) : Promise.resolve(); } } });`;
    const ok = await openWeb({ init: stub(false) });
    await ok.page.click('#btn-share');
    const link = await ok.page.evaluate(() => window.__copied);
    assert.ok(link.startsWith(ORIGIN + 'index.html#p=1.174.'), link);
    assert.strictEqual(await ok.page.textContent('#status'), 'Link copied');
    assert.ok(await ok.page.locator('#share-url').isHidden());
    await ok.context.close();

    const no = await openWeb({ config: { PUBLIC_URL: 'https://example.invalid/r/' }, init: stub(true) });
    await no.page.click('#btn-share');
    const input = no.page.locator('#share-url');
    await input.waitFor({ state: 'visible' });
    const value = await input.inputValue();
    assert.ok(value.startsWith('https://example.invalid/r/#p=1.'), value);
    assert.strictEqual(await input.evaluate(e => e.readOnly && document.activeElement === e && e.value.slice(e.selectionStart, e.selectionEnd)), value);
    await no.page.click('#cell-kick-3');
    assert.ok(await input.isHidden(), 'stale link is put away after an edit');
    assert.deepStrictEqual(no.errors, []);
    await no.context.close();
  });

  await check('17. tagline, first-visit hint, feedback link', async () => {
    const { context, page, errors } = await openWeb();
    assert.ok(await page.locator('.tagline').isVisible());
    assert.ok(await page.locator('#hint').isVisible());
    assert.strictEqual(await page.locator('#link-feedback').count(), 0);
    const top = () => page.locator('#circle').boundingBox().then(b => b.y);
    const before = await top();
    await page.click('#cell-kick-3');
    assert.ok(await page.locator('#hint').isHidden());
    assert.strictEqual(await top(), before, 'no layout shift');
    await page.reload();
    await page.waitForFunction(() => window.__roundstep);
    assert.ok(await page.locator('#hint').isHidden(), 'remembered');
    assert.deepStrictEqual(errors, []);
    await context.close();

    for (const dismiss of ['#play', '#hint-close']) {
      const x = await openWeb();
      await x.page.click(dismiss);
      assert.ok(await x.page.locator('#hint').isHidden(), dismiss);
      await x.context.close();
    }
    const linked = await openWeb({ config: { FEEDBACK_URL: 'https://example.invalid/form' } });
    const a = linked.page.locator('#link-feedback');
    assert.deepStrictEqual(await a.evaluate(e => [e.href, e.target, e.rel]), ['https://example.invalid/form', '_blank', 'noopener']);
    await linked.context.close();
    const http = await openWeb({ config: { FEEDBACK_URL: 'javascript:alert(1)' } });
    assert.strictEqual(await http.page.locator('#link-feedback').count(), 0);
    await http.context.close();
  });

  await check('18. service worker: fresh page when online, cached page when offline', async () => {
    const http = require('http');
    let version = 'one';
    const server = http.createServer((req, res) => {
      const name = new URL(req.url, 'http://x').pathname.slice(1) || 'index.html';
      const file = path.join(ROOT, name);
      if (!fs.existsSync(file)) { res.writeHead(404); return res.end(); }
      let body = fs.readFileSync(file);
      if (name === 'index.html') body = body.toString().replace('<title>', `<meta name="v" content="${version}"><title>`);
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)], 'Cache-Control': 'max-age=600' });
      res.end(body);
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const context = await browser.newContext();
    const page = await context.newPage();
    const base = `http://127.0.0.1:${server.address().port}/`;
    const served = () => page.getAttribute('meta[name=v]', 'content');
    await page.goto(base);
    // the app itself only registers on https, so register here
    await page.evaluate(async () => { await navigator.serviceWorker.register('sw.js'); await navigator.serviceWorker.ready; });
    await page.reload();
    assert.ok(await page.evaluate(() => !!navigator.serviceWorker.controller), 'controlled');
    version = 'two';
    await page.reload();
    assert.strictEqual(await served(), 'two');
    server.closeAllConnections();
    await new Promise(r => server.close(r));
    await page.reload();
    assert.strictEqual(await served(), 'two');
    await page.waitForFunction(() => window.__roundstep);
    await context.close();
  });

  await browser.close();
  if (fontFailures.size) console.log('note: Google Fonts could not be loaded; fallback fonts were used');
  const failed = results.filter(r => !r).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
