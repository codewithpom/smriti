// Result card for a finished match: a 1080x1350 PNG drawn on a canvas, then shared or saved.
// Only text and drawn shapes go on it. No site images or avatars are loaded.

const WIDTH = 1080;
const HEIGHT = 1350;
const MARGIN = 80;
const CONTENT_WIDTH = WIDTH - MARGIN * 2;
const GAP = 24;
const SHADOW = 10;
const INK = '#16132b';
const CREAM = '#fffaf0';
const SUN = '#ffd23f';
const PINK = '#ff4f9a';
const RED = '#c4242a';
const PANEL_Y = 150;
const PANEL_HEIGHT = 280;
const ART_SCALE = 0.9;
const TITLE_TOP = 466;
const SIDES_BOTTOM = 1240;
const FOOTER_BASELINE = 1300;
const MAX_SIDES = 8;
const MAX_LINES = 3;
const UI_FONT = '"DM Sans", "Noto Sans Bengali", system-ui, sans-serif';
const SIDE_COLOURS = [PINK, '#3ec1f3', '#9be15d', '#8b5cf6', '#ff9a3c', '#2ee6c5', '#ff7a6b', '#7fdbff'];
const THREE_PIPS = [[-0.55, -0.55], [0, 0], [0.55, 0.55]];
const FIVE_PIPS = [[-0.55, -0.55], [0.55, -0.55], [0, 0], [-0.55, 0.55], [0.55, 0.55]];

function fontFor(weight, size) {
  return `${weight} ${size}px ${UI_FONT}`;
}

function sizesBetween(max, min, step) {
  const sizes = [];
  for (let size = max; size > min; size -= step) {
    sizes.push(size);
  }
  sizes.push(min);
  return sizes;
}

function graphemes(text) {
  return Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text), ({ segment }) => segment);
}

function cutToWidth(ctx, text, maxWidth) {
  if (ctx.measureText(text).width <= maxWidth) {
    return text;
  }
  const parts = graphemes(text);
  while (parts.length > 0 && ctx.measureText(`${parts.join('')}…`).width > maxWidth) {
    parts.pop();
  }
  return `${parts.join('').trimEnd()}…`;
}

function wrapWords(ctx, text, maxWidth) {
  const lines = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const joined = line ? `${line} ${word}` : word;
    if (!line || ctx.measureText(joined).width <= maxWidth) {
      line = joined;
    } else {
      lines.push(line);
      line = word;
    }
  }
  if (line) {
    lines.push(line);
  }
  return lines;
}

// The largest size in `sizes` at which the text fits in `maxLines`. At the smallest size, the rest is cut with an ellipsis.
function fitText(ctx, text, weight, { maxWidth, maxLines, sizes }) {
  for (const size of sizes) {
    ctx.font = fontFor(weight, size);
    const lines = wrapWords(ctx, text, maxWidth);
    if (lines.length <= maxLines && lines.every((line) => ctx.measureText(line).width <= maxWidth)) {
      return { size, lines };
    }
  }
  const size = sizes[sizes.length - 1];
  ctx.font = fontFor(weight, size);
  const lines = wrapWords(ctx, text, maxWidth);
  if (lines.length > maxLines) {
    lines.splice(maxLines - 1, lines.length, lines.slice(maxLines - 1).join(' '));
  }
  return { size, lines: lines.map((line) => cutToWidth(ctx, line, maxWidth)) };
}

function drawText(ctx, text, x, y, { font, fill, halo, haloWidth = 0, shadow = 0 }) {
  ctx.font = font;
  ctx.lineJoin = 'round';
  if (shadow) {
    ctx.strokeStyle = INK;
    ctx.fillStyle = INK;
    ctx.lineWidth = haloWidth;
    ctx.strokeText(text, x + shadow, y + shadow);
    ctx.fillText(text, x + shadow, y + shadow);
  }
  if (halo) {
    ctx.strokeStyle = halo;
    ctx.lineWidth = haloWidth;
    ctx.strokeText(text, x, y);
  }
  ctx.fillStyle = fill;
  ctx.fillText(text, x, y);
}

