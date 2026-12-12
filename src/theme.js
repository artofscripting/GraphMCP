// Chart chrome and the categorical palette, for light and dark surfaces.
//
// The eight series colours are assigned in this fixed order. The order is what
// keeps neighbouring series distinguishable under colour-vision deficiency, so
// if you swap in brand colours, re-check the order rather than just the hues.
// Dark is its own set of steps for the dark surface, not an inverted light.

export const THEMES = {
  light: {
    name: 'light',
    surface: '#ffffff',
    page: '#f9f9f9',
    text: '#191919',
    textSecondary: '#666666',
    grid: '#e7e7e7',
    axis: '#c2c2c2',
    border: 'rgba(11,11,11,0.10)',
    tooltipBg: '#191919',
    tooltipText: '#ffffff',
    tooltipBorder: 'rgba(11,11,11,0)',
    series: ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'],
  },
  dark: {
    name: 'dark',
    surface: '#191919',
    page: '#0b0b0b',
    text: '#efefef',
    textSecondary: '#9c9c9c',
    grid: '#303030',
    axis: '#474747',
    border: 'rgba(255,255,255,0.10)',
    tooltipBg: '#2b2b2b',
    tooltipText: '#efefef',
    tooltipBorder: 'rgba(255,255,255,0.14)',
    series: ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'],
  },
};

// Status colours are fixed (the same in both themes) and reserved for state:
// never used as "series 5". They always ship with a label or icon.
export const STATUS = {
  good: '#0aac23',
  warning: '#fbb315',
  serious: '#f18a59',
  critical: '#dc3c3d',
};
// Words callers use for state, mapped to the four roles. Anything else is
// drawn in the neutral colour.
export const STATUS_WORDS = {
  good: 'good', ok: 'good', up: 'good', healthy: 'good', online: 'good', success: 'good', pass: 'good', passed: 'good', done: 'good', complete: 'good', completed: 'good', running: 'good', active: 'good',
  warning: 'warning', warn: 'warning', degraded: 'warning', slow: 'warning', pending: 'warning', partial: 'warning',
  serious: 'serious', major: 'serious', error: 'serious', errors: 'serious', unstable: 'serious',
  critical: 'critical', down: 'critical', offline: 'critical', failed: 'critical', fail: 'critical', failure: 'critical', outage: 'critical', dead: 'critical', crashed: 'critical',
};
export const STATUS_LABELS = { good: 'Good', warning: 'Warning', serious: 'Serious', critical: 'Critical' };

// Sequential: one hue (blue), from "near zero" to "most". On a dark surface
// the low end recedes toward the dark surface, so the ramp runs dark to light.
export const SEQUENTIAL = {
  light: ['#cce3fd', '#9dc8f7', '#6aabf1', '#338ced', '#2370cd', '#1757ac', '#0e3d7e'],
  dark: ['#14305a', '#0f4a96', '#1b64be', '#338ced', '#6aabf1', '#9dc8f7', '#cce3fd'],
};
// Diverging: blue for one side, red for the other, a neutral grey midpoint.
export const DIVERGING = {
  light: { low: ['#0e3d7e', '#2370cd', '#6aabf1', '#b6d5f8'], mid: '#efefef', high: ['#f9c4bd', '#f2837c', '#d73a3b', '#8f1d1f'] },
  dark: { low: ['#9dc8f7', '#519ced', '#1b64be', '#14305a'], mid: '#383838', high: ['#5c1a1b', '#a32a2b', '#eb6263', '#f6aaa5'] },
};
// Price up / down (candlesticks): the series green and red. Up candles are
// also drawn hollow, so the direction never rests on colour alone.
export const UP_DOWN = {
  light: { up: '#008a17', down: '#ec4647' },
  dark: { up: '#0aac23', down: '#eb6263' },
};
// Neutral fills: "no data" on maps and heatmaps, unclassified status.
export const NEUTRAL = { light: '#d9d9d9', dark: '#3d3d3d' };
export const DELTA_TEXT = { light: { good: '#006c10', bad: '#c62f30' }, dark: { good: '#53c556', bad: '#f07a7a' } };

// Text placed inside a coloured fill: white unless the fill is light.
export const INK_ON_DARK_FILL = '#ffffff';
export const INK_ON_LIGHT_FILL = '#0b0b0b';

// Browsers resolve system-ui; the headless renderer needs concrete families,
// listed so that Windows, macOS and common Linux installs all hit one.
export const BROWSER_FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
export const SERVER_FONT_CANDIDATES = [
  'Segoe UI',
  'Helvetica Neue',
  'Helvetica',
  'Arial',
  'Noto Sans',
  'DejaVu Sans',
  'Liberation Sans',
  'Ubuntu',
];
