/**
 * Renders a math question ("9 + 9 = ?") as a distorted SVG image.
 *
 * Characters are drawn as hand-built stroke paths, not <text>, so the question
 * never appears as readable text in the HTTP response or the DOM. Each glyph
 * gets random rotation/offset/scale, with noise curves and dots behind and in
 * front. This stops simple scrapers; it is not meant to beat OCR on its own.
 */

// Stroke paths on a 10 x 16 grid (x: 0..10, y: 0..16).
const GLYPHS = {
  '0': 'M5 1C9 1 10 5 10 8S9 15 5 15 0 11 0 8 1 1 5 1Z',
  '1': 'M2 4L6 1V15M2 15H10',
  '2': 'M0 4C1 0 9 0 9 4S1 11 0 15H10',
  '3': 'M0 2H9L4 7C9 7 10 10 9 13S2 16 0 13',
  '4': 'M7 15V1L0 11H10',
  '5': 'M9 1H1L0 7C4 5 10 6 10 10S3 16 0 13',
  '6': 'M8 1C3 2 0 6 0 10S3 15 5 15 10 13 10 10 8 6 5 6 1 7 0 9',
  '7': 'M0 1H10L4 15',
  '8': 'M5 1C1 1 1 7 5 7S9 1 5 1ZM5 7C0 7 0 15 5 15S10 7 5 7Z',
  '9': 'M10 6C10 3 8 1 5 1S0 3 0 5.5 2 10 5 10 10 8 10 6C10 11 7 15 2 15',
  '+': 'M5 4V12M1 8H9',
  '-': 'M1 8H9',
  '=': 'M1 6H9M1 10H9',
  '?': 'M1 4C1 0 9 0 9 4S5 7 5 10M5 14V15',
};

const W = 140;
const H = 40;

const rnd = (min, max) => min + Math.random() * (max - min);
const f = (n) => n.toFixed(1);

function noiseCurve(color, width) {
  const y1 = rnd(4, H - 4);
  const y2 = rnd(4, H - 4);
  return '<path d="M' + f(rnd(-5, 10)) + ' ' + f(y1)
    + 'C' + f(rnd(30, 60)) + ' ' + f(rnd(-10, H + 10)) + ' ' + f(rnd(80, 110)) + ' ' + f(rnd(-10, H + 10))
    + ' ' + f(rnd(W - 10, W + 5)) + ' ' + f(y2) + '" stroke="' + color + '" stroke-width="' + width + '" fill="none"/>';
}

/** @param {string} text e.g. "9+9=?" (use '-' for minus) */
function renderCaptchaSvg(text) {
  // Group into tokens ("12", "+", "9", "=", "?") so tokens get wider spacing
  // than the digits inside a number, like "12 + 9 = ?".
  const tokens = text.match(/\d+|[^\d]/g) || [];
  const glyphW = 10 * 1.25;
  const digitGap = 2.5;
  const tokenGap = 9;
  const tokenW = (t) => t.length * glyphW + (t.length - 1) * digitGap;
  const total = tokens.reduce((sum, t) => sum + tokenW(t), 0) + (tokens.length - 1) * tokenGap;
  let x = (W - total) / 2;

  const parts = [];
  parts.push('<rect width="' + W + '" height="' + H + '" fill="#eef2f9"/>');

  // Background noise.
  for (let i = 0; i < 3; i++) parts.push(noiseCurve('#b9c6de', f(rnd(0.8, 1.4))));
  for (let i = 0; i < 26; i++) {
    parts.push('<circle cx="' + f(rnd(0, W)) + '" cy="' + f(rnd(0, H)) + '" r="' + f(rnd(0.4, 1.1))
      + '" fill="#9fb0cf" opacity="' + f(rnd(0.4, 0.9)) + '"/>');
  }

  // Glyphs.
  tokens.forEach((t, ti) => {
    t.split('').forEach((ch, ci) => {
      const d = GLYPHS[ch];
      if (d) {
        const s = rnd(1.15, 1.3);
        const y = (H - 16 * s) / 2 + rnd(-2.5, 2.5);
        const rot = rnd(-14, 14);
        parts.push('<path d="' + d + '" transform="translate(' + f(x + rnd(-1, 1)) + ' ' + f(y) + ') rotate('
          + f(rot) + ' 5 8) scale(' + s.toFixed(2) + ')" stroke="#0a1f4d" stroke-width="' + f(rnd(2.1, 2.5))
          + '" stroke-linecap="round" stroke-linejoin="round" fill="none" vector-effect="non-scaling-stroke"/>');
      }
      x += glyphW + (ci < t.length - 1 ? digitGap : 0);
    });
    if (ti < tokens.length - 1) x += tokenGap;
  });

  // Foreground noise crossing the characters.
  for (let i = 0; i < 2; i++) parts.push(noiseCurve('#7f93b8', f(rnd(0.6, 1))));

  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H
    + '" viewBox="0 0 ' + W + ' ' + H + '">' + parts.join('') + '</svg>';
  return 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
}

module.exports = { renderCaptchaSvg };
