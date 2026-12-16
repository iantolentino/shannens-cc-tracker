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
  };
  window.theme = {
    get style() { return read('style', 'classic'); },
    get mode() { return read('mode', 'light'); },
    get color() { return read('color', 'original'); },
    set(key, value) { try { localStorage.setItem('cc-' + key, value); } catch {} apply(); },
  };
  dark.addEventListener('change', apply);
  apply();
})();
