// Headless rendering: Chart.js drawing onto a Skia canvas, exported as PNG or
// SVG. No browser involved.

import { Chart, registerables, _adapters } from 'chart.js';
import { createCanvas, GlobalFonts, SvgExportFlag } from '@napi-rs/canvas';
import { hydrateChart } from './hydrate.js';
import { ChartInputError } from './charts.js';
import { installDateAdapter } from './time.js';
import { drawScene } from './render3d.js';
import { drawFigure } from './render2d.js';
import { THEMES, SERVER_FONT_CANDIDATES } from './theme.js';

Chart.register(...registerables);
installDateAdapter(_adapters);

// Upper bound on width x height x scale^2, so one request cannot ask for a
// gigabyte of canvas.
const MAX_PIXELS = 32_000_000;

let serverFont = 'sans-serif';

/**
 * Picks the font for PNG/SVG text. CHART_FONT_PATH loads a font file and
 * CHART_FONT names an installed family; otherwise the first common system
 * sans-serif found is used. Returns a warning string when nothing matched.
 */
export function initFonts() {
  const families = [];
  let warning = null;

  const fontPath = process.env.CHART_FONT_PATH;
  if (fontPath) {
    if (GlobalFonts.registerFromPath(fontPath, 'ChartFont')) families.push('ChartFont');
    else warning = `Could not load the font at CHART_FONT_PATH (${fontPath}).`;
  }
  if (process.env.CHART_FONT) families.push(process.env.CHART_FONT);
  families.push(...SERVER_FONT_CANDIDATES);

  const found = families.find((family) => GlobalFonts.has(family));
  if (found) {
    serverFont = `"${found}", sans-serif`;
  } else {
    warning =
      'No sans-serif font was found on this machine, so text in PNG and SVG charts may be missing. ' +
      'Install a font or point CHART_FONT_PATH at a .ttf/.otf file.';
  }
  return { font: found ?? null, warning };
}

function trimNumber(text, places) {
  const fixed = Number(text).toFixed(places).replace(/\.?0+$/, '');
  return fixed === '-0' || fixed === '' ? '0' : fixed;
}

function escapeXml(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Skia writes eight significant digits everywhere. Trimming them roughly
// halves the file, which matters when the SVG is handed to a model as text.
// Only attribute values are touched, never text content.
function tidySvg(svg, { width, height, title }) {
  let out = svg.replace(/^<\?xml[^>]*\?>\s*/, '');
  out = out.replace(/<[^>]+>/g, (tag) =>
    tag.replace(/([\w:-]+)="([^"]*)"/g, (_, name, value) => {
      const places = name === 'transform' ? 4 : 2;
      return `${name}="${value.replace(/-?\d+\.\d+/g, (n) => trimNumber(n, places))}"`;
    })
  );
  const label = title ? `<title>${escapeXml(title)}</title>` : '';
  return out.replace(/<svg ([^>]*)>/, (_, attrs) => `<svg ${attrs} viewBox="0 0 ${width} ${height}" role="img">${label}`);
}

/** The font family string used for text in PNG and SVG output. */
export function serverFontFamily() {
  return serverFont;
}

/**
 * Renders a 3D scene model (from charts3d.js) to a PNG or SVG Buffer.
 * @param {object} model
 * @param {{format: 'png'|'svg', width: number, height: number, scale: number, title?: string}} out
 */
export function renderScene(model, { format, width, height, scale, title }) {
  const ratio = format === 'svg' ? 1 : scale;
  if (width * height * ratio * ratio > MAX_PIXELS) {
    throw new ChartInputError(
      `${width}x${height} at scale ${ratio} is ${Math.round((width * height * ratio * ratio) / 1e6)} megapixels; the limit is ${MAX_PIXELS / 1e6}. Lower the size or the scale.`
    );
  }
  const canvas =
    format === 'svg' ? createCanvas(width, height, SvgExportFlag.NoPrettyXML) : createCanvas(Math.round(width * ratio), Math.round(height * ratio));
  const ctx = canvas.getContext('2d');
  if (ratio !== 1) ctx.scale(ratio, ratio);
  try {
    drawScene(ctx, model, { width, height, font: serverFont });
  } catch (err) {
    throw new Error(`The 3D renderer failed: ${err.message}`);
  }
  if (format === 'svg') return Buffer.from(tidySvg(canvas.getContent().toString('utf8'), { width, height, title }), 'utf8');
  return canvas.toBuffer('image/png');
}

/**
 * Renders a 2D figure (from the figure builders) to a PNG or SVG Buffer.
 * The figure was laid out for its own width and height.
 */
export function renderFigure(fig, { format, scale, title }) {
  const { width, height } = fig;
  const ratio = format === 'svg' ? 1 : scale;
  if (width * height * ratio * ratio > MAX_PIXELS) {
    throw new ChartInputError(
      `${width}x${height} at scale ${ratio} is ${Math.round((width * height * ratio * ratio) / 1e6)} megapixels; the limit is ${MAX_PIXELS / 1e6}. Lower the size or the scale.`
    );
  }
  const canvas =
    format === 'svg' ? createCanvas(width, height, SvgExportFlag.NoPrettyXML) : createCanvas(Math.round(width * ratio), Math.round(height * ratio));
  const ctx = canvas.getContext('2d');
  try {
    drawFigure(ctx, fig, { font: serverFont, scale: ratio });
  } catch (err) {
    throw new Error(`The figure renderer failed: ${err.message}`);
  }
  if (format === 'svg') return Buffer.from(tidySvg(canvas.getContent().toString('utf8'), { width, height, title }), 'utf8');
  return canvas.toBuffer('image/png');
}

/**
 * Renders a built chart to a Buffer.
 * @param {{config: object, meta: object}} job
 * @param {{format: 'png'|'svg', width: number, height: number, scale: number, title?: string}} out
 */
export function renderImage(job, { format, width, height, scale, title }) {
  const ratio = format === 'svg' ? 1 : scale;
  if (width * height * ratio * ratio > MAX_PIXELS) {
    throw new ChartInputError(
      `${width}x${height} at scale ${ratio} is ${Math.round((width * height * ratio * ratio) / 1e6)} megapixels; the limit is ${MAX_PIXELS / 1e6}. Lower the size or the scale.`
    );
  }

  const canvas = format === 'svg' ? createCanvas(width, height, SvgExportFlag.NoPrettyXML) : createCanvas(width, height);
  const config = structuredClone(job.config);
  config.options = {
    ...config.options,
    responsive: false,
    maintainAspectRatio: false,
    animation: false,
    devicePixelRatio: ratio,
    events: [],
  };
  // Sets Chart.defaults for this theme. Safe because rendering is synchronous:
  // nothing else can run between here and the draw below.
  hydrateChart(Chart, config, job.meta, THEMES[job.meta.theme], { interactive: false, font: serverFont });

  let chart;
  try {
    chart = new Chart(canvas, config);
    if (format === 'svg') {
      const svg = canvas.getContent().toString('utf8');
      return Buffer.from(tidySvg(svg, { width, height, title }), 'utf8');
    }
    return canvas.toBuffer('image/png');
  } catch (err) {
    throw new ChartInputError(`Chart.js could not draw this configuration: ${err.message}`);
  } finally {
    chart?.destroy();
  }
}