// Fills the current path, then outlines it in ink.
function paint(ctx, fill, lineWidth) {
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = lineWidth;
  ctx.lineJoin = 'round';
  ctx.strokeStyle = INK;
  ctx.stroke();
}

// A box with an ink outline and a hard ink shadow, like the games screens.
function drawBlock(ctx, x, y, width, height, radius, fill, lineWidth) {
  ctx.beginPath();
  ctx.roundRect(x + SHADOW, y + SHADOW, width, height, radius);
  ctx.fillStyle = INK;
  ctx.fill();
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, radius);
  paint(ctx, fill, lineWidth);
}

function drawHandCricket(ctx) {
  for (const x of [-170, -150, -130]) {
    ctx.beginPath();
    ctx.roundRect(x, -40, 12, 150, 4);
    paint(ctx, CREAM, 5);
  }
  ctx.beginPath();
  ctx.roundRect(-176, -54, 66, 12, 5);
  paint(ctx, SUN, 5);
  ctx.save();
  ctx.translate(-10, 40);
  ctx.rotate(0.5);
  ctx.beginPath();
  ctx.roundRect(-36, -150, 72, 150, 22);
  paint(ctx, '#f3d9a4', 6);
  ctx.beginPath();
  ctx.roundRect(-11, 0, 22, 90, 8);
  paint(ctx, '#c98b4b', 5);
  ctx.restore();
  ctx.beginPath();
  ctx.arc(150, -80, 34, 0, Math.PI * 2);
  paint(ctx, RED, 5);
  ctx.beginPath();
  ctx.arc(150, -80, 26, -0.9, 1.6);
  ctx.strokeStyle = CREAM;
  ctx.lineWidth = 4;
  ctx.stroke();
}

function drawChess(ctx, accent) {
  ctx.beginPath();
  ctx.roundRect(-88, 62, 176, 28, 8);
  paint(ctx, accent, 6);
  ctx.beginPath();
  ctx.moveTo(-54, 64);
  ctx.lineTo(-30, -36);
  ctx.lineTo(30, -36);
  ctx.lineTo(54, 64);
  ctx.closePath();
  paint(ctx, CREAM, 6);
  ctx.beginPath();
  ctx.roundRect(-44, -62, 88, 26, 8);
  paint(ctx, accent, 6);
  ctx.beginPath();
  ctx.arc(0, -92, 30, 0, Math.PI * 2);
  paint(ctx, CREAM, 6);
  ctx.beginPath();
  ctx.roundRect(-7, -140, 14, 50, 4);
  paint(ctx, accent, 5);
  ctx.beginPath();
  ctx.roundRect(-22, -128, 44, 14, 5);
  paint(ctx, accent, 5);
}

function drawDie(ctx, cx, cy, half, angle, fill, pips) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angle);
  ctx.beginPath();
  ctx.roundRect(-half, -half, half * 2, half * 2, half * 0.3);
  paint(ctx, fill, 6);
  for (const [x, y] of pips) {
    ctx.beginPath();
    ctx.arc(x * half, y * half, half * 0.14, 0, Math.PI * 2);
    ctx.fillStyle = INK;
    ctx.fill();
  }
  ctx.restore();
}

function drawLudo(ctx, accent) {
  drawDie(ctx, -36, -14, 76, -0.2, CREAM, FIVE_PIPS);
  drawDie(ctx, 110, 50, 52, 0.25, accent, THREE_PIPS);
}

function drawUnoCard(ctx, x, y, angle, fill) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.beginPath();
  ctx.roundRect(-52, -80, 104, 160, 14);
  paint(ctx, fill, 6);
  ctx.beginPath();
  ctx.ellipse(0, 0, 32, 50, 0, 0, Math.PI * 2);
  paint(ctx, CREAM, 4);
  ctx.restore();
}

function drawUno(ctx) {
  drawUnoCard(ctx, -70, 14, -0.35, RED);
  drawUnoCard(ctx, 70, 14, 0.35, '#9be15d');
  drawUnoCard(ctx, 0, 0, 0, '#3ec1f3');
}

