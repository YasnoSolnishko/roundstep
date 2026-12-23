# Roundstep

A circular 16-step drum loop maker. Draw a loop on a clock face or a step grid, hear it,
share it as a link, and export MIDI or WAV. One HTML file, no libraries, no build step.

## Run locally

Open `index.html` in a browser. To try it as a hosted site: `python3 -m http.server`,
then visit http://localhost:8000/.

## Test

`node test/check.js` (needs Node and Playwright with Chromium, plus `unzip`).
`node tools/make-images.js` re-renders `og.png` and `apple-touch-icon.png`.

## Configure before publishing

Fill in `CONFIG` at the top of the script in `index.html`; each value may stay empty:

- `PUBLIC_URL`: the site address with a trailing slash, used for share links.
- `GOATCOUNTER_CODE`: the `<code>` in `<code>.goatcounter.com`; empty means no analytics.
- `FEEDBACK_URL`: an `https://` link for the Feedback footer link.

Also replace `__PUBLIC_URL__` in the `og:url` and `og:image` tags with the same address.
Pushing to `main` deploys through `.github/workflows/pages.yml` (Pages source: GitHub Actions).
