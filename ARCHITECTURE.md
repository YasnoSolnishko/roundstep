# Roundstep — architecture (stage 1)

A circular 16-step drum loop maker. One bar of 16th notes is drawn as a clock face; each drum layer is a coloured shape joining its hits. The same pattern is shown as a step grid below. The user taps to edit, hears it loop, and exports MIDI / WAV.

Stage 2 implements exactly this document. Where it is silent, pick the simplest option.

## 1. Deliverables

```
loop-maker/
  index.html      the whole app: HTML + CSS + JS inline, no build, no JS libraries
  manifest.json   web-app manifest (name, icons as inline-SVG data URIs, display: standalone)
  sw.js           cache-first service worker for index.html + manifest.json
  test/           Node/Playwright checks (section 10)
```

`index.html` must work in three hosts:
1. Opened as a file or from any static host (future Capacitor shell for iOS/Android).
2. Inside a sandboxed claude.ai artifact frame (strict CSP; see section 8).
3. Installed to a phone home screen.

Hard rules for all three: no network requests except Google Fonts CSS; no `alert/confirm/prompt`; audio starts only inside a tap handler; every storage call in `try/catch`.

## 2. Screen

Portrait phone first (min width 340px). `html, body {height:100%}`, never `100vh`. Side gutter ≥ 16px. At ≥ 900px wide: two columns (circle left, everything else right).

Top to bottom:

1. **Top bar** — wordmark "Roundstep"; Play/Stop button (large, the one accent-filled control); BPM: `−` button, number input (60–200, default 174), `+` button; Swing slider 0–60 %.
2. **Circle** (section 4).
3. **Layer chips** — one chip per active layer (colour dot + name; tap selects; selected chip is outlined in its colour; muted chip is dimmed). After them, dashed chips `+ Open hat`, `+ Clap`… for inactive layers; tap adds the layer and selects it.
4. **Selected-layer bar** — Mute toggle, Solo toggle, Volume slider (0–100), Remove (hidden for kick).
5. **Step grid** (section 5).
6. **Actions** — Preset `<select>`; "Random kick"; "Undo"; "Clear layer"; "Export MIDI"; "Export WAV" with a bars `<select>` (1/2/4). A one-line status region (`aria-live="polite"`) reports results ("Saved roundstep-174bpm.mid", "Nothing to undo").

Every control has a stable `id`. Visible keyboard focus. Space bar toggles play when focus is not in an input. Respect `prefers-reduced-motion` (no pulse animation; playhead still moves).

## 3. Visual design

Single dark theme by choice (set `color-scheme: dark`, explicit body background). Must not copy the reference video's look or branding.

```css
:root{
  --bg:#15121c; --panel:#1f1a29; --line:#342c44;
  --text:#efe9f7; --dim:#9a8fb0; --accent:#ff6b4a;   /* accent = kick colour */
  --font-display:"Unbounded",system-ui,sans-serif;
  --font-ui:"JetBrains Mono",ui-monospace,Menlo,monospace;
  /* layout: one column, circle is the hero, concentric ring per layer */
}
```

Fonts: Google Fonts link for Unbounded (500, 800) and JetBrains Mono (400, 700). Unbounded only for the wordmark and the BPM number. `font-variant-numeric: tabular-nums` on numbers.

Layer colours:

| id | name | colour | MIDI | default vel |
|---|---|---|---|---|
| kick | Kick | #ff6b4a | ch10 note 36 | loud |
| snare | Snare | #ffd166 | ch10 note 38 | loud |
| hat | Hat | #5ee6c8 | ch10 note 42 | loud |
| ghost | Ghost snare | #c9a3ff | ch10 note 38 | soft |
| ohat | Open hat | #6cc7ff | ch10 note 46 | loud |
| clap | Clap | #ff8fc7 | ch10 note 39 | loud |
| perc | Rim | #b8e05a | ch10 note 37 | loud |
| sub | Sub | #8f8cff | ch1 note 33 | loud |

Order above is the fixed display order. Kick, snare, hat, ghost are active by default.

## 4. Circle

Inline SVG, `viewBox="0 0 400 400"`, centre (200,200), width 100 % up to 460px.