function drawPen(ctx, angle, fill) {
  ctx.save();
  ctx.rotate(angle);
  ctx.beginPath();
  ctx.roundRect(-26, -130, 52, 190, 14);
  paint(ctx, fill, 6);
  ctx.beginPath();
  ctx.moveTo(-26, 60);
  ctx.lineTo(26, 60);
  ctx.lineTo(0, 130);
  ctx.closePath();
  paint(ctx, CREAM, 6);
  ctx.beginPath();
  ctx.roundRect(-26, -86, 52, 16, 4);
  paint(ctx, SUN, 5);
  ctx.restore();
}

function drawPenFight(ctx) {
  drawPen(ctx, -0.6, PINK);
  drawPen(ctx, 0.6, '#3ec1f3');
}

const GAMES = {
  handcricket: { label: 'Hand cricket', from: '#9be15d', to: '#2ee6c5', art: drawHandCricket },
  chess: { label: 'Chess', from: '#c4a7ff', to: '#8ec5ff', art: drawChess },
  ludo: { label: 'Ludo', from: '#ffd23f', to: '#ff9a3c', art: drawLudo },
  uno: { label: 'UNO', from: '#ff9ac1', to: '#ff7a6b', art: drawUno },
  penfight: { label: 'Pen fight', from: '#7fdbff', to: '#5aa9ff', art: drawPenFight },
};

