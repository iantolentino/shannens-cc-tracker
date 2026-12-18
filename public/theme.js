// Look preference, saved per device in localStorage. It is never part of the tracker data.
(() => {
  const dark = matchMedia('(prefers-color-scheme: dark)');
  const read = (key, fallback) => { try { return localStorage.getItem('cc-' + key) || fallback; } catch { return fallback; } };
  const apply = () => {
    const el = document.documentElement, style = window.theme.style, mode = window.theme.mode;
    el.dataset.style = style;
    el.dataset.theme = mode === 'auto' ? (dark.matches ? 'dark' : 'light') : mode;
    el.dataset.color = window.theme.color;
    document.querySelector('meta[name=theme-color]').content = getComputedStyle(el).getPropertyValue('--limestone').trim();
    const name = window.theme.name;
    document.title = name;
    document.querySelectorAll('.brand, #login h1').forEach((node) => { node.textContent = name; });
    tabIcon();
  };
  // The tab icon is a credit card on a tile in the brand color, so it matches whichever Design, mode and Colors is chosen.
  const card = (tile, ink, rx) => '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="' + rx + '" fill="' + tile + '"/><rect x="11" y="19" width="42" height="28" rx="5" fill="none" stroke="' + ink + '" stroke-width="4"/><path d="M11 29h42" stroke="' + ink + '" stroke-width="4"/><rect x="17" y="37" width="13" height="4" rx="2" fill="' + ink + '"/></svg>';
  const tabIcon = () => {
    const css = getComputedStyle(document.documentElement), tile = css.getPropertyValue('--olive').trim() || '#556b2f', ink = css.getPropertyValue('--limestone').trim() || '#f6f4ec';
    const link = document.querySelector('link[rel=icon]');
    if (link) link.href = 'data:image/svg+xml,' + encodeURIComponent(card(tile, ink, window.theme.style === 'ios' ? 18 : 12));
    // iPhone and iPad home screens need a PNG, and they round the corners themselves
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 180; canvas.getContext('2d').drawImage(img, 0, 0, 180, 180);
      let touch = document.querySelector('link[rel=apple-touch-icon]');
      if (!touch) { touch = document.createElement('link'); touch.rel = 'apple-touch-icon'; document.head.appendChild(touch); }
      touch.href = canvas.toDataURL('image/png');
    };
    img.src = 'data:image/svg+xml,' + encodeURIComponent(card(tile, ink, 0));
  };
  window.theme = {
    get style() { return read('style', 'classic'); },
    get mode() { return read('mode', 'light'); },
    get color() { return read('color', 'original'); },
    get name() { return read('name', 'CC Tracker'); },
    set(key, value) { try { localStorage.setItem('cc-' + key, value); } catch {} apply(); },
  };
  dark.addEventListener('change', apply);
  apply();
  document.addEventListener('DOMContentLoaded', apply); // the sidebar and login heading exist only once the page is built
})();
