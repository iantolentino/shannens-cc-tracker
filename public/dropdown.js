// Themed dropdowns. Every <select> gets a button and a list that follow the design and colors.
// The real <select> stays in the page (hidden), so reading .value and "change" events work as before.
let current = null; // { select, button, list, active }

const labelOf = (select) => (select.options[select.selectedIndex]?.textContent || '').trim();

function refresh(select) {
  const button = select.closest('.dd')?.querySelector('.dd-btn'); if (!button) return;
  const option = select.options[select.selectedIndex];
  button.textContent = labelOf(select);
  button.classList.toggle('dd-placeholder', !option || option.disabled || option.value === '');
  button.disabled = select.disabled;
  if (select.title) button.title = select.title; else button.removeAttribute('title');
}

function build(select) {
  if (select.dataset.dd || select.multiple || select.size > 1) return;
  select.dataset.dd = '1';
  const wrap = document.createElement('span'); wrap.className = 'dd';
  select.parentNode.insertBefore(wrap, select); wrap.appendChild(select);
  select.classList.add('dd-native'); select.tabIndex = -1; select.setAttribute('aria-hidden', 'true');
  const button = document.createElement('button'); button.type = 'button'; button.className = 'dd-btn';
  button.setAttribute('aria-haspopup', 'listbox'); button.setAttribute('aria-expanded', 'false');
  wrap.insertBefore(button, select);
  refresh(select);
}

function close(focusButton) {
  if (!current) return;
  const { button, list } = current; current = null;
  list.remove(); button.setAttribute('aria-expanded', 'false');
  if (focusButton) button.focus();
}

function choose(index) {
  const { select } = current;
  if (select.options[index]?.disabled) return;
  const changed = select.selectedIndex !== index;
  select.selectedIndex = index; refresh(select);
  close(true);
  if (changed) select.dispatchEvent(new Event('change', { bubbles: true }));
}

function highlight(index) {
  const { list } = current; current.active = index;
  list.querySelectorAll('.dd-opt').forEach((el, i) => el.classList.toggle('active', i === index));
  list.querySelectorAll('.dd-opt')[index]?.scrollIntoView({ block: 'nearest' });
}

function step(from, direction) {
  const { select } = current; let i = from;
  do { i += direction; } while (select.options[i] && select.options[i].disabled);
  return select.options[i] ? i : from;
}

function position(list, button) {
  const r = button.getBoundingClientRect(), gap = 6, room = window.innerHeight;
  const below = room - r.bottom - gap, above = r.top - gap, up = below < 200 && above > below;
  list.style.minWidth = Math.max(r.width, 160) + 'px';
  list.style.maxHeight = Math.max(120, Math.min(320, (up ? above : below) - 8)) + 'px';
  list.style.left = Math.max(8, Math.min(r.left, window.innerWidth - Math.max(r.width, 160) - 8)) + 'px';
  if (up) { list.style.bottom = (room - r.top + gap) + 'px'; list.style.top = 'auto'; }
  else { list.style.top = (r.bottom + gap) + 'px'; list.style.bottom = 'auto'; }
}

function open(select, button) {
  close();
  const list = document.createElement('div'); list.className = 'dd-list'; list.setAttribute('role', 'listbox');
  [...select.options].forEach((option, i) => {
    const item = document.createElement('div');
    item.className = 'dd-opt' + (option.disabled ? ' off' : '') + (i === select.selectedIndex ? ' on' : '');
    item.setAttribute('role', 'option'); item.dataset.i = i; item.textContent = option.textContent.trim();
    if (i === select.selectedIndex) item.setAttribute('aria-selected', 'true');
    list.appendChild(item);
  });
  document.body.appendChild(list);
  button.setAttribute('aria-expanded', 'true');
  current = { select, button, list, active: select.selectedIndex };
  position(list, button); highlight(Math.max(0, select.selectedIndex));
}

document.addEventListener('click', (e) => {
  const item = e.target.closest?.('.dd-opt');
  if (item && current && current.list.contains(item)) { choose(+item.dataset.i); return; }
  const button = e.target.closest?.('.dd-btn');
  if (button) {
    const select = button.parentNode.querySelector('select');
    if (current && current.button === button) close(); else if (select && !select.disabled) open(select, button);
    return;
  }
  if (current && !current.list.contains(e.target)) close();
});

// capture phase, so an open list handles the keys before the page's own shortcuts (Escape closes only the list)
document.addEventListener('keydown', (e) => {
  const onButton = e.target.classList?.contains('dd-btn');
  if (!current) {
    if (onButton && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); open(e.target.parentNode.querySelector('select'), e.target); }
    return;
  }
  const keys = ['Escape', 'ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' ', 'Tab'];
  if (!keys.includes(e.key) && !(e.key.length === 1 && !e.ctrlKey && !e.metaKey)) return;
  e.stopImmediatePropagation();
  const { select } = current;
  if (e.key === 'Tab') { close(); return; }
  e.preventDefault();
  if (e.key === 'Escape') close(true);
  else if (e.key === 'ArrowDown') highlight(step(current.active, 1));
  else if (e.key === 'ArrowUp') highlight(step(current.active, -1));
  else if (e.key === 'Home') highlight(step(-1, 1));
  else if (e.key === 'End') highlight(step(select.options.length, -1));
  else if (e.key === 'Enter' || e.key === ' ') choose(current.active);
  else {
    const at = [...select.options].findIndex((o, i) => i > current.active && !o.disabled && o.textContent.trim().toLowerCase().startsWith(e.key.toLowerCase()));
    if (at > -1) highlight(at);
  }
}, true);

document.addEventListener('dd:refresh', (e) => { if (e.target.dataset?.dd) refresh(e.target); });
window.addEventListener('resize', () => close());
window.addEventListener('scroll', (e) => { if (current && !current.list.contains(e.target)) close(); }, true);

// pick up selects that the page draws later, and keep the label in step when options change
new MutationObserver((mutations) => {
  for (const m of mutations) {
    m.addedNodes.forEach((node) => {
      if (node.nodeType !== 1) return;
      if (node.matches('select')) build(node);
      node.querySelectorAll?.('select').forEach(build);
    });
    const select = m.target.closest?.('select'); if (select?.dataset.dd) refresh(select);
    if (current && !current.select.isConnected) close();
  }
}).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['title', 'disabled', 'selected'] });
document.querySelectorAll('select').forEach(build);