function drawBackground(ctx, style) {
  const gradient = ctx.createLinearGradient(0, 0, WIDTH, HEIGHT);
  gradient.addColorStop(0, style.from);
  gradient.addColorStop(1, style.to);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.fillStyle = 'rgba(22, 19, 43, 0.12)';
  for (let y = 24; y < HEIGHT; y += 48) {
    for (let x = 24; x < WIDTH; x += 48) {
      ctx.beginPath();
      ctx.arc(x, y, 3, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function drawChip(ctx, label) {
  const text = label.toUpperCase();
  ctx.font = fontFor(900, 30);
  const width = ctx.measureText(text).width + 56;
  drawBlock(ctx, MARGIN, 64, width, 56, 28, CREAM, 6);
  drawText(ctx, text, MARGIN + 28, 102, { font: fontFor(900, 30), fill: INK });
}

// Returns the baseline of the last title line.
function drawTitle(ctx, title) {
  const fit = fitText(ctx, title, 900, { maxWidth: CONTENT_WIDTH, maxLines: 2, sizes: sizesBetween(104, 60, 4) });
  const step = fit.size * 1.08;
  fit.lines.forEach((line, index) => {
    drawText(ctx, line, MARGIN, TITLE_TOP + fit.size + index * step, {
      font: fontFor(900, fit.size),
      fill: CREAM,
      halo: INK,
      haloWidth: 18,
      shadow: SHADOW,
    });
  });
  return TITLE_TOP + fit.size + (fit.lines.length - 1) * step;
}

// Returns the baseline below the last line.
function drawLines(ctx, lines, top) {
  let baseline = top;
  for (const line of lines) {
    const fit = fitText(ctx, line, 800, { maxWidth: CONTENT_WIDTH, maxLines: 1, sizes: sizesBetween(36, 24, 2) });
    drawText(ctx, fit.lines.join(' '), MARGIN, baseline, {
      font: fontFor(800, fit.size),
      fill: INK,
      halo: CREAM,
      haloWidth: 10,
    });
    baseline += 50;
  }
  return baseline;
}

function drawCrown(ctx, x, y) {
  ctx.beginPath();
  ctx.moveTo(x, y + 34);
  ctx.lineTo(x, y + 6);
  ctx.lineTo(x + 14, y + 20);
  ctx.lineTo(x + 26, y);
  ctx.lineTo(x + 38, y + 20);
  ctx.lineTo(x + 52, y + 6);
  ctx.lineTo(x + 52, y + 34);
  ctx.closePath();
  paint(ctx, PINK, 5);
}

function hasScore(side) {
  return side.score !== undefined && side.score !== null && side.score !== '';
}

function drawSide(ctx, side, index, x, y, width, height) {
  const centreY = y + height / 2;
  drawBlock(ctx, x, y, width, height, 24, side.won ? SUN : CREAM, 5);
  ctx.beginPath();
  ctx.arc(x + 36, centreY, 12, 0, Math.PI * 2);
  paint(ctx, SIDE_COLOURS[index % SIDE_COLOURS.length], 4);
  let right = x + width - 26;
  if (hasScore(side)) {
    const score = fitText(ctx, String(side.score), 900, {
      maxWidth: 200,
      maxLines: 1,
      sizes: sizesBetween(Math.min(56, Math.round(height * 0.6)), 24, 2),
    });
    const scoreText = score.lines.join(' ');
    ctx.font = fontFor(900, score.size);
    const scoreWidth = ctx.measureText(scoreText).width;
    drawText(ctx, scoreText, right - scoreWidth, centreY + score.size * 0.35, { font: fontFor(900, score.size), fill: INK });
    right -= scoreWidth + 18;
  }
  if (side.won) {
    drawCrown(ctx, right - 52, centreY - 18);
    right -= 70;
  }
  const name = fitText(ctx, String(side.name ?? ''), 800, {
    maxWidth: right - (x + 64),
    maxLines: 1,
    sizes: sizesBetween(Math.min(44, Math.round(height * 0.5)), 24, 1),
  });
  drawText(ctx, name.lines.join(' '), x + 64, centreY + name.size * 0.35, { font: fontFor(800, name.size), fill: INK });
}

function drawSides(ctx, sides, top) {
  const rows = Math.ceil(sides.length / 2);
  const cardWidth = (CONTENT_WIDTH - GAP) / 2;
  const cardHeight = Math.min(170, (SIDES_BOTTOM - top - GAP * (rows - 1)) / rows);
  const gridHeight = rows * cardHeight + GAP * (rows - 1);
  const gridTop = top + (SIDES_BOTTOM - top - gridHeight) / 2;
  sides.forEach((side, index) => {
    const column = index % 2;
    const row = Math.floor(index / 2);
    const x = MARGIN + column * (cardWidth + GAP);
    const y = gridTop + row * (cardHeight + GAP);
    drawSide(ctx, side, index, x, y, cardWidth, cardHeight);
  });
}

function drawFooter(ctx) {
  ctx.font = fontFor(800, 30);
  const width = ctx.measureText('Smriti').width;
  drawText(ctx, 'Smriti', (WIDTH - width) / 2, FOOTER_BASELINE, {
    font: fontFor(800, 30),
    fill: INK,
    halo: CREAM,
    haloWidth: 8,
  });
}

export function drawResult({ game, title, lines = [], sides }) {
  const style = GAMES[game];
  if (!style) {
    throw new Error(`Unknown game: ${game}`);
  }
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const ctx = canvas.getContext('2d');
  drawBackground(ctx, style);
  drawChip(ctx, style.label);
  drawBlock(ctx, MARGIN, PANEL_Y, CONTENT_WIDTH, PANEL_HEIGHT, 36, CREAM, 8);
  ctx.save();
  ctx.translate(WIDTH / 2, PANEL_Y + PANEL_HEIGHT / 2);
  ctx.scale(ART_SCALE, ART_SCALE);
  style.art(ctx, style.to);
  ctx.restore();
  const titleBaseline = drawTitle(ctx, title);
  const linesEnd = drawLines(ctx, lines.slice(0, MAX_LINES), titleBaseline + 72);
  drawSides(ctx, sides.slice(0, MAX_SIDES), linesEnd + 10);
  drawFooter(ctx);
  return canvas;
}

function canvasToBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob);
      } else {
        reject(new Error('The result picture could not be made'));
      }
    }, 'image/png');
  });
}

function saveFile(file) {
  const link = document.createElement('a');
  const objectUrl = URL.createObjectURL(file);
  link.href = objectUrl;
  link.download = file.name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

// Shares the result picture when the device can share files, otherwise saves it.
export async function shareResult({ game, title, lines = [], sides, url }) {
  await document.fonts.ready;
  const canvas = drawResult({ game, title, lines, sides });
  const blob = await canvasToBlob(canvas);
  const file = new File([blob], `smriti-${game}.png`, { type: 'image/png' });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title, text: [title, ...lines].join('\n'), url });
      return 'shared';
    } catch (error) {
      if (error?.name === 'AbortError') {
        return 'cancelled';
      }
    }
  }
  saveFile(file);
  return 'saved';
}
