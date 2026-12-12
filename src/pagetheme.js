// Light and dark styling shared by the 2D and 3D chart pages, and the switch
// between them: a page follows the viewer's system setting ("auto"), or
// starts in the theme it was made with, and its toggle button overrides
// either.

import { THEMES } from './theme.js';

function vars(theme) {
  return `color-scheme: ${theme.name};
    --page: ${theme.page};
    --surface: ${theme.surface};
    --text: ${theme.text};
    --text-secondary: ${theme.textSecondary};
    --hairline: ${theme.grid};
    --border: ${theme.border};
    --accent: ${theme.series[0]};
    --tip-bg: ${theme.tooltipBg};
    --tip-text: ${theme.tooltipText};
    --tip-border: ${theme.tooltipBorder};`;
}

/** CSS custom properties for both themes, keyed by <html data-theme>. */
export function themeCss() {
  return `:root, :root[data-theme="light"] {
    ${vars(THEMES.light)}
  }
  :root[data-theme="dark"] {
    ${vars(THEMES.dark)}
  }`;
}

/**
 * A tiny script for <head> that picks the theme before anything is drawn,
 * so a dark-mode viewer never sees a flash of the light page.
 */
export function themeHeadScript(mode) {
  return `<script>(function(){var m=${JSON.stringify(mode)};var d=m==='dark'||(m==='auto'&&window.matchMedia&&matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.setAttribute('data-theme',d?'dark':'light');})();</script>`;
}

export const themeButton = '<button type="button" id="theme" aria-pressed="false">Dark theme</button>';

// Runs in the browser (inlined via toString). Calls apply(name, first) now
// and whenever the theme changes.
export function setupTheme(MODE, apply) {
  var root = document.documentElement;
  var button = document.getElementById('theme');
  var media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  var follow = MODE === 'auto';
  var current = root.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  function set(name, first) {
    current = name;
    root.setAttribute('data-theme', name);
    button.textContent = name === 'dark' ? 'Light theme' : 'Dark theme';
    button.setAttribute('aria-pressed', String(name === 'dark'));
    apply(name, first);
  }
  set(current, true);
  button.addEventListener('click', function () {
    // An explicit choice stops following the system setting.
    follow = false;
    set(current === 'dark' ? 'light' : 'dark', false);
  });
  // A dashboard sets the theme of the charts embedded in it.
  window.addEventListener('message', function (e) {
    if (e.source !== window.parent || !e.data || (e.data.gmTheme !== 'light' && e.data.gmTheme !== 'dark')) return;
    follow = false;
    if (e.data.gmTheme !== current) set(e.data.gmTheme, false);
  });
  if (media) {
    var onChange = function (e) {
      if (follow) set(e.matches ? 'dark' : 'light', false);
    };
    if (media.addEventListener) media.addEventListener('change', onChange);
    else if (media.addListener) media.addListener(onChange);
  }
}

/** A script that, inside a dashboard frame, reports the page height to it. */
export const reportHeightScript = `<script>(function(){if(window.parent===window)return;var send=function(){window.parent.postMessage({gmHeight:document.documentElement.scrollHeight,gmId:window.name},'*');};if(window.ResizeObserver)new ResizeObserver(send).observe(document.body);window.addEventListener('load',send);send();})();</script>`;

/** CSS for a chart page shown inside a dashboard: no outer padding or card border. */
export const embedCss = 'body { padding: 0 !important; background: var(--surface) !important; } .card { border: 0 !important; border-radius: 0 !important; }';