- Step `i` (0–15) sits at angle `-90° + i·22.5°` (step 0 at 12 o'clock, clockwise).
- Step labels outside the ring at r=182: `1.0 1.2 1.3 1.4 2.0 2.2 …` i.e. `beat + "." + (sub===0 ? 0 : sub+1)`. Beat labels (`x.0`) bright, others dim.
- **Concentric rings**: active layer `k` (0-based among active layers, in display order) uses radius `r = 160 − k·gap`, `gap = min(18, 100/(n−1))`. A faint guide circle per ring. This keeps stacked hits readable; it is the main visual difference from the reference.
- Per layer: a `<polygon>` through its hit points in step order (stroke = layer colour, fill = same at 0.10 opacity; with 2 hits it is a line, with 1 no polygon), then a dot per hit: loud = filled r 7, soft = hollow r 5 (stroke 2). Muted/un-soloed layers at 0.25 opacity. Selected layer drawn last, stroke width 2.5 (others 1.5).
- **Tap targets**: 16 invisible pie wedges (`<path>`, centre to r=195, ±11.25° around each step), `aria-hidden`. Tap cycles the selected layer's step (section 6). The grid is the accessible path.
- **Playhead**: a line from centre to r=170, rotated in `requestAnimationFrame`. Hidden when stopped.
- **Hit flash**: dots on the current step get class `hot` (scale 1.5 + glow, 120 ms ease-out).
- Centre: current step label (e.g. `3.3`) while playing, BPM when stopped.

Rebuild the SVG contents on any pattern/layer change (`renderCircle()`); the rAF loop only moves the playhead and toggles `hot`.

## 5. Step grid

One row per active layer: a fixed 64px label (colour dot + short name, tap selects the layer) and 16 `<button>` cells in four groups of four (extra gap between groups, beats 1 and 3 groups slightly lighter background). Cell min height 32px. States: off (panel colour), loud (solid layer colour), soft (layer colour at 45 % with inset border). `aria-label="Kick step 3.3, loud"`, `aria-pressed`. Current step column gets a highlight class while playing. Tapping a cell also selects that layer.

## 6. State and editing

```js
state = {
  v: 1,
  bpm: 174,            // 60–200 integer
  swing: 0,            // 0–0.6
  selected: "kick",
  layers: [            // always all 8, fixed order
    { id:"kick", on:true, muted:false, solo:false, vol:0.9, steps:[/*16 of 0|1|2*/] }, …
  ]
}
```

Step values: `0` off, `1` loud, `2` soft. Tap cycle: off → layer default velocity → the other velocity → off.

- `audible(layer) = layer.on && !layer.muted && (noLayerIsSolo || layer.solo)`.
- Every pattern mutation calls `commit(mutator)`: push `JSON.stringify(state.layers)` on an undo stack (max 50), mutate, `save()`, `render()`.
- `save()`: `localStorage.setItem("roundstep.v1", JSON.stringify(state))` in try/catch.
- Boot order: `window.claude?.hot` data → localStorage → DnB two-step preset. Register `window.claude?.hot?.snapshot(() => state)`; boot with `hot.ready(start)` when present, else `start({})`. Validate loaded data (16-length arrays, known ids); fall back to the preset on any mismatch.
- The app opens showing the DnB two-step preset, never an empty grid.

### Presets

Pattern strings: `x` loud, `o` soft, `.` off. A preset sets bpm, swing, which layers are on, and their steps (undoable).

| Preset | BPM | Swing | Layers |
|---|---|---|---|
| DnB two-step | 174 | 0 | kick `x.........x.....` snare `....x.......x...` hat `x.x.x.x.x.x.x.x.` ghost `.......o.o......` |
| Four on the floor | 124 | 0 | kick `x...x...x...x...` clap `....x.......x...` hat `xoxoxoxoxoxoxoxo` ohat `..x...x...x...x.` |
| Breakbeat | 135 | 0 | kick `x.x.......xx....` snare `....x.......x...` ghost `.......o.o.....o` hat `x.x.x.x.x.x.x.x.` |
| Half-time | 140 | 0 | kick `x..x..........x.` snare `........x.......` hat `x.x.x.x.x.x.x.x.` sub `x..x..........x.` |
| UK garage 2-step | 132 | 0.3 | kick `x..x......x.....` clap `....x.......x...` hat `..x...x...x...x.` perc `.......o.....o..` |
| Trap | 140 | 0 | kick `x......x..x.....` clap `........x.......` hat `x.x.x.x.x.xxx.x.` sub `x......x..x.....` |

### Random kick

Pure function `randomKick(blockedSteps, rng) -> steps[16]`:
- step 0 is always loud;
- blocked = steps where snare or clap (if on) is loud;
- pick 1–3 more steps from the unblocked rest, without replacement, weights: `i%4===2` → 3, odd `i` → 2, `i%4===0` → 1;
- result must differ from the current kick pattern (re-roll up to 10 times).
Applied through `commit`, so Undo restores the previous kick.

## 7. Audio engine

`AudioContext` created lazily on the first Play tap (`webkitAudioContext` fallback), `resume()` each time. Chain: voices → per-layer gain (vol) → master gain 0.8 → `DynamicsCompressor` → destination.

### Voices

One function used for both live and offline rendering: `trigger(ctx, dest, layerId, time, gain)`; velocity gain: loud 1.0, soft 0.35. A 1-second white-noise buffer is cached per context (`WeakMap`). All envelopes use `setValueAtTime` + `exponentialRampToValueAtTime` to 0.001, then stop the source.

| Voice | Recipe |
|---|---|
| kick | sine 150→45 Hz over 0.12 s, amp decay 0.35 s; plus 10 ms noise click through 2 kHz highpass at 0.3 |
| snare | noise through 1.8 kHz highpass, decay 0.18 s; plus triangle 190→140 Hz, decay 0.10 s at 0.5 |
| ghost | snare recipe, noise decay 0.09 s, no tone |
| hat | noise through 7 kHz highpass, decay 0.04 s, gain 0.5 |
| ohat | same, decay 0.28 s, gain 0.4 |
| clap | noise through 1.2 kHz bandpass (Q 1); three 10 ms bursts at 0/12/24 ms then a 0.15 s tail |
| perc | triangle 420 Hz + 1.6 kHz bandpassed noise, decay 0.05 s |
| sub | sine 55 Hz, 5 ms attack, decay 0.30 s |

### Scheduler (look-ahead)

- `stepDur = 60 / bpm / 4`. Swing delays odd steps by `swing · stepDur · 0.5`.
- On Play: `nextTime = ctx.currentTime + 0.06`, `step = 0`, `setInterval(tick, 25)`.
- `tick`: while `nextTime < ctx.currentTime + 0.1`: schedule every audible layer's hit for `step` at `nextTime + swingOffset(step)`; push `{step, time}` onto a visual queue; `nextTime += stepDur` (read bpm fresh, so tempo changes apply on the next step); `step = (step+1) % 16`.
- rAF loop: drop queue entries older than the newest one with `time <= ctx.currentTime`; playhead angle = `(step + (now − time)/stepDur) / 16 · 360`. Drives `hot` classes and the grid column highlight. No timing comes from `setInterval` or rAF, so there is no drift.
- Stop: clear interval, hide playhead, clear queue. Edits while playing are heard on the next pass (scheduler reads live state).
- On `visibilitychange` to hidden: stop.

## 8. Export

Two pure encoders, no DOM:

**`encodeMidi(state) -> Uint8Array`** — Standard MIDI File format 0, 96 PPQ. Track: tempo meta (`FF 51 03`, µs per quarter = `round(60e6/bpm)`), time signature 4/4, then for each audible layer and hit: note-on at `step·24 + swingTicks` (swingTicks = `round(swing·12)` on odd steps), note-off 12 ticks later. Velocity loud 110, soft 50. Drums on channel 10 (`0x99/0x89`), sub on channel 1 (`0x90/0x80`). Events sorted by tick (offs before ons at equal tick), delta times as VLQ, end-of-track at tick 384 so the clip is exactly one bar.

**`renderWav(state, bars) -> Promise<Uint8Array>`** — `OfflineAudioContext(2, ceil((L+0.5)·44100), 44100)` with `L = bars·16·stepDur`; schedule with the same `trigger` and the same master chain; after rendering, add the 0.5 s tail onto the start of the buffer and cut at `L`, so the file loops seamlessly. Encode 16-bit PCM WAV, clamp to ±1.

**`zipStore(files) -> Uint8Array`** — minimal ZIP writer, method 0 (stored), CRC-32, local headers + central directory + end record. Needed for host 2 below.

**`saveFile(filename, bytes, mime)`**:
- If `window.claude?.use` exists: `const d = await claude.use("downloads")`. The artifact frame blocks `<a download>`, and its allowlist has **no `.mid` or `.wav`** but does have `.zip`. So wrap the file: `d.save({filename: base + ".zip", data: zipStore([{name: filename, bytes}])})`. If `d` is null or the call rejects, report the error code in the status line (`declined` → "Save cancelled"). Call from the click handler.
- Otherwise: `Blob` + object URL + temporary `<a download>`, revoke after 1 s.
- Filenames: `roundstep-<bpm>bpm.mid`, `roundstep-<bpm>bpm-<bars>bar.wav`.

The status line tells the user when a file was zipped ("Saved as a .zip — unzip to get the .mid").

## 9. Installable app and the path to iOS / Android

- `<link rel="manifest" href="manifest.json">`, `theme-color`, `apple-mobile-web-app-capable`, viewport `width=device-width, initial-scale=1` (no `viewport-fit=cover`).
- Register `sw.js` only when `location.protocol === "https:"` and `!window.claude`, inside try/catch. In the artifact frame this is skipped.
- `<title>Roundstep loop maker</title>` followed by `<meta name="claude:search" content="…">` (2–4 plain sentences describing the page).
- Later native apps: wrap this folder with Capacitor (`webDir` = this folder). Only `saveFile` changes (Capacitor Filesystem + Share plugins). Keep all host differences inside `saveFile` and the service-worker registration so nothing else needs touching.

## 10. Code layout inside index.html

One `<script>` (classic, no modules so it runs from `file://`), sections in this order, each a small group of functions:

1. `LAYERS`, `PRESETS`, constants
2. state: `defaultState`, `load`, `save`, `commit`, `undo`, `applyPreset`, `randomKick`
3. audio: `getCtx`, `noiseBuffer`, `trigger`, `buildMaster`
4. transport: `play`, `stop`, `tick`, `frame`
5. render: `renderCircle`, `renderGrid`, `renderChips`, `renderLayerBar`, `render`
6. export: `encodeMidi`, `renderWav`, `encodeWav`, `crc32`, `zipStore`, `saveFile`
7. events + boot

Expose `window.__roundstep = { state: () => state, encodeMidi, renderWav, zipStore, randomKick, PRESETS }` for tests.

## 11. Verification (stage 2 must run these)

Playwright is pre-installed (`require('playwright')`, `chromium.launch()` with no options; do not install it). Tests in `test/check.js`, run with `node test/check.js`, loading `file://…/index.html`:

1. No console errors on load. Default pattern: kick steps 0 and 10, snare 4 and 12, hats on even steps, ghosts 7 and 9 (soft).
2. Click grid cell kick/6 → state changes, circle gains a kick dot; click the wedge for step 6 → cycles to soft, then off; grid matches each time.
3. Each preset loads its BPM and patterns. Undo restores the previous state.
4. `randomKick`: 200 runs — step 0 always set, never on a blocked step, 2–4 hits total.
5. MIDI: parse the bytes — header `MThd`, format 0, 96 PPQ, tempo 344828 µs at 174 BPM, kick note 36 at ticks 0 and 240, snare 38 at 96 and 288, end-of-track at 384.
6. WAV (1 bar, 174 BPM): `RIFF/WAVE` header, 44100 Hz, 16-bit stereo, data length = `round(1.37931·44100)·4` bytes ±4; RMS in the 50 ms after 0 s and after step 10 is well above the RMS in a silent-ish window.
7. `zipStore`: write the result to disk and confirm `unzip -t` passes.
8. Press Play (click), wait 3 s, confirm the centre label changes and no errors; press Stop.
9. Screenshots at 390×844 and 1280×800 saved to `test/shots/`; no horizontal page scroll at 340px wide.

Not testable here: real-phone audio latency and the iOS silent switch.

## Launch additions

For public hosting on GitHub Pages. Where this differs from sections 1 and 9, this section wins.

- **Config**: `CONFIG = { PUBLIC_URL, GOATCOUNTER_CODE, FEEDBACK_URL }`, all empty by default. Tests override it with `window.__roundstepConfig`. `IS_CLAUDE` marks the artifact host.
- **Share links**: `#p=1.<bpm>.<swing %>.<on mask, 2 hex>.<40 chars>`; each layer's 16 steps are a base-3 number (step 0 lowest) in 5 base-36 chars. Carries bpm, swing, layers on and steps; volume, mute and solo reset. Opening one is a single undoable change, then the hash is removed.
- **Analytics**: GoatCounter image beacon, only over https, with a code set, outside claude.ai and without Do Not Track. Pageview, visit day (`roundstep.visits`), and events `play`, `edit`, `preset-<slug>`, `random-kick`, `export-midi`, `export-wav`, `share-link`, `open-shared`. No cookies or identifiers. This is the one exception to the "no network requests" rule.
- **Page**: tagline, first-visit hint (`roundstep.hint`), Feedback link, social preview tags, PNG icon.
- **Hosting**: `.github/workflows/pages.yml`; `sw.js` is network-first for the page and cache-first for the rest.
- **Images**: `node tools/make-images.js`.
