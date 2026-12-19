// CC Tracker front end. All money math lives in logic.js; this file draws pages and talks to the API.
import * as L from './logic.js';
import { mergeStates, sameState } from './sync.js';
import './dropdown.js';
const { MON, r2, ymLabel, ymShort, addM, fdue, fshort, uid, paidOf, sPaid, iPaid, mtot, statusOf, equalSplit, getM, monthsAsc, monthsDesc,
  ensureMonth, defaultYM, findItem, totals, allPeople, personStatement, monthStatements, planAmounts, generatePlan, planInfo, sumShares } = L;

const peso = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP', minimumFractionDigits: 2 });
const money = (n) => peso.format(n);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = (s) => document.querySelector(s);
const pad = (n) => (n < 10 ? '0' : '') + n;
const now = new Date();
const curYM = now.getFullYear() + '-' + pad(now.getMonth() + 1);

let S = null;        // all cards and data
let version = 0;     // version of the data on the server
const ui = { anim: true, page: 'dashboard', previous: 'dashboard', cardId: 'card-default', planOrder: 'newest', ym: curYM, pm: 'all', q: '', sure: null, onlyOwing: true, menu: false, banner: null, soa: null, pendingPayment: null, openPeople: new Set(), openPlans: new Set(), openMonths: new Set(), storage: null, storageLoading: false, settingsYear: null };

/* ---------- talking to the server ---------- */
let dirty = false, saving = false, timer = null, halted = false, conflict = false;
let baseState = null, polling = false, syncTimer = null, syncIssue = null, conflictVersions = null, syncStarted = false, renderPending = false;
let recoveryTab = 'default';
try { recoveryTab = sessionStorage.getItem('cc-recovery-tab') || uid(); sessionStorage.setItem('cc-recovery-tab', recoveryTab); } catch {}
const recoveryKey = 'cc-pending-v3-' + location.host + '-' + recoveryTab;
const cloneState = (data) => JSON.parse(JSON.stringify(data));

function keepPending() {
  if (!S || !baseState) return;
  try { localStorage.setItem(recoveryKey, JSON.stringify({ base: conflictVersions?.base || baseState, data: S, version, time: Date.now() })); }
  catch { syncIssue = 'Browser recovery storage is full; keep this page open until saved.'; }
}
function clearPending() { try { localStorage.removeItem(recoveryKey); } catch {} }
function syncStatus() {
  return conflict ? 'Needs review' : saving ? 'Saving…' : dirty ? (syncIssue ? 'Not saved · kept on this device' : 'Saving…') : syncIssue ? 'Sync unavailable' : 'Saved';
}
function updateSyncStatus() {
  document.querySelectorAll('[data-sync-status]').forEach((node) => { node.textContent = syncStatus(); node.hidden = syncStatus() === 'Saved'; });
  const node = $('#syncBanner'); if (node) node.innerHTML = bannerHTML();
}
function save() {
  if (S) ensureIds();
  dirty = true; halted = false; keepPending(); updateSyncStatus();
  clearTimeout(timer); timer = setTimeout(flush, 200);
}
function setBanner(kind, msg) { ui.banner = kind ? { kind, msg } : null; updateSyncStatus(); }
function editingData() {
  return !!$('#modal')?.firstChild || !!document.activeElement?.matches?.('#app input:not([type=checkbox]), #app textarea, #app select');
}
function repairSelectedCard() {
  if (!S.cards?.some((c) => c.id === ui.cardId && !c.archived)) {
    ui.cardId = S.cards?.find((c) => !c.archived)?.id || 'card-default';
    try { localStorage.setItem('cc-card-' + location.host, ui.cardId); } catch {}
  }
}
function acceptRemote(row) {
  if (!Number.isInteger(row.version) || !row.data || row.version < version) return;
  if (sameState(S, baseState)) {
    S = cloneState(row.data); baseState = cloneState(row.data); version = row.version;
    dirty = false; conflict = false; conflictVersions = null; clearPending();
  } else {
    const before = cloneState(baseState), mine = cloneState(S), theirs = cloneState(row.data);
    const merged = mergeStates(before, mine, theirs);
    S = merged.data; baseState = theirs; version = row.version;
    dirty = !sameState(S, baseState); conflict = merged.conflicts.length > 0;
    conflictVersions = conflict ? { base: before, local: mine, remote: theirs, conflicts: merged.conflicts } : null;
    if (dirty || conflict) keepPending(); else clearPending();
  }
  repairSelectedCard(); syncIssue = null;
  ui.banner = conflict ? { kind: 'conflict' } : null;
  if (!editingData()) { renderPending = false; render(); } else { renderPending = true; updateSyncStatus(); }
}
async function readRemote() {
  const r = await fetch('/api/state', { credentials: 'same-origin', cache: 'no-store', headers: { 'x-state-version': String(version) } });
  if (r.status === 401) { halted = true; throw new Error('Your session ended. Sign in again to sync.'); }
  if (!r.ok) throw new Error('Cannot reach the server. Changes stay on this device.');
  return r.json();
}
async function flush() {
  if (saving || !dirty || conflict || !S) return;
  saving = true; halted = false; updateSyncStatus();
  const sent = cloneState(S), sentVersion = version;
  keepPending();
  try {
    const r = await fetch('/api/state', { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ baseVersion: sentVersion, data: sent }) });
    if (r.ok) {
      version = (await r.json()).version; baseState = sent; dirty = !sameState(S, sent);
      syncIssue = null; ui.banner = null;
      if (dirty) keepPending(); else clearPending();
    } else if (r.status === 409) {
      dirty = true;
      // Avoid replacing objects while a person is typing or confirming a payment.
      if (!$('#modal')?.firstChild) acceptRemote(await readRemote());
    } else if (r.status === 401) {
      dirty = true; halted = true; showLogin('Your session ended. Sign in again to save your changes.');
    } else {
      const j = await r.json().catch(() => ({})); dirty = true; halted = r.status === 422;
      syncIssue = j.error || 'Could not save.'; ui.banner = { kind: 'error', msg: syncIssue };
    }
  } catch (e) { dirty = true; syncIssue = e.message || 'Cannot reach the server.'; ui.banner = { kind: 'offline', msg: syncIssue }; }
  finally {
    saving = false; if (dirty || conflict) keepPending(); updateSyncStatus();
    if (dirty && !conflict && !halted) { clearTimeout(timer); timer = setTimeout(flush, syncIssue ? 4000 : 500); }
  }
}
async function pollState() {
  if (!S || saving || polling || conflict || halted || document.hidden || editingData()) return;
  polling = true;
  try {
    const row = await readRemote();
    if (saving || conflict || editingData()) return;
    if (row.version > version) acceptRemote(row);
    else { syncIssue = null; if (!dirty) { ui.banner = null; updateSyncStatus(); } if (renderPending) { renderPending = false; render(); } }
    if (dirty) flush();
  } catch (e) { syncIssue = e.message; if (dirty) ui.banner = { kind: 'offline', msg: syncIssue }; updateSyncStatus(); }
  finally { polling = false; }
}
function startSync() {
  if (syncStarted) return; syncStarted = true;
  syncTimer = setInterval(pollState, 3000);
}
function reviewSyncConflict() {
  if (!conflictVersions) return;
  const list = conflictVersions.conflicts.slice(0, 12).map((c) => '<li>' + esc(c.path) + '<br><b>This device:</b> ' + esc(JSON.stringify(c.local) ?? 'Removed') + '<br><b>Saved on server:</b> ' + esc(JSON.stringify(c.remote) ?? 'Removed') + '</li>').join('');
  openModal('Review changes', '<div class="payment-confirm-copy"><p>Both devices changed the same information. Other changes have been combined. Choose which version to use for the conflicting information.</p><ul class="sync-conflicts">' + list + '</ul></div><div class="row-act payment-confirm-actions"><button class="counter-btn" data-resolve-sync="local" type="button">Keep my changes</button><button class="btn2" data-resolve-sync="remote" type="button">Use latest saved</button><button class="btn2" data-closem="1" type="button">Review later</button></div>');
}
function resolveSyncConflict(prefer) {
  if (!conflictVersions) return;
  const c = conflictVersions;
  // Include edits made on this device after the conflict was first detected.
  const resolved = mergeStates(c.base, c.local, c.remote, prefer).data;
  const originalMerged = mergeStates(c.base, c.local, c.remote).data, latestLocal = cloneState(S);
  const withLaterEdits = mergeStates(originalMerged, latestLocal, resolved);
  S = withLaterEdits.data;
  if (withLaterEdits.conflicts.length) {
    conflictVersions = { base: originalMerged, local: latestLocal, remote: resolved, conflicts: withLaterEdits.conflicts };
    conflict = true; dirty = true; ui.banner = { kind: 'conflict' }; keepPending(); closeModal(); render(); return;
  }
  conflict = false; conflictVersions = null; ui.banner = null;
  closeModal(); repairSelectedCard(); save(); render(); flush();
}
window.addEventListener('pagehide', () => { if ((dirty || saving || conflict) && S) keepPending(); });
window.addEventListener('beforeunload', (event) => { if (dirty || saving || conflict) { keepPending(); event.preventDefault(); event.returnValue = ''; } });
window.addEventListener('online', () => { halted = false; if (dirty) flush(); else pollState(); });
window.addEventListener('focus', () => { if (dirty && !conflict) flush(); else pollState(); });
document.addEventListener('focusout', () => { setTimeout(() => { if (renderPending && !editingData()) { renderPending = false; render(); } }, 100); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) { if (dirty && !conflict) flush(); else pollState(); } });

function showLogin(msg) {
  $('#boot').hidden = true; $('#shell').hidden = true; $('#login').hidden = false;
  $('#loginErr').textContent = msg || ''; $('#pw').value = ''; $('#pw').focus();
}
function showFatal(msg) {
  $('#login').hidden = true; $('#shell').hidden = true; $('#boot').hidden = false;
  $('#boot').innerHTML = '<div class="counter"><div class="sign" style="color:var(--bronze)">Cannot open the tracker</div><p style="margin:8px 0 12px">' + esc(msg) + '</p><button class="counter-btn" id="retry" type="button">Try again</button></div>';
  $('#retry').onclick = () => location.reload();
}

async function boot() {
  try {
    const r = await fetch('/api/state', { credentials: 'same-origin', cache: 'no-store' });
    if (r.status === 401) { showLogin(); return; }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { showFatal(j.error || 'The server returned an error.'); return; }
    S = cloneState(j.data); baseState = cloneState(j.data); version = j.version; conflict = false; dirty = false; syncIssue = null;
    try {
      const pending = JSON.parse(localStorage.getItem(recoveryKey) || 'null');
      if (pending?.base && pending?.data && Number.isInteger(pending.version)) {
        const merged = mergeStates(pending.base, pending.data, j.data);
        S = merged.data; dirty = !sameState(S, j.data); conflict = merged.conflicts.length > 0;
        conflictVersions = conflict ? { base: pending.base, local: pending.data, remote: cloneState(j.data), conflicts: merged.conflicts } : null;
        ui.banner = conflict ? { kind: 'conflict' } : null;
        if (dirty || conflict) keepPending(); else clearPending();
      }
    } catch { ui.banner = { kind: 'error', msg: 'The browser recovery copy could not be read. Keep any other open tracker tabs available.' }; }
    const hadCards = Array.isArray(S.cards);
    S.plans = S.plans || []; S.people = S.people || [];
    S.cards = S.cards || [{ id: 'card-default', name: 'Primary card', bank: 'Existing card' }];
    let migrated = false;
    if (!S.cards.length || (!S.cards.some((c) => c.id === 'card-default') && [...S.months, ...S.plans].some((record) => (record.cardId || 'card-default') === 'card-default'))) { S.cards.unshift({ id: 'card-default', name: 'Primary card', bank: 'Existing card' }); migrated = true; }
    if (!S.cards.some((c) => !c.archived)) S.cards[0].archived = false;
    S.months.forEach((m) => { if (!m.cardId) { m.cardId = 'card-default'; migrated = true; } });
    S.plans.forEach((p) => { if (!p.cardId) { p.cardId = 'card-default'; migrated = true; } });
    // People keep one ID across every card; each card lists only the people added to it (or with charges on it).
    if (!S.cardPeople) { S.cardPeople = {}; S.cards.forEach((c) => { S.cardPeople[c.id] = (S.people || []).map(personKey); }); migrated = true; }
    if (ensureIds()) migrated = true;
    ui.cardId = localStorage.getItem('cc-card-' + location.host) || 'card-default';
    if (!S.cards.some((c) => c.id === ui.cardId && !c.archived)) ui.cardId = S.cards.find((c) => !c.archived).id;
    if (migrated || !hadCards || dirty) save();
    ui.ym = ui.pm = defaultYM(S, curYM);
    $('#boot').hidden = true; $('#login').hidden = true; $('#shell').hidden = false;
    try { if (sessionStorage.getItem('cc-refresh-settings') === '1') { ui.page = 'settings'; sessionStorage.removeItem('cc-refresh-settings'); } } catch {}
    ui.anim = true; render(); startSync();
  } catch (e) { showFatal('Cannot reach the server. Check your internet and try again.'); }
}

/* ---------- helpers ---------- */
const pill = (st) => '<span class="pill ' + (st === 'paid' ? 'ok' : st === 'part' ? 'part' : 'owe') + '">' + (st === 'paid' ? 'Paid' : st === 'part' ? 'Part paid' : 'Unpaid') + '</span>';
const money0 = (n) => (n >= 1000 ? '₱' + (n / 1000).toFixed(1) + 'k' : '₱' + Math.round(n));
const people = () => allPeople(cardData());
const personKey = (name) => name.trim().toLowerCase();
const activePeople = () => allPeople(S).filter((p) => p.key !== 'former person' && !(S.inactivePeople || []).includes(p.key));
const nameList = () => activePeople().map((p) => p.name).sort((a, b) => a.localeCompare(b));
/* Every person gets a number the first time they appear; the same number on every card. */
const nextPersonId = () => Math.max(100, ...Object.values(S.personIds || {}).map(Number).filter(Number.isFinite)) + 1;
function ensureIds() {
  S.personIds = S.personIds || {}; let next = Math.max(100, ...Object.values(S.personIds).map(Number).filter(Number.isFinite)) + 1, added = false;
  allPeople(S).forEach((p) => { if (!S.personIds[p.key]) { S.personIds[p.key] = next++; added = true; } });
  return added;
}
const idOf = (key) => S.personIds?.[key];
const idTag = (key) => (idOf(key) ? '#' + idOf(key) : '');
const onCard = (key, cardId = ui.cardId) => (S.cardPeople?.[cardId] || []).includes(key);
function addToCard(key, cardId = ui.cardId) { S.cardPeople = S.cardPeople || {}; const list = S.cardPeople[cardId] = S.cardPeople[cardId] || []; if (!list.includes(key)) list.push(key); }
const cardData = () => ({ ...S, people: (S.people || []).filter((n) => onCard(personKey(n))), months: S.months.filter((m) => (m.cardId || 'card-default') === ui.cardId), plans: S.plans.filter((p) => (p.cardId || 'card-default') === ui.cardId) });
const activeCards = () => S.cards.filter((c) => !c.archived);
const activeCard = () => S.cards.find((c) => c.id === ui.cardId && !c.archived) || activeCards()[0] || S.cards[0];

/* ---------- pages ---------- */
/* ---------- Overview: one screen on desktop and tablet (the .ov rules in styles.css) ---------- */
const ordinal = (n) => (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10 > 3 ? 0 : n % 10]);
const daysTo = (iso) => Math.round((new Date(iso + 'T00:00:00') - new Date(todayISO() + 'T00:00:00')) / 86400000);
const whenShort = (iso) => { const d = daysTo(iso); return d === 0 ? 'today' : d > 0 ? 'in ' + d + 'd' : Math.abs(d) + 'd late'; };
const whenLong = (iso) => { const d = daysTo(iso); return d === 0 ? 'today' : d > 0 ? 'in ' + d + (d === 1 ? ' day' : ' days') : Math.abs(d) + (d === -1 ? ' day' : ' days') + ' late'; };
function statementNote(day) {
  const t = todayISO(); if (!(day >= 1 && day <= 31)) return '';
  const on = L.dueOn(+t.slice(8) > day ? addM(t.slice(0, 7), 1) : t.slice(0, 7), day);
  return '<span class="q-full">Next statement ' + fdue(on) + ' · ' + whenLong(on) + '</span><span class="q-short">Next: ' + fshort(on) + ' · ' + whenShort(on) + '</span>';
}
/* Predicted payment: the statement date plus a number of days (editable per card, 26 by default). */
const payDaysOf = (card) => (Number.isInteger(card.payDays) && card.payDays >= 1 && card.payDays <= 60 ? card.payDays : 26);
function predictedPayment(day, n) {
  if (!(day >= 1 && day <= 31)) return null;
  const t = todayISO(), ym = t.slice(0, 7);
  // latest statement on or before today; its payment is next unless that has already passed
  const last = L.dueOn(+t.slice(8) >= day ? ym : addM(ym, -1), day);
  let stmt = last, pay = addDaysISO(stmt, n);
  if (pay < t) { stmt = L.dueOn(addM(last.slice(0, 7), 1), day); pay = addDaysISO(stmt, n); }
  return { stmt, pay };
}
function payNote(x) {
  if (!x) return 'Set the statement day first.';
  return '<span class="q-full">Pay by ' + fdue(x.pay) + ' · ' + whenLong(x.pay) + '</span><span class="q-short">' + fshort(x.pay) + ' · ' + whenShort(x.pay) + '</span>';
}
function ovRing(pct, size) {
  const rad = size / 2 - 7, c = 2 * Math.PI * rad, off = c * (1 - Math.min(100, Math.max(0, pct)) / 100), mid = size / 2;
  return '<svg class="ov-ring" width="' + size + '" height="' + size + '" viewBox="0 0 ' + size + ' ' + size + '" role="img" aria-label="' + Math.round(pct) + '% paid"><circle cx="' + mid + '" cy="' + mid + '" r="' + rad + '" fill="none" stroke="var(--stone)" stroke-width="7"/><circle cx="' + mid + '" cy="' + mid + '" r="' + rad + '" fill="none" stroke="var(--olive)" stroke-width="7" stroke-linecap="round" stroke-dasharray="' + c + '" stroke-dashoffset="' + off + '" transform="rotate(-90 ' + mid + ' ' + mid + ')"/><text x="50%" y="50%" text-anchor="middle" dominant-baseline="central" font-family="var(--display)" font-weight="700" font-size="' + size / 4.2 + '" fill="currentColor">' + Math.round(pct) + '%</text></svg>';
}
function pageDashboard() {
  const D = cardData(), T = totals(D, curYM), ms = monthsAsc(D), today = todayISO(), card = activeCard();
  const thisMonth = getM(D, curYM), tm = thisMonth ? mtot(thisMonth) : { total: 0, paid: 0, owe: 0 };
  const dues = ms.map((m) => ({ m, t: mtot(m) })).filter((x) => x.t.owe > 0.005);
  const late = dues.filter((x) => x.m.due < today), coming = dues.filter((x) => x.m.due >= today), next = coming[0];
  const lateSum = late.reduce((n, x) => n + x.t.owe, 0);
  const owing = allPeople(D).filter((p) => p.owe > 0.005);
  const plans = D.plans.map((p) => ({ p, f: planInfo(D, p) }));
  const loans = plans.filter((x) => x.p.loan !== undefined).map((x) => ({ ...x, interest: L.loanRows(x.p).reduce((n, q) => n + q.interest, 0), collected: x.f.rows.filter((q) => q.paid).reduce((n, q) => n + q.amount, 0) }));
  const lend = { principal: loans.reduce((n, x) => n + x.p.loan, 0), interest: loans.reduce((n, x) => n + x.interest, 0), collected: loans.reduce((n, x) => n + x.collected, 0), left: loans.reduce((n, x) => n + x.f.left, 0) };
  // from two months back, so recent history is in view without scrolling
  const from = ms.filter((m) => m.ym >= addM(curYM, -2)), win = (from.length ? from : ms.slice(-8)).slice(0, 8);
  const maxBar = Math.max(1, ...win.map((m) => mtot(m).total));
  const paidPct = T.total ? T.paid / T.total * 100 : 0, monthPct = tm.total ? tm.paid / tm.total * 100 : 0, pastShare = T.owe ? T.past / T.owe * 100 : 0;
  const day = card.statementDay || (card.statementDate ? Number(card.statementDate.slice(-2)) : '');
  const payDays = payDaysOf(card), pay = predictedPayment(day, payDays);
  let i = 0;
  const tile = (d, t, p, cls, inner) => '<div class="counter ov-t ' + cls + '" style="--i:' + (i++) + ';--d:' + d + ';--t:' + t + ';--p:' + p + '">' + inner + '</div>';
  const bars = win.map((m) => { const t = mtot(m), h = Math.max(t.total ? 3 : 0, Math.round(t.total / maxBar * 100)), o = t.total ? Math.round(t.owe / t.total * 100) : 0;
    return '<button class="ov-c' + (m.ym === curYM ? ' now' : '') + '" data-month="' + m.ym + '" type="button" aria-label="' + esc(ymLabel(m.ym)) + ' ' + money(t.total) + '"><small>' + money0(t.total) + '</small><span class="ov-bw"><span class="ov-cb" style="--h:' + h + '%"><i style="height:' + (100 - o) + '%"></i><i style="height:' + o + '%"></i></span></span><small>' + ymShort(m.ym) + ' ' + m.ym.slice(2, 4) + '</small></button>'; }).join('');
  const lateCls = lateSum > 0.005 ? 'tone-red' : 'tone-gray';
  return '<div class="ov">' +
    tile(3, 4, 6, 'tone-red', '<div class="ov-h">Next payment due</div>' + (next ? '<div class="ov-mid n">' + money(next.t.owe) + '</div><div class="help">' + esc(ymLabel(next.m.ym)) + ' · due ' + esc(fdue(next.m.due)) + ' · <b>' + whenLong(next.m.due) + '</b></div>' : '<div class="ov-mid ok">All clear</div><div class="help">No unpaid bills ahead.</div>')) +
    tile(3, 4, 6, 'tone-orange', '<div class="ov-h">Outstanding balance</div><div class="ov-big n">' + money(T.owe) + '</div><div class="help">Past bills ' + money(T.past) + ' · upcoming ' + money(T.fut) + '</div><div class="ov-split" data-opt role="img" aria-label="Past bills versus upcoming installments"><i style="width:' + pastShare + '%"></i><i style="width:' + (100 - pastShare) + '%"></i></div>') +
    tile(2, 4, 4, lateCls, '<div class="ov-h">Overdue</div>' + (lateSum > 0.005 ? '<div class="ov-mid n">' + money(lateSum) + '</div><div class="help">' + late.length + (late.length === 1 ? ' bill' : ' bills') + ' past due · oldest ' + esc(ymLabel(late[0].m.ym)) + '</div>' : '<div class="ov-mid">None</div><div class="help">Nothing is past its due date.</div>')) +
    tile(2, 6, 4, 'tone-green', '<div class="ov-h">Statement date</div><div class="statement-day"><span>Every</span><input id="statementDay" aria-label="Statement day of the month" aria-describedby="statementDayHelp" type="number" min="1" max="31" step="1" inputmode="numeric" placeholder="Day" value="' + esc(day) + '"><span>of the Month</span></div><div class="help" id="statementDayHelp" data-opt>Saves automatically.</div><div class="help" id="nextStatement">' + statementNote(day) + '</div>') +
    tile(2, 6, 4, 'tone-teal', '<div class="ov-h">Predicted payment</div><div class="statement-day"><span>+</span><input id="payDays" aria-label="Days from statement to payment due" type="number" min="1" max="60" step="1" inputmode="numeric" value="' + payDays + '"><span>days</span></div><div class="help" id="predictedPay">' + payNote(pay) + '</div>') +
    tile(6, 6, 12, 'ov-chart', '<div class="ov-hd"><h2>Charges by month</h2><span class="help" data-opt>' + esc(ymShort(curYM)) + ': ' + money(tm.paid) + ' of ' + money(tm.total) + ' · ' + Math.round(monthPct) + '% collected</span></div><div class="ov-bars">' + bars + '</div><div class="ov-track" role="img" aria-label="' + Math.round(monthPct) + '% of this month collected"><i style="width:' + monthPct + '%"></i></div><div class="legend" data-opt><span><i style="background:var(--olive)"></i>Paid</span><span><i style="background:var(--bronze)"></i>Outstanding</span></div>') +
    tile(3, 3, 6, 'tone-blue', '<div class="ov-hd"><h2>Coming up</h2></div><div class="ov-list">' + (coming.length ? coming.map((x) => '<div class="ov-row" role="button" tabindex="0" data-month="' + x.m.ym + '"><span><b class="mo-full">' + esc(ymShort(x.m.ym) + ' ' + x.m.ym.slice(2, 4)) + '</b><b class="mo-short">' + esc(ymShort(x.m.ym)) + '</b> <span class="help ov-meta">' + esc(fshort(x.m.due)) + ' · ' + whenShort(x.m.due) + '</span></span><b class="n">' + money(x.t.owe) + '</b></div>').join('') : '<div class="empty">Nothing due.</div>') + '</div>') +
    tile(3, 3, 6, 'tone-violet', '<div class="ov-hd"><h2>Who still owes</h2></div><div class="ov-list">' + (owing.length ? owing.map((p) => '<div class="ov-row" role="button" tabindex="0" data-person="' + esc(p.key) + '"><span><span class="ov-av" aria-hidden="true">' + esc(p.name.trim().charAt(0).toUpperCase()) + '</span>' + esc(p.name) + '</span><b class="n tone-ink">' + money(p.owe) + '</b></div>').join('') : '<div class="empty">Everyone is paid up.</div>') + '</div>') +
    tile(6, 6, 6, 'tone-dkgreen', '<div class="ov-hd"><h2>Installments</h2><button class="plaque" data-go="plans" type="button">Open</button></div><div class="ov-list">' + (plans.length ? plans.map((x) => '<div class="ov-row ov-plan" role="button" tabindex="0" data-go="plans"><span><b>' + esc(x.p.name) + '</b> <span class="help">' + x.f.done + '/' + x.p.months + ' paid</span></span><b class="n">' + money(x.f.left) + ' <span class="help">left</span></b><span class="ov-track" role="img" aria-label="' + x.f.done + ' of ' + x.p.months + ' paid"><i style="width:' + Math.round(x.f.done / x.p.months * 100) + '%"></i></span></div>').join('') : '<div class="empty">No installment plans yet.</div>') + '</div>') +
    tile(6, 6, 6, 'tone-dkorange', '<div class="ov-hd"><h2>Lending</h2></div>' + (loans.length ? '<div class="ov-mid n">' + money(lend.principal) + ' <span class="help">lent out</span></div><div class="ov-list ov-lines"><div class="ov-line"><span>Still to collect</span><b class="n">' + money(lend.left) + '</b></div><div class="ov-line"><span>Interest to earn</span><b class="n">' + money(lend.interest) + '</b></div><div class="ov-line"><span>Collected</span><b class="n">' + money(lend.collected) + '</b></div></div><div class="ov-track" data-opt role="img" aria-label="Collected so far"><i style="width:' + (lend.collected + lend.left ? lend.collected / (lend.collected + lend.left) * 100 : 0) + '%"></i></div>' : '<div class="empty">Loan plans with interest show up here.</div>')) +
    '</div>';
}
/* Lists show as many rows as fit, then "+N more". On phones the page scrolls instead, so nothing is hidden. */
let ovObserver = null, ovFontsHooked = false;
function fitOverview() {
  trimTiles();
  document.querySelectorAll('.ov-list').forEach((list) => {
    list.querySelector('.ov-more')?.remove();
    const items = [...list.children]; items.forEach((c) => { c.hidden = false; });
    if (getComputedStyle(list).overflow === 'visible' || !list.clientHeight) return;
    const over = () => list.scrollHeight > list.clientHeight + 1; let hidden = 0;
    while (over() && items.length - hidden > 1) { items[items.length - 1 - hidden].hidden = true; hidden++; }
    if (hidden) {
      const more = document.createElement('div'); more.className = 'ov-more'; more.textContent = '+' + hidden + ' more'; list.appendChild(more);
      while (over() && items.length - hidden > 1) { items[items.length - 1 - hidden].hidden = true; hidden++; more.textContent = '+' + hidden + ' more'; }
    }
  });
}
function trimTiles() {
  document.querySelectorAll('.ov-t').forEach((tile) => {
    const optional = [...tile.querySelectorAll('[data-opt]')]; optional.forEach((e) => { e.hidden = false; });
    for (let i = optional.length - 1; i >= 0 && tile.scrollHeight > tile.clientHeight + 1; i--) optional[i].hidden = true;
  });
}
function watchOverview() {
  setTimeout(fitOverview, 0);
  if (typeof ResizeObserver !== 'undefined') { ovObserver?.disconnect(); ovObserver = new ResizeObserver(() => fitOverview()); const el = $('.ov'); if (el) ovObserver.observe(el); }
  if (!ovFontsHooked && document.fonts?.ready) { ovFontsHooked = true; document.fonts.ready.then(fitOverview); }
}

function selectors(pre = '') {
  const D = cardData();
  let y0 = +curYM.slice(0, 4), y1 = y0;
  D.months.forEach((m) => { const y = +m.ym.slice(0, 4); if (y < y0) y0 = y; if (y > y1) y1 = y; });
  const cy = ui.ym.slice(0, 4), cm = ui.ym.slice(5, 7);
  let ys = ''; for (let y = y1; y >= y0; y--) ys += '<option value="' + y + '"' + (String(y) === cy ? ' selected' : '') + '>' + y + '</option>';
  let mo = ''; for (let i = 1; i <= 12; i++) mo += '<option value="' + pad(i) + '"' + (pad(i) === cm ? ' selected' : '') + '>' + MON[i - 1] + (getM(D, cy + '-' + pad(i)) ? '' : ' (no bill)') + '</option>';
  return '<label class="f' + (pre ? '' : ' ym-sel') + '">Year<select id="' + pre + 'yy">' + ys + '</select></label><label class="f' + (pre ? '' : ' ym-sel') + '">Month<select id="' + pre + 'mm">' + mo + '</select></label>';
}

function pageMonth() {
  const D = cardData(), m = getM(D, ui.ym);
    let h = '<div class="ctrl month-ctrl">' + selectors() + '<button class="btn2 filter-btn" data-month-filter type="button" aria-label="Filter by year and month"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 5h18l-7 8v6l-4 2v-8z"/></svg><span>' + esc(ymShort(ui.ym) + ' ' + ui.ym.slice(2, 4)) + '</span></button><button class="counter-btn" data-statements="1" type="button"' + (m ? '' : ' disabled') + '><span class="lg-only">Monthly statements</span><span class="sm-only">Mos Statements</span></button><button class="btn2" data-act="charge" type="button">Add charge</button></div>';
  return h + '<div class="mstack">' + [0, 1, 2].map((k) => monthBlock(D, addM(ui.ym, k), k)).join('') + '</div>';
}
/* One month: a small summary that opens into the full bill. */
function monthBlock(D, ym, k) {
  const m = getM(D, ym), open = ui.openMonths.has(ym);
  if (!m) return '<section class="counter mblock empty-m" style="--i:' + k + '"><div class="mb-h"><div><h2>' + esc(ymLabel(ym)) + '</h2><span class="help">No bill yet</span></div><button class="btn2" data-newym="' + ym + '" type="button">Create this month</button></div></section>';
  const t = mtot(m), st = statusOf(t.paid, t.total), who = new Set(), paidItems = m.items.filter((it) => iPaid(it) >= it.a - 0.005).length;
  m.items.forEach((it) => it.shares.forEach((x) => who.add(personKey(x.p))));
  const plans = m.items.filter((it) => it.plan).length;
  const chip = (n, label, cls) => '<span class="mchip' + (cls ? ' ' + cls : '') + '"><b class="n">' + n + '</b> ' + label + '</span>';
  const anim = ui.monthAnim === ym; if (anim) ui.monthAnim = null;
  let h = '<section class="counter mblock' + (open ? ' open' : '') + (anim ? ' opening' : '') + '" style="--i:' + k + '"><button class="mb-h" data-open-month="' + ym + '" aria-expanded="' + open + '" type="button"><div class="mb-title"><h2>' + esc(ymLabel(ym)) + '</h2><span class="help">Due ' + esc(fdue(m.due)) + ' · ' + money(t.total) + (t.owe > 0.005 && t.paid > 0 ? ' · ' + money(t.owe) + ' left' : '') + '</span></div>' + pill(st) +
    '<div class="mchips">' + chip(m.items.length, m.items.length === 1 ? 'item' : 'items') + chip(who.size, who.size === 1 ? 'person' : 'people') + chip(plans, plans === 1 ? 'installment' : 'installments') + chip(paidItems, 'paid', 'ok') + chip(m.items.length - paidItems, 'unpaid', m.items.length - paidItems ? 'owe' : '') + '</div><span class="mb-chev" aria-hidden="true">' + chev('M2 2l8 8-8 8') + '</span></button>';
  if (!open) return h + '</section>';
  h += '<div class="stmt mb-body"><div class="srow head sign"><span>Transaction</span><span class="a">Amount</span><span>Person</span><span>Status</span></div>';
  if (!m.items.length) h += '<div class="empty">No charges in this month yet.</div>';
  m.items.forEach((it) => {
    const s2 = statusOf(iPaid(it), it.a), multi = it.shares.length > 1;
    h += '<div class="srow' + (s2 === 'paid' ? ' paid' : '') + '"><span class="t">' + esc(it.d) + (multi ? '<small>Split between ' + it.shares.length + ' people</small>' : (it.shares[0].n ? '<small>' + esc(it.shares[0].n) + '</small>' : '')) + '</span><span class="a n">' + money(it.a) + '</span><span class="who">' +
      it.shares.map((x) => '<div><a href="#" data-person="' + esc(x.p.trim().toLowerCase()) + '">' + esc(x.p) + '</a>' + (multi ? ' <span class="n">' + money(x.a) + '</span>' + (sPaid(x) ? ' ✓' : '') : '') + '</div>').join('') + '</span><span class="st">' + pill(s2) + '</span></div>';
  });
  h += '<div class="tot"><div class="tr big"><span>Total credit amount for the month</span><span class="n">' + money(t.total) + '</span></div><div class="tr"><span>Paid</span><span class="n">' + money(t.paid) + '</span></div><div class="tr"><span>Outstanding this month</span><span class="n" style="color:var(--bronze);font-weight:700">' + money(t.owe) + '</span></div></div></div></section>';
  return h;
}

function openMonthFilter() {
  openModal('Filter', '<form id="fmfilter"><div class="two-f">' + selectors('f') + '</div><button class="plaque" data-this-month type="button">This month (' + esc(ymLabel(curYM)) + ')</button><div class="row-act"><button class="counter-btn" type="submit">Show</button><button class="btn2" data-closem="1" type="button">Cancel</button></div></form>');
}
function lineHTML(l) {
  const it = l.it, s = l.s, key = it.id + '|' + l.si, paid = sPaid(s), st = statusOf(paidOf(s), s.a), sure = ui.sure === key, multi = it.shares.length > 1;
  const others = it.shares.filter((x, i) => i !== l.si).map((x) => x.p).join(', ');
  return '<div class="ln' + (paid ? ' paid' : '') + '"><input type="checkbox" data-tog="' + key + '" ' + (paid ? 'checked' : '') + ' aria-label="Paid: ' + esc(it.d) + '"><input class="ed d" data-f="d|' + key + '" value="' + esc(it.d) + '" aria-label="Product">' +
    '<div class="r2"><input class="ed a" data-f="a|' + key + '" type="number" step="0.01" min="0.01" value="' + s.a + '" aria-label="Price">' + pill(st) + '</div>' +
    '<div class="r3"><input class="ed nt rem" data-f="n|' + key + '" value="' + esc(s.n) + '" placeholder="Add a remark" aria-label="Remarks"><button class="xb ib" data-split="' + it.id + '" type="button" data-tip="Edit" aria-label="Edit or split this bill">' + PENCIL + '</button><button class="xb ib del' + (sure ? ' sure' : '') + '" data-del="' + key + '" type="button" data-tip="Delete" aria-label="Delete">' + (sure ? 'Delete?' : TRASH) + '</button></div>' +
    (multi ? '<div class="sp">Bill ' + money(it.a) + ' split with ' + esc(others) + '</div>' : '') + '</div>';
}

function pagePeople() {
  const D = cardData(), q = ui.q.trim().toLowerCase(), list = allPeople(D).filter((p) => !(S.inactivePeople || []).includes(p.key)), ahead = [3, 2, 1].map((k) => addM(curYM, k));
  const yms = [...new Set([...ahead, ...monthsDesc(D).filter((m) => m.items.length && m.ym <= ahead[0]).map((m) => m.ym)])].sort().reverse(), ms = yms.map((ym) => ({ ym }));
  if (ui.pm !== 'all' && !ms.some((m) => m.ym === ui.pm)) ui.pm = 'all';
  let h = '<div class="pbar"><label class="f grow find' + (ui.q ? ' has-q' : '') + '"><span class="lbl">Find</span><svg class="q-ico" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg><input id="q" type="search" placeholder="Search person or product" aria-label="Find person or product" value="' + esc(ui.q) + '"></label><label class="f"><span class="lbl">Month</span><select id="pm"><option value="all">All months</option>' + ms.map((m) => '<option value="' + m.ym + '"' + (ui.pm === m.ym ? ' selected' : '') + '>' + esc(ymLabel(m.ym)) + '</option>').join('') + '</select></label><button class="counter-btn" data-act="person" type="button">Add person</button></div>';
  const cards = []; let i = 0;
  list.forEach((P) => {
    const nameHit = q && P.name.toLowerCase().indexOf(q) > -1;
    const ls = personLines(P);
    if (!ls.length && ((q && !nameHit) || ui.pm !== 'all')) return;
    let t = 0, p = 0; ls.forEach((l) => { t += Math.round(l.s.a * 100); p += Math.round(paidOf(l.s) * 100); });
    t /= 100; p /= 100; const owe = r2(t - p);
    const paidLines = ls.filter((l) => paidOf(l.s) > 0.005).sort((x, y) => ((x.s.pt || x.m.ym) < (y.s.pt || y.m.ym) ? 1 : -1)), last = paidLines[0];
    const lastHTML = last ? '<b class="n">' + money(paidOf(last.s)) + '</b><span class="help">' + (last.s.pt ? esc(fdue(last.s.pt)) : esc(ymLabel(last.m.ym)) + ' bill') + ' · ' + esc(last.it.d) + '</span>' : '<b>—</b><span class="help">No payment yet</span>';
    let c = '<article class="counter tight pc" style="--i:' + Math.min(i++, 8) + '" data-open-person="' + esc(P.key) + '" tabindex="0" aria-label="Open all items for ' + esc(P.name) + '"><div class="pc-h"><div class="pc-name">' + esc(P.name) + (idOf(P.key) ? ' <span class="pc-id">' + idTag(P.key) + '</span>' : '') + '</div><div class="pc-tools">' + (t === 0 ? '<span class="pill soon">No charges</span>' : (owe > 0.005 ? '<span class="pill owe">Balance</span>' : '<span class="pill ok">All paid</span>')) + personMenu(P, owe) + '</div></div>' +
      '<div class="sum"><div><span class="help">Total bill</span><b class="n">' + money(t) + '</b></div><div><span class="help">Outstanding</span><b class="n" style="color:' + (owe > 0.005 ? 'var(--bronze)' : 'var(--olive)') + '">' + money(owe) + '</b></div></div>' +
      '<div class="pc-foot"><div class="pc-last"><span class="help">Last payment</span>' + lastHTML + '</div><button class="btn2" data-soa="' + esc(P.key) + '" type="button">Statement (SOA)</button></div></article>';
    cards.push(c);
  });
  return h + (cards.length ? '<div class="pgrid">' + cards.join('') + '</div>' : '<div class="empty">Nothing matches.</div>');
}

/* All items of one person (on this card), in a window: tick, edit, split, remove, add. */
function openPersonItems(key) {
  if (!people().some((x) => x.key === key)) return;
  openModal('Items', '<div id="personBody" data-key="' + esc(key) + '"></div>', 'wide');
  renderPersonItems();
}
function renderPersonItems() {
  const body = $('#personBody'); if (!body) return;
  const P = people().find((x) => x.key === body.dataset.key); if (!P) { closeModal(); return; }
  $('#mtitle').innerHTML = esc(P.name) + (idOf(P.key) ? ' <span class="pc-id">' + idTag(P.key) + '</span>' : '');
  const ls = personLines(P), by = {};
  ls.forEach((l) => { (by[l.m.ym] = by[l.m.ym] || { m: l.m, rows: [] }).rows.push(l); });
  const groups = Object.keys(by).sort().reverse().map((k) => by[k]);
  body.innerHTML = '<div class="pitems"><div class="row-act pitems-top"><span class="help">' + (ui.pm === 'all' ? 'All months' : esc(ymLabel(ui.pm))) + ' · ' + ls.length + (ls.length === 1 ? ' item' : ' items') + '</span><button class="counter-btn" data-charge-for="' + esc(P.name) + '" type="button">+ Add item</button></div>' +
    (groups.length ? groups.map((g) => { let gt = 0, gl = 0; g.rows.forEach((l) => { gt += l.s.a; gl += l.s.a - paidOf(l.s); });
      return '<div class="mg"><div class="mg-h"><span><b>' + esc(ymLabel(g.m.ym)) + '</b> <span class="help">Due ' + esc(fshort(g.m.due)) + ' · ' + money(r2(gt)) + '</span></span>' + (gl > 0.005 ? '<span class="pill owe">' + money(r2(gl)) + ' left</span>' : '<span class="pill ok">Paid</span>') + '</div>' + g.rows.map(lineHTML).join('') + '</div>'; }).join('') : '<div class="empty">No items yet. Press + Add item.</div>') + '</div>';
}
/* the charges a person's card is currently showing (month filter and search) */
function personLines(P) {
  const q = ui.q.trim().toLowerCase(), nameHit = q && P.name.toLowerCase().indexOf(q) > -1;
  return P.lines.filter((l) => (ui.pm === 'all' || l.m.ym === ui.pm) && (!q || nameHit || l.it.d.toLowerCase().indexOf(q) > -1 || (l.s.n || '').toLowerCase().indexOf(q) > -1));
}
const TRASH = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/></svg>';
function personMenu(P, owe) {
  const key = esc(P.key);
  return '<details class="more"><summary aria-label="Actions for ' + esc(P.name) + '">⋮</summary><div class="menu"><button type="button" data-rename-person="' + key + '">Rename</button>' + (owe > 0.005 ? '<button type="button" data-allperson="' + key + '">Mark all paid</button>' : '') + '<button type="button" class="danger" data-delete-person="' + key + '">' + TRASH + 'Delete person</button></div></details>';
}

/* statements: one receipt per person */
function receiptHTML(st) {
  const D = cardData(), single = !!st.ym, m = single ? getM(D, st.ym) : null;
  const title = st.title || (single ? 'Monthly statement' : 'Statement of account');
  const sub = st.sub || (single ? ymLabel(st.ym) + ' bill · due ' + fdue(m.due) : 'All unpaid charges');
  const rows = st.groups.map((g) => (single ? '' : '<li class="gl">' + esc(g.label || ymLabel(g.m.ym) + ' · due ' + fdue(g.m.due)) + '</li>') +
    g.rows.map((l) => {
      const paid = sPaid(l.s);
      return '<li class="i' + (paid ? ' pd' : '') + '"><span>' + esc(l.it.d) + (l.it.shares.length > 1 ? '<small>Your share of the ' + money(l.it.a) + ' bill</small>' : '') + (l.s.n ? '<small>' + esc(l.s.n) + '</small>' : '') + '</span><span class="n">' + money(l.s.a) + (paid ? '<small>Paid</small>' : '') + '</span></li>';
    }).join('')).join('') || '<li class="gl">Nothing unpaid</li>';
  const due = single ? fdue(m.due) : '';
  return '<article class="receipt" aria-label="' + esc(title) + ' for ' + esc(st.name) + '"><div class="rh"><div class="seal" aria-hidden="true">' + esc(st.name.charAt(0).toUpperCase()) + '</div><div><div class="sign" style="color:var(--bronze)">' + title + '</div><h3>' + esc(st.name) + '</h3><div class="help">' + esc(sub) + '</div></div></div><div class="rb"><ol' + (st.count > 10 ? ' class="cols"' : '') + '>' + rows + '</ol><div class="rtot"><div class="tr"><span>Total charges</span><span class="n">' + money(st.total) + '</span></div><div class="tr"><span>Paid so far</span><span class="n">' + money(st.paid) + '</span></div><div class="tr big"><span>Balance due</span><span class="n" style="color:' + (st.owe > 0.005 ? 'var(--bronze)' : 'var(--olive)') + '">' + money(st.owe) + '</span></div>' + (st.owe <= 0.005 ? '<span class="stamp">Paid in full</span>' : '') + '</div>' +
    '</div></article>';
}
function pageStatements() {
  const D = cardData(), m = getM(D, ui.ym);
  let h = '<div class="ctrl">' + selectors() + '<label class="f" style="flex-direction:row;align-items:center;gap:8px;font-weight:400"><input id="onlyowing" type="checkbox"' + (ui.onlyOwing ? ' checked' : '') + '> Only people who still owe</label><button class="btn2" data-go="month" type="button">Back to monthly card</button></div>';
  if (!m) return h + '<div class="counter"><div class="empty">There is no bill for ' + esc(ymLabel(ui.ym)) + '.</div></div>';
  const list = monthStatements(D, ui.ym).filter((st) => !ui.onlyOwing || st.owe > 0.005);
  if (!list.length) return h + '<div class="counter"><div class="empty">' + (ui.onlyOwing ? 'Nobody owes anything for ' + esc(ymLabel(m.ym)) + '. Untick the box above to see everyone.' : 'No charges this month.') + '</div></div>';
  return h + '<div class="rgrid">' + list.map((st, i) => '<div class="rc" style="--i:' + Math.min(i, 8) + '">' + receiptHTML(st) + '<div class="row-act"><button class="counter-btn" data-share="' + esc(st.key) + '" type="button">Share</button>' + (st.owe > 0.005 ? '<button class="plaque" data-allpaid="' + m.ym + '|' + esc(st.key) + '" type="button">Mark all paid</button>' : '') + '</div></div>').join('') + '</div>';
}

function planMenu(p) {
  const id = esc(p.id), sure = ui.sure === 'plan:' + p.id, item = (attr, label, cls) => '<button type="button"' + (cls ? ' class="' + cls + '"' : '') + ' ' + attr + '>' + label + '</button>';
  return '<div class="pc-tools"><details class="more" data-plan="' + id + '"' + (sure ? ' open' : '') + '><summary aria-label="Actions for ' + esc(p.name) + '">⋮</summary><div class="menu">' +
    item('data-editplan="' + id + '"', 'Edit') + item('data-plansheet="' + id + '|borrower"', 'Borrower copy') + item('data-plansheet="' + id + '|private"', 'Private copy') +
    (p.payers.length > 1 ? item('data-plansheet="' + id + '|shared"', 'Shared copy') : '') +
    item('data-delplan="' + id + '"', TRASH + '<span>' + (sure ? 'Tap again to delete' : 'Delete plan') + '</span>', 'danger') + '</div></details></div>';
}
/* installments page */
function pagePlans() {
  let h = '<div class="ctrl"><button class="counter-btn" data-act="plan" type="button">New installment</button></div>';
  h = '<div class="ctrl"><button class="counter-btn" data-act="plan" type="button">New installment</button><label class="f"><select id="planOrder" aria-label="Sort installments"><option value="newest"' + (ui.planOrder === 'newest' ? ' selected' : '') + '>Newest to oldest</option><option value="oldest"' + (ui.planOrder === 'oldest' ? ' selected' : '') + '>Oldest to newest</option></select></label></div>';
  const D = cardData(), plans = D.plans.slice().sort((a,b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.name.localeCompare(b.name)) * (ui.planOrder === 'newest' ? -1 : 1));
  if (!plans.length) return h + '<div class="counter"><div class="empty">No installment plans on this card yet.<br>Press New installment to add one.</div></div>';
  h += '<div class="grid" style="gap:20px">' + plans.map((p, i) => {
    const f = planInfo(D, p), pct = Math.round(f.done / p.months * 100), total = r2(p.total), expanded = ui.openPlans.has(p.id);
    return '<section class="counter" style="--i:' + Math.min(i, 8) + '"><div class="plan-head"><div><h2 style="margin:0">' + esc(p.name) + '</h2><div class="help">Paid by ' + esc(p.payers.join(', ')) + ' · due on day ' + (p.day || 1) + ' of each month</div>' + loanLine(p) + '</div>' + planMenu(p) + '</div>' +
      '<div class="plan-stats"><div class="sum" style="display:block"><div><span class="help">' + (p.loan !== undefined ? 'Total repayment' : 'Total price') + '</span><b class="n">' + money(total) + '</b></div></div><div class="sum" style="display:block"><div><span class="help">Each month</span><b class="n">' + money(f.each) + '</b></div></div><div class="sum" style="display:block"><div><span class="help">Paid</span><b class="n">' + f.done + ' of ' + p.months + '</b></div></div><div class="sum" style="display:block"><div><span class="help">Still to pay</span><b class="n" style="color:' + (f.left > 0.005 ? 'var(--bronze)' : 'var(--olive)') + '">' + money(f.left) + '</b></div></div></div>' +
            '<div class="plan-more"><button class="btn2 details-btn" data-toggle-plan="' + esc(p.id) + '" aria-expanded="' + expanded + '" type="button">' + (expanded ? 'Hide details' : 'Show details') + '<svg width="12" height="8" viewBox="0 0 12 8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 1.5l5 5 5-5"/></svg></button></div>' +
      '<div class="tw"' + (expanded ? '' : ' hidden') + '><table class="sched"><thead><tr><th>#</th><th>Due date</th><th class="r">Amount</th><th>Status</th></tr></thead><tbody>' +
      f.rows.map((r) => '<tr><td class="num n">' + (r.k + 1) + '</td><td>' + esc(fdue(r.due)) + '</td><td class="r n">' + money(r.amount) + '</td><td>' +
        (r.pre ? '<span class="pill ok">Paid</span> <span class="help">in an earlier bill</span>' :
          r.item ? '<label style="display:inline-flex;gap:8px;align-items:center;cursor:pointer"><input type="checkbox" data-plantog="' + r.item.id + '" ' + (r.paid ? 'checked' : '') + ' aria-label="Paid ' + esc(fdue(r.due)) + '" style="width:18px;height:18px"> ' + (r.paid ? '<span class="pill ok">Paid</span>' : '<span class="pill owe">Unpaid</span>') + '</label>' :
            '<span class="pill soon">Removed</span>') + '</td></tr>').join('') +
      '</tbody></table></div></section>';
  }).join('') + '</div>';
  return h;
}

function passwordField(id, label, autocomplete, minimum) {
  return '<div class="f"><label for="' + id + '">' + label + '</label><div class="password-entry"><input id="' + id + '" name="' + id + '" type="password" autocomplete="' + autocomplete + '"' + (minimum ? ' minlength="8"' : '') + ' required><button class="btn2" data-show-password="' + id + '" type="button" aria-controls="' + id + '" aria-pressed="false" aria-label="Show ' + label.toLowerCase() + '">Show</button></div></div>';
}

/* Settings screens: title and icon */
const SETTINGS = {
  look: ['Appearance', 'M12 3a9 9 0 100 18 9 9 0 000-18zM12 3v18M12 8h7M12 12h9M12 16h7'],
  password: ['Password', 'M5 11h14v10H5zM8 11V7a4 4 0 018 0v4'],
  cards: ['Bank cards', 'M2 5h20v14H2zM2 10h20'],
  people: ['People', 'M16 21v-2a4 4 0 00-4-4H6a4 4 0 00-4 4v2M9 11a4 4 0 100-8 4 4 0 000 8zM22 21v-2a4 4 0 00-3-3.87M16 3.13a4 4 0 010 7.75'],
  storage: ['Database usage', 'M4 6c0-4 16-4 16 0s-16 4-16 0zM4 6v12c0 4 16 4 16 0V6M4 12c0 4 16 4 16 0'],
  backup: ['Backup and import', 'M12 3v12M7 10l5 5 5-5M4 19h16'],
  months: ['Delete a month', 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13'],
};
function pageSettings() {
  const u = ui.storage, used = u && Number.isFinite(u.usedBytes) ? u.usedBytes : 0, limit = u && u.limitBytes || 1073741824;
  const pct = Math.min(100, Math.max(0, used / limit * 100));
  const share = pct > 0 && pct < 0.1 ? 'less than 0.1%' : pct.toFixed(1) + '%';
  const advice = pct >= 90 ? 'Almost full. Back up now: saving stops when the limit is reached.' : pct >= 75 ? 'Getting full. Back up your data soon.' : 'Plenty of space. No action needed.';
  const storage = ui.storageLoading ? '<p class="help">Loading database size…</p>' : u && !u.error ?
    '<div class="storage-numbers"><b>' + esc(formatBytes(used)) + '</b><span class="help"> of ' + esc(formatBytes(limit)) + '</span><span class="help storage-percent">' + share + ' used</span></div><div class="storage-track" role="progressbar" aria-label="Neon database storage used" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + pct.toFixed(2) + '"><i class="' + (pct >= 90 ? 'storage-high' : pct >= 75 ? 'storage-warn' : '') + '" style="width:' + pct.toFixed(2) + '%"></i></div><p style="margin:10px 0 0;font-weight:600' + (pct >= 75 ? ';color:var(--bronze)' : '') + '">' + advice + '</p><p class="help" style="margin:4px 0 12px">' + esc(formatBytes(Math.max(0, limit - used))) + ' free</p><button class="' + (pct >= 75 ? 'counter-btn' : 'btn2') + '" data-act="export" type="button">Back up data</button><p class="help" style="margin:8px 0 0">Database size estimate against the Neon Free plan 1 GB reference. Neon may take time to reclaim space after deletions.</p>' :
      '<p class="help">' + esc((u && u.error) || 'Storage usage is not available yet.') + '</p>';
  const cardMonths = monthsDesc(cardData());
  const settingsYears = [...new Set([curYM.slice(0, 4), ...cardMonths.map((m) => m.ym.slice(0, 4))])].sort().reverse();
  const selectedYear = ui.settingsYear || curYM.slice(0, 4);
  const months = cardMonths.filter((m) => selectedYear === 'all' || m.ym.slice(0, 4) === selectedYear).map((m) => {
    const totalsForMonth = mtot(m), linked = m.items.some((it) => it.plan);
    return '<div class="settings-month"><div><b>' + esc(ymLabel(m.ym)) + '</b><div class="help">' + m.items.length + (m.items.length === 1 ? ' item' : ' items') + ' · ' + money(totalsForMonth.total) + ' total · ' + money(totalsForMonth.owe) + ' outstanding</div>' + (linked ? '<div class="help">Delete its linked installment plan before deleting this month.</div>' : '') + '</div><button class="plaque warn" data-delete-month="' + esc(m.ym) + '" type="button"' + (linked ? ' disabled title="Delete the linked installment plan first"' : '') + '>Delete month</button></div>';
  }).join('') || '<p class="help">No months found for this year.</p>';
  const cardRows = S.cards.map((c) => {
    const monthsOnCard = S.months.filter((m) => (m.cardId || 'card-default') === c.id).length;
    const plansOnCard = S.plans.filter((p) => (p.cardId || 'card-default') === c.id).length;
    const renameButton = '<button class="plaque" data-rename-card="' + esc(c.id) + '" type="button">Rename</button>';
    const hasRecords = monthsOnCard > 0 || plansOnCard > 0;
    const deleteBlocked = hasRecords || (!c.archived && activeCards().length <= 1);
    const deleteButton = '<button class="plaque warn" data-delete-card="' + esc(c.id) + '" type="button"' + (deleteBlocked ? ' disabled title="' + (hasRecords ? 'Cards with saved records can be hidden, but not deleted' : 'At least one card must remain active') + '"' : '') + '>Delete card</button>';
    const records = monthsOnCard + ' ' + (monthsOnCard === 1 ? 'month' : 'months') + ' · ' + plansOnCard + ' ' + (plansOnCard === 1 ? 'installment plan' : 'installment plans');
    if (c.archived) return '<div class="settings-month"><div><b>' + esc(c.name) + '</b><div class="help">' + esc(c.bank || 'Credit card') + ' · Hidden from selector · ' + records + ' preserved</div></div><div class="row-act">' + renameButton + '<button class="plaque" data-restore-card="' + esc(c.id) + '" type="button">Restore card</button>' + deleteButton + '</div></div>';
    const lastCard = activeCards().length === 1;
    return '<div class="settings-month"><div><b>' + esc(c.name) + (c.id === ui.cardId ? ' <span class="help">(current)</span>' : '') + '</b><div class="help">' + esc(c.bank || 'Credit card') + ' · ' + records + ' preserved</div></div><div class="row-act">' + renameButton + '<button class="plaque warn" data-hide-card="' + esc(c.id) + '" type="button"' + (lastCard ? ' disabled title="At least one card must remain active"' : '') + '>Hide card</button>' + deleteButton + '</div></div>';
  }).join('');
  const peopleRows = activePeople().map((p) => '<div class="settings-month sp-row"><b>' + esc(p.name) + ' <span class="pc-id">' + esc(idTag(p.key)) + '</span></b><details class="more"><summary aria-label="Actions for ' + esc(p.name) + '">⋮</summary><div class="menu"><button type="button" data-view-person="' + esc(p.key) + '">View cards</button><button type="button" data-rename-person="' + esc(p.key) + '">Edit</button><button type="button" class="danger" data-delete-person="' + esc(p.key) + '">' + TRASH + 'Delete</button></div></details></div>').join('') || '<p class="help">No people yet.</p>';
  const peopleSection = '<section class="counter settings-people"><h2>Manage people</h2><button class="plaque" data-act="person" type="button">Add person</button><div class="settings-month-list">' + peopleRows + '</div></section>';
  const look = window.theme || { style: 'classic', mode: 'light', color: 'original', name: 'CC Tracker' };
  const pick = (id, label, value, options) => '<label class="f">' + label + '<select id="' + id + '">' + options.map(([v, text]) => '<option value="' + v + '"' + (v === value ? ' selected' : '') + '>' + text + '</option>').join('') + '</select></label>';
  const lookSection = '<section class="counter settings-look"><div class="sign" style="color:var(--bronze);margin-bottom:8px">Appearance</div><h2>Theme</h2><form id="fname" class="name-row"><label class="f">Name in the sidebar and browser tab<input id="uiName" maxlength="24" autocomplete="off" placeholder="CC Tracker" value="' + esc(look.name && look.name !== 'CC Tracker' ? look.name : '') + '"></label><button class="counter-btn" type="submit">Save</button></form><div class="two-f">' + pick('uiStyle', 'Design', look.style, [['classic', 'Classic'], ['ios', 'iOS']]) + pick('uiMode', 'Light or dark', look.mode, [['light', 'Light'], ['dark', 'Dark'], ['auto', 'Match device']]) + pick('uiColor', 'Colors', look.color, [['original', 'Original'], ['pink', 'Pink'], ['neon', 'Neon']]) + '</div><p class="help" style="margin:12px 0 0">Saved on this device only.</p></section>';
  const account = '<section class="counter settings-account"><div class="sign" style="color:var(--bronze);margin-bottom:8px">Account</div><h2>Change master password</h2><p class="help" style="margin:0 0 18px">Your password is stored as a one-way hash. You will stay signed in on this device after changing it.</p>' +
    '<form id="fpassword" autocomplete="on">' + passwordField('currentPassword', 'Current password', 'current-password') + passwordField('newPassword', 'New password', 'new-password', true) + passwordField('confirmPassword', 'Confirm new password', 'new-password', true) +
    '<div class="err" id="passwordErr" role="alert"></div><div class="row-act" style="margin-top:16px"><button class="counter-btn" type="submit">Update password</button></div></form></section>';
  const storageSection = '<section class="counter settings-storage"><div class="row-act" style="justify-content:space-between"><div><div class="sign" style="color:var(--bronze);margin-bottom:8px">Storage</div><h2 style="margin:0">Database usage</h2></div><button class="plaque" data-storage-refresh type="button">Refresh</button></div>' + storage + '</section>';
  const cardsSection = '<section class="counter settings-cards"><div class="sign" style="color:var(--bronze);margin-bottom:8px">Cards</div><h2>Manage bank cards</h2><p class="help">Hide a card to keep its records and restore it later. Delete is available only for empty cards.</p><div class="settings-month-list">' + cardRows + '</div></section>';
  const monthsSection = '<section class="counter settings-months"><div class="sign" style="color:var(--bronze);margin-bottom:8px">Data maintenance</div><h2>Delete a month</h2><p class="help">Deleting a month permanently removes its transactions and removes that month from saved daily recovery copies. Download a backup first if you may need it later. Months containing installment payments must have their linked plan deleted first.</p><label class="f settings-year-filter">Show months from<select id="settingsYear"><option value="all"' + (selectedYear === 'all' ? ' selected' : '') + '>All years</option>' + settingsYears.map((year) => '<option value="' + year + '"' + (selectedYear === year ? ' selected' : '') + '>' + year + (year === curYM.slice(0, 4) ? ' (current year)' : '') + '</option>').join('') + '</select></label><div class="settings-month-list">' + months + '</div></section>';

  const views = { look: lookSection, password: account, cards: cardsSection, people: peopleSection, storage: storageSection, months: monthsSection };
  if (views[ui.setting]) return '<div class="settings-detail">' + views[ui.setting] + '</div>';
  const row = (key, value) => '<button class="set-row" data-setting="' + key + '" type="button"><span class="set-ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + SETTINGS[key][1] + '"/></svg></span><span class="set-label">' + SETTINGS[key][0] + '</span><span class="set-value">' + esc(value) + '</span><span class="set-chev" aria-hidden="true">›</span></button>';
  const group = (title, rows) => (title ? '<h2 class="set-title">' + title + '</h2>' : '') + '<div class="set-group">' + rows + '</div>';
  const names = { classic: 'Classic', ios: 'iOS', light: 'Light', dark: 'Dark', auto: 'Match device' };
  return '<div class="settings-list">' +
    group('', row('look', names[look.style] + ' · ' + names[look.mode]) + row('password', '')) +
    group('Tracker', row('cards', String(activeCards().length)) + row('people', String(activePeople().length))) +
    group('Data', row('storage', u && !u.error ? formatBytes(used) : '') + row('backup', '') + row('months', String(cardMonths.length))) + '</div>';
}

function formatBytes(bytes) {
  if (bytes < 1024) return bytes + ' B';
  const units = ['KB', 'MB', 'GB']; let n = bytes / 1024, i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return n.toFixed(2) + ' ' + units[i];
}

async function refreshStorage() {
  ui.storageLoading = true; render();
  try {
    const r = await fetch('/api/storage', { credentials: 'same-origin', cache: 'no-store' }), j = await r.json().catch(() => ({}));
    ui.storage = r.ok ? j : { error: j.error || 'Could not load database size.' };
  } catch { ui.storage = { error: 'Cannot reach the server to read database size.' }; }
  finally { ui.storageLoading = false; if (ui.page === 'settings') render(); }
}

function confirmDeleteMonth(ym) {
  const m = getM(S, ym, ui.cardId); if (!m) return;
  if (m.items.some((it) => it.plan)) { toast('Delete the linked installment plan first'); return; }
  const x = mtot(m);
  openModal('Delete ' + esc(ymLabel(ym)) + '?', '<p>This removes ' + m.items.length + (m.items.length === 1 ? ' item' : ' items') + ' totaling <b>' + money(x.total) + '</b> from this card and its saved daily recovery copies. This cannot be undone.</p><div class="err" id="monthDeleteErr" role="alert"></div><div class="row-act"><button class="counter-btn" data-confirm-month="' + esc(ym) + '" type="button">Delete month</button><button class="btn2" data-closem="1" type="button">Cancel</button></div>');
}

async function deleteMonth(ym, button) {
  const m = getM(S, ym, ui.cardId); if (!m) { closeModal(); render(); return; }
  button.disabled = true;
  const err = $('#monthDeleteErr');
  try {
    if (saving) while (saving) await new Promise((resolve) => setTimeout(resolve, 40));
    if (dirty) { clearTimeout(timer); await flush(); }
    if (dirty || conflict) { err.textContent = 'Your latest edits could not be saved. Resolve that first, then reload before deleting.'; return; }
    const data = structuredClone(S); data.months = data.months.filter((item) => !(item.ym === ym && (item.cardId || 'card-default') === ui.cardId));
    const r = await fetch('/api/month', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ym, cardId: ui.cardId, baseVersion: version, data }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { err.textContent = j.error || 'Could not delete this month.'; if (r.status === 409) { ui.banner = { kind: 'error', msg: 'Another device saved changes. Close this dialog and try again after syncing.' }; } return; }
    S = j.data; baseState = cloneState(j.data); version = j.version; dirty = false; conflict = false; conflictVersions = null; clearPending(); ui.storage = null; ui.ym = defaultYM(cardData(), curYM); closeModal(); render(); toast(ymLabel(ym) + ' deleted');
  } catch { err.textContent = 'Cannot reach the server. The month was not deleted.'; }
  finally { if ($('#monthDeleteErr')) button.disabled = false; }
}

function bannerHTML() {
  const b = ui.banner; if (!b) return '';
  if (b.kind === 'conflict') return '<div class="banner" role="alert"><span>Both devices edited the same information. Your changes are kept on this device.</span><button class="counter-btn" data-review-sync="1" type="button">Review changes</button></div>';
  if (b.kind === 'offline') return '<div class="banner" role="alert"><span>You seem to be offline. Your changes are kept on this device and will sync when you are back online.</span></div>';
  return '<div class="banner" role="alert"><span>Your last change did not save. ' + esc(b.msg || '') + '</span><button class="counter-btn" data-reload="1" type="button">Reload</button></div>';
}

function render() {
  if (!S) return;
  const cur = ui.page === 'statements' ? 'month' : ui.page;
  document.querySelectorAll('.dl,.tab').forEach((b) => { if (b.dataset.go === cur) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  const picker = $('#cardSelect');
  if (picker) picker.innerHTML = activeCards().map((c) => '<option value="' + esc(c.id) + '"' + (c.id === ui.cardId ? ' selected' : '') + '>' + esc(c.name) + (c.bank ? ' · ' + esc(c.bank) : '') + '</option>').join('');
  if (picker) picker.title = activeCard().name + (activeCard().bank ? ' · ' + activeCard().bank : '');
  const stack = $('#cardStack'); if (stack) stack.innerHTML = cardPickerHTML();
  const brand = $('.brand'); if (brand) brand.textContent = window.theme?.name || 'CC Tracker';
  const app = $('#app'); app.className = 'wrap' + (ui.anim ? ' anim' : ''); ui.anim = false;
  const back = '<div class="page-top">' + (ui.page === 'dashboard' ? '' : '<button class="btn2 back" data-back type="button" aria-label="Back"><span class="arrow" aria-hidden="true">← </span><svg class="chev" viewBox="0 0 12 20" width="12" height="20" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 2L2 10l8 8"/></svg>' + (ui.page === 'settings' && ui.setting ? '<span class="to">Settings</span><span class="plain">Back</span>' : 'Back') + '</button>') + '<div>' + (ui.page === 'settings' ? '<div class="sign">' + esc(activeCard().name) + '</div><h1>' + esc(SETTINGS[ui.setting]?.[0] || 'Settings') + '</h1>' : cardHeading()) + '<span class="help sync-status" data-sync-status role="status"' + (syncStatus() === 'Saved' ? ' hidden' : '') + '>' + esc(syncStatus()) + '</span></div>' + (ui.page === 'settings' ? '<button class="btn2 settings-refresh" data-refresh-site="1" type="button">Refresh</button>' : '') + '</div>';
  app.innerHTML = '<div id="syncBanner">' + bannerHTML() + '</div>' + back + (ui.page === 'month' ? pageMonth() : ui.page === 'people' ? pagePeople() : ui.page === 'statements' ? pageStatements() : ui.page === 'plans' ? pagePlans() : ui.page === 'settings' ? pageSettings() : pageDashboard());
  $('#dept').classList.toggle('open', ui.menu); $('#menuBtn').setAttribute('aria-expanded', ui.menu);
  $('#menuBackdrop').hidden = !ui.menu;
  const shell = $('#shell'); if (shell) shell.classList.toggle('is-ov', ui.page === 'dashboard');
  if (ui.page === 'dashboard') watchOverview();
  if ($('#soaBody')) renderSOA();
  if ($('#personBody')) renderPersonItems();
  if (ui.page === 'settings' && !ui.storage && !ui.storageLoading) refreshStorage();
}
/* Card name, bank and credit limit at the top of every page, with a pencil to edit all three. */
const PENCIL = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z"/></svg>';
const cardLimit = (c) => (typeof c.limit === 'number' ? c.limit : c.id === 'card-default' && typeof S.limit === 'number' ? S.limit : 0);
function cardHeading() {
  const c = activeCard(), lim = cardLimit(c);
  return '<h1 class="card-title"><span class="ct-name">' + esc(c.name) + (c.bank ? ' <span class="ct-bank">– ' + esc(c.bank) + '</span>' : '') + '</span><span class="ct-limit n" title="Credit limit">' + (lim ? money(lim).replace('.00', '') : 'No limit set') + '</span><button class="ct-edit" data-edit-card="' + esc(c.id) + '" type="button" aria-label="Edit card name, bank and credit limit" title="Edit card">' + PENCIL + '</button></h1>';
}
/* Card picker: the cards sit in a stack; the arrow brings the next one to the front. */
/* Card colors come from the theme palette, so they always match the chosen design and mode. */
const CARD_COLORS = [['theme', 'Theme'], ['titanium', 'Titanium black'], ['gold', 'Gold'], ['platinum', 'Platinum silver'], ['blue', 'Classic blue'], ['emerald', 'Emerald'], ['rosegold', 'Rose gold']];
const colorKey = (v) => (CARD_COLORS.some((x) => x[0] === v) ? v : 'theme');
const cardColor = (c) => 'cc-' + colorKey(c.color);
/* Card picker: a stack that always keeps the same size. Tap a card behind to bring it to the front; tap the front card for the next one. */
const cardView = () => { try { return localStorage.getItem('cc-cardview') || 'cards'; } catch { return 'cards'; } };
const VIEW_ICONS = { cards: 'M3 9h18v11H3zM6 5h12M8 2h8', list: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01', dropdown: 'M3 5h18v6H3zM15 8l1.5 1.5L18 8M3 15h18M3 19h12' };
function cardPickerHTML() {
  const v = cardView(), list = activeCards();
  const tools = '<div class="cs-views" role="group" aria-label="Card view">' + Object.keys(VIEW_ICONS).map((k) => '<button type="button" data-card-view="' + k + '" aria-pressed="' + (v === k) + '" title="' + k.charAt(0).toUpperCase() + k.slice(1) + ' view"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + VIEW_ICONS[k] + '"/></svg></button>').join('') + '</div>';
  let body;
  if (v === 'list') body = '<div class="cs-list">' + list.map((c) => '<button type="button" class="cs-row' + (c.id === ui.cardId ? ' on' : '') + '" data-pick-card="' + esc(c.id) + '"' + (c.id === ui.cardId ? ' aria-current="true"' : '') + '><i class="' + cardColor(c) + '"></i><span><b>' + esc(c.name) + '</b><small>' + esc(c.bank || 'Credit card') + '</small></span></button>').join('') + '</div>';
  else if (v === 'dropdown') body = '<select id="cardSelect" aria-label="Credit card">' + list.map((c) => '<option value="' + esc(c.id) + '"' + (c.id === ui.cardId ? ' selected' : '') + '>' + esc(c.name) + (c.bank ? ' · ' + esc(c.bank) : '') + '</option>').join('') + '</select>';
  else body = cardStackHTML();
  return '<div class="cs-head"><button class="plaque cs-add" data-act="addcard" type="button">+ Add Card</button>' + tools + '</div>' + body;
}
function cardStackHTML() {
  const list = activeCards(), at = Math.max(0, list.findIndex((c) => c.id === ui.cardId));
  const order = list.slice(at).concat(list.slice(0, at)), shown = order.slice(0, 5), n = shown.length;
  // farther cards show as thin color strips; the 2 nearest keep their name label
  const backList = shown.slice(1).reverse(), nb = backList.length, gap = (j) => (j >= nb - 2 ? 24 : 10);
  let off = 0; const tops = backList.map((_, j) => { const t = off; off += gap(j); return t; });
  const backs = backList.map((c, j) => { const thin = j < nb - 2, inset = (nb - j) * 6; return '<button class="cs-card cs-back ' + cardColor(c) + (thin ? ' cs-thin' : '') + '" data-cid="' + esc(c.id) + '" data-pick-card="' + esc(c.id) + '" type="button" style="--k:' + Math.max(0, j - nb + 2) + ';--top:' + tops[j] + 'px;--in:' + inset + 'px" title="Switch to ' + esc(c.name) + '"><span class="cs-peek">' + (thin ? '' : esc(c.name) + (c.bank ? ' · ' + esc(c.bank) : '')) + '</span></button>'; }).join('');
  const c = shown[0], lim = cardLimit(c), anim = ui.cardAnim ? ' cs-anim' : ''; ui.cardAnim = false;
  return '<div class="cs-wrap" style="--pt:' + off + 'px">' + backs + (list.length > 1 ? '<button class="cs-card cs-front ' + cardColor(c) + anim + '" data-cid="' + esc(c.id) + '" data-pick-card="' + esc(order[1].id) + '" type="button" title="Tap for the next card"' : '<div class="cs-card cs-front ' + cardColor(c) + anim + '"') + '>' + cardFace(c, lim) + (list.length > 1 ? '<span class="cs-count">' + (at + 1) + '/' + list.length + '</span></button>' : '</div>') + '</div>';
}
const cardFace = (c, lim) => '<span class="cs-bank">' + esc(c.bank || 'Credit card') + '</span><b class="cs-name">' + esc(c.name) + '</b><span class="cs-limit n">' + (lim ? 'Limit ' + money(lim).replace('.00', '') : '') + '</span>';
function pickCard(id) {
  if (!activeCards().some((c) => c.id === id)) return;
  if (id !== ui.cardId && !ui.noCardAnim) ui.cardAnim = true; ui.noCardAnim = false; ui.cardId = id; try { localStorage.setItem('cc-card-' + location.host, id); } catch {}
  ui.ym = ui.pm = defaultYM(cardData(), curYM); ui.settingsYear = null; ui.storage = null; ui.anim = true; render();
}
function go(p) { if (ui.page !== p) ui.previous = ui.page; ui.anim = true; ui.page = p; ui.setting = null; ui.sure = null; ui.menu = false; render(); window.scrollTo(0, 0); }

/* ---------- modals ---------- */
function openModal(title, body, cls, host = '#modal') {
  if (host === '#modal') ui.formDirty = false;
  $(host).innerHTML = '<div class="scrim"><div class="sheet' + (cls ? ' ' + cls : '') + '" role="dialog" aria-modal="true" aria-labelledby="mtitle"><div class="sheet-h"><h2 id="mtitle" style="margin:0">' + title + '</h2><button class="xb" data-closem="1" type="button" aria-label="Close">✕</button></div>' + body + '</div></div>';
  const f = $(host + ' input:not([type=hidden]):not([type=checkbox]):not([type=file])'); if (f) f.focus();
}
function closeModal(host = '#modal') {
  const el = $(host); if (el) el.innerHTML = '';
  if (host === '#modal') { ui.soa = null; ui.pendingPayment = null; ui.formDirty = false; } else ui.copy = null;
}
/* Closing a form with unsaved changes (Cancel, the X, a tap outside, Escape) asks first. */
function requestClose(host = '#modal') {
  if (host === '#modal' && ui.formDirty && $('#modal form')) {
    openModal('Discard changes?', '<div class="payment-confirm-copy"><p>You have changes that are not saved. If you close now, they will be lost.</p></div><div class="row-act payment-confirm-actions"><button class="counter-btn" data-closem="1" type="button">Continue editing</button><button class="btn2 danger-btn" data-discard="1" type="button">Discard</button></div>', '', '#modal2');
    return;
  }
  closeModal(host);
}

/* "Who pays", shared by Add charge and New installment */
function payersHTML(rows, help) {
  return '<div><div style="font-weight:600;margin-bottom:6px">Who pays</div><div id="rows">' + rows.map((r) => prow(r.p, r.a, rows.length > 1)).join('') + '</div><div class="row-act"><button class="btn2" data-addrow="1" type="button">Add payer</button><button class="btn2" data-equal="1" type="button">Split equally</button></div><div class="help" id="assigned" style="margin-top:8px" aria-live="polite"></div><div class="help">' + help + '</div></div>';
}
/* Returns {shares: [{p, a}]} for the filled rows, or {error}. */
function readShares(tot) {
  const rows = readRows().filter((r) => r.p || r.a !== '');
  if (!rows.length || rows.some((r) => !r.p)) return { error: 'Choose a person for every row.' };
  const seen = {}; for (const r of rows) { const k = r.p.toLowerCase(); if (seen[k]) return { error: r.p + ' is listed twice. Combine their shares into one row.' }; seen[k] = 1; }
  if (rows.length === 1) return { shares: [{ p: rows[0].p, a: tot }] };
  let sum = 0; const shares = rows.map((r) => { const a = r2(parseFloat(r.a) || 0); sum += Math.round(a * 100); return { p: r.p, a }; });
  if (sum !== Math.round(tot * 100)) return { error: 'The shares add up to ' + money(sum / 100) + ' but the total is ' + money(tot) + '. Press Split equally or fix the amounts.' };
  if (shares.some((s) => !(s.a > 0))) return { error: 'Every share must be more than zero.' };
  return { shares };
}

/* a payer row: a real dropdown of people, plus "New person" */
function personOptions(sel) {
  const names = nameList(); const low = (sel || '').toLowerCase();
  if (sel && !names.some((n) => n.toLowerCase() === low)) names.push(sel);
  return '<option value=""' + (sel ? '' : ' selected') + ' disabled>Choose person</option>' + names.map((n) => '<option value="' + esc(n) + '"' + (sel && n.toLowerCase() === low ? ' selected' : '') + '>' + esc(n) + (idOf(personKey(n)) ? ' · ' + idTag(personKey(n)) : '') + '</option>').join('') + '<option value="__new">+ New person…</option>';
}
function prow(p, a, rm) {
  return '<div class="prow"><select class="pn" aria-label="Payer">' + personOptions(p) + '</select><input class="pa" type="number" step="0.01" min="0" value="' + (a === '' ? '' : a) + '" placeholder="Share (₱)" aria-label="Share amount" inputmode="decimal"><button class="xb" data-rmrow="1" type="button" aria-label="Remove payer"' + (rm ? '' : ' style="visibility:hidden"') + '>✕</button><input class="pnew" hidden placeholder="New person\'s name" aria-label="New person name" autocomplete="off"></div>';
}
function readRows() {
  return [...document.querySelectorAll('#modal .prow')].map((r) => {
    const sel = r.querySelector('.pn').value;
    return { p: sel === '__new' ? r.querySelector('.pnew').value.trim() : sel, a: r.querySelector('.pa').value };
  });
}
function writeRows(rows) { $('#rows').innerHTML = rows.map((r) => prow(r.p, r.a, rows.length > 1)).join(''); updateAssigned(); }
function updateAssigned() {
  const el = $('#assigned'); if (!el) return;
  updatePlanPrev();
  const tot = parseFloat($('#mt2').value) || 0; let sum = 0;
  readRows().forEach((r) => { sum += Math.round((parseFloat(r.a) || 0) * 100); });
  const diff = Math.round(tot * 100) - sum;
  el.textContent = 'Assigned ' + money(sum / 100) + ' of ' + money(r2(tot)) + (diff === 0 ? ' · matches' : diff > 0 ? ' · ' + money(diff / 100) + ' left to assign' : ' · ' + money(-diff / 100) + ' too much');
}
function openCharge(itemId, person) {
  const D = cardData(), f = itemId ? findItem(D, itemId) : null, ms = monthsDesc(D);
  if (!ms.length) { openMonth(curYM); return; }
  const ym = f ? f.m.ym : (D.months.some((m) => m.ym === ui.ym) ? ui.ym : ms[0].ym);
  const rows = f ? f.it.shares.map((s) => ({ p: s.p, a: s.a })) : [{ p: person || '', a: '' }];
  openModal(f ? 'Split or edit bill' : 'Add charge', '<form id="fcharge" data-item="' + (itemId || '') + '">' +
    '<div class="two-f"><label class="f">Month<select id="mm2"' + (f ? ' disabled' : '') + '>' + ms.map((m) => '<option value="' + m.ym + '"' + (m.ym === ym ? ' selected' : '') + '>' + esc(ymLabel(m.ym)) + '</option>').join('') + '</select></label>' +
    '<label class="f">Total bill (₱)<input id="mt2" type="number" step="0.01" min="0.01" required inputmode="decimal" value="' + (f ? f.it.a : '') + '"></label></div>' +
    '<label class="f">Product or place<input id="mp2" required autocomplete="off" value="' + esc(f ? f.it.d : '') + '" placeholder="Example: Dinner at Rustica"><span class="help">What was bought.</span></label>' +
    payersHTML(rows, 'One payer pays the whole bill. For a shared bill, add each person and press Split equally, or type each share.') +
    '<div class="err" id="err" role="alert"></div><div class="row-act"><button class="counter-btn" type="submit">' + (f ? 'Save bill' : 'Add to card') + '</button><button class="btn2" data-closem="1" type="button">Cancel</button></div></form>');
  updateAssigned();
}
function openRenamePerson(key) {
  const p = activePeople().find((p) => p.key === key); if (!p) return;
  openModal('Rename person', '<form id="frenameperson" data-key="' + esc(key) + '"><label class="f">Name<input id="renamePersonName" value="' + esc(p.name) + '" required maxlength="80"></label><div class="err" id="err" role="alert"></div><div class="row-act"><button class="counter-btn" type="submit">Save name</button><button class="btn2" data-closem="1" type="button">Cancel</button></div></form>');
}
const stamp = () => { const d = new Date(); return pad(d.getMonth() + 1) + pad(d.getDate()) + d.getFullYear() + '-' + pad(d.getHours()) + pad(d.getMinutes()); };
const addDaysISO = (iso, n) => { const d = new Date(iso + 'T00:00:00'); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
const todayISO = () => { const t = new Date(); return t.getFullYear() + '-' + pad(t.getMonth() + 1) + '-' + pad(t.getDate()); };
const seg = (id, items) => '<div class="seg" role="group">' + items.map(([v, label]) => '<button type="button" data-set="' + id + '=' + v + '" aria-pressed="false">' + label + '</button>').join('') + '</div>';
const offsetSelect = (value) => '<label class="f">First payment<select id="poffset">' + [['0', 'Same day as the start date'], ['1', '1 month after the start date'], ['2', '2 months after the start date']].map(([v, l]) => '<option value="' + v + '"' + (String(value) === v ? ' selected' : '') + '>' + l + '</option>').join('') + '</select></label>';
const chev = (d) => '<svg viewBox="0 0 12 20" width="10" height="16" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + d + '"/></svg>';
/* a date field with arrows that move it one month back or forward */
const dateStep = (value) => '<div class="date-step"><button class="btn2 step" type="button" data-month-step="-1" aria-label="Previous month">' + chev('M10 2L2 10l8 8') + '</button><input id="pstart" type="date" value="' + value + '"><button class="btn2 step" type="button" data-month-step="1" aria-label="Next month">' + chev('M2 2l8 8-8 8') + '</button></div>';
const options = (items, value) => items.map(([v, l]) => '<option value="' + v + '"' + (String(v) === String(value) ? ' selected' : '') + '>' + l + '</option>').join('');
function openPlan() {
  const today = todayISO(), custom = [['custom', 'Custom…']];
  openModal('New installment', '<form id="fplan" class="plan-form" novalidate>' +
    '<div class="plan-grid"><label class="f">Product<input id="pp" autocomplete="off" placeholder="Example: Washing machine"></label><label class="f">Loan amount (₱)<input id="mt2" type="number" step="0.01" min="0.01" inputmode="decimal"></label></div>' +
    payersHTML([{ p: '', a: '' }], 'Share is how much of the loan each person owes. One payer owes all of it. For several people, press Split equally or type each share.') +
    '<h3 class="sec">Terms</h3><div class="plan-grid">' +
    '<div class="f"><label for="pnsel">How many months to pay?</label><select id="pnsel">' + options([1, 2, 3, 4, 5, 6, 9, 12, 18, 24].map((n) => [n, n + (n === 1 ? ' month' : ' months')]).concat(custom), 3) + '</select><input id="pn" type="number" min="1" max="120" step="1" value="3" inputmode="numeric" aria-label="Number of months" hidden></div>' +
    '<div class="f"><label for="pratesel">Interest rate per month</label><select id="pratesel">' + options([[0, '0% (no interest)'], [5, '5% a month'], [7, '7% a month'], [10, '10% a month']].concat(custom), 7) + '</select><input id="prate" type="number" min="0" step="0.01" value="7" inputmode="decimal" aria-label="Interest rate per month (%)" hidden></div>' +
    '<div class="f"><label for="pmethod">Interest method</label><select id="pmethod">' + options([['flat', 'Flat rate'], ['reducing', 'Reducing balance']], 'flat') + '</select></div>' +
    '<div class="f"><label for="pfeesel">Admin fee (optional)</label><select id="pfeesel">' + options([['none', 'None'], [50, '₱50'], [100, '₱100'], [150, '₱150']].concat(custom), 'none') + '</select><input id="pfee" type="number" min="0" step="10" inputmode="decimal" placeholder="Amount (₱)" aria-label="Admin fee" hidden><span class="help">Charged one time, in the first month.</span></div></div>' +
    '<div class="plan-grid"><div class="plan-col"><h3 class="sec">Dates</h3><div class="f"><label for="pstart">When does the loan start?</label>' + '<select id="pstartsel" aria-label="Start date shortcut">' + options([['today', 'Today'], ['yesterday', 'Yesterday'], ['tomorrow', 'Tomorrow'], ['custom', 'Pick a date…']], 'today') + '</select>' + dateStep(today) + '</div></div>' +
    '<div class="plan-col"><h3 class="sec">Payment and Dues</h3>' + offsetSelect(1) + '<label class="f">Due day<input id="pday" type="number" min="1" max="31" inputmode="numeric"><span class="help" id="pdayhelp"></span></label></div></div>' +
    '<h3 class="sec">Summary</h3><div class="prev loan-prev" id="prev" aria-live="polite"></div><div class="err" id="err" role="alert"></div>' +
    '<div class="row-act form-actions"><div class="act-main"><button class="counter-btn" type="submit">Create</button><button class="btn2" data-closem="1" type="button">Cancel</button></div><div class="act-copy" role="group" aria-label="Download a copy"><span class="act-label">Download a copy:</span><button class="btn2 sm" data-plancopy="borrower" type="button">Borrower</button><button class="btn2 sm" data-plancopy="private" type="button">Private</button><button class="btn2 sm" data-plancopy="shared" type="button" hidden>Shared</button></div></div></form>', 'wide plan-sheet');
  syncPlanForm(); updatePlanPrev();
}
/* chips light up when they match the field; the due day follows the start date until it is typed by hand */
function syncPlanForm() {
  document.querySelectorAll('#modal [data-set]').forEach((b) => { const [id, v] = b.dataset.set.split('='); b.setAttribute('aria-pressed', String($('#' + id)?.value === v)); });
  const start = $('#pstart')?.value, day = $('#pday');
  const shortcut = $('#pstartsel');
  if (shortcut && start) {
    const t = todayISO(), v = start === t ? 'today' : start === addDaysISO(t, -1) ? 'yesterday' : start === addDaysISO(t, 1) ? 'tomorrow' : 'custom';
    if (shortcut.value !== v) { shortcut.value = v; shortcut.dispatchEvent(new Event('dd:refresh', { bubbles: true })); }
  }
  if (!start || !day) return;
  const first = L.addMonthsISO(start, +$('#poffset').value);
  if (!day.dataset.touched) day.value = +first.slice(8);
  const months = parseInt($('#pn')?.value || day.dataset.months, 10), d = parseInt(day.value, 10), help = $('#pdayhelp');
  if (help && d >= 1 && d <= 31 && months >= 1) help.textContent = 'First payment ' + fdue(L.dueOn(first.slice(0, 7), d)) + ' · last ' + fdue(L.dueOn(addM(first.slice(0, 7), months - 1), d));
}
/* Reads the New installment form: {error} or {plan, rows}. The loan math is the lending-solver's (see logic.js). */
function readPlanForm() {
  const num = (id) => parseFloat($(id).value);
  const loan = r2(num('#mt2')), months = parseInt($('#pn').value, 10), rate = num('#prate'), fee = $('#pfee').value === '' ? 0 : num('#pfee');
  const method = $('#pmethod').value, startDate = $('#pstart').value, offset = +$('#poffset').value, day = parseInt($('#pday').value, 10);
  let error = '';
  if (!(loan > 0)) error = 'Enter a loan amount greater than 0.';
  else if (!(months >= 1 && months <= 120)) error = 'Enter a term between 1 and 120 months.';
  else if (!(rate >= 0)) error = 'Enter an interest rate of 0 or more.';
  else if (!startDate) error = 'Pick a start date.';
  else if (!(fee >= 0 && fee < loan)) error = 'The admin fee must be 0 or more, and less than the loan.';
  else if (!(day >= 1 && day <= 31)) error = 'The due day must be from 1 to 31.';
  if (error) return { error };
  const shares = readShares(loan), split = shares.error ? [{ p: 'Borrower', a: loan }] : shares.shares;
  const plan = { id: 'p' + uid(), name: $('#pp').value.trim(), payers: split.map((x) => x.p), loan, rate, method, fee, months, offset, startDate, start: L.addMonthsISO(startDate, offset).slice(0, 7), day, skip: null, gen: true, cardId: ui.cardId, split };
  const rows = L.loanRows(plan);
  if (rows.some((r) => r.shares.some((x) => !(x.a > 0)))) return { error: 'Each share is too small to split over ' + months + ' months.' };
  plan.total = rows.reduce((t, r) => t + Math.round(r.payment * 100), 0) / 100;
  return { plan, rows, sharesError: shares.error };
}
function loanMetrics(p, rows) {
  const pay = r2(rows[0].payment - rows[0].fee), last = rows[rows.length - 1].payment;
  return { pay, last, same: rows.every((r, i) => Math.abs(r.payment - (i === 0 ? r.fee : 0) - pay) < 0.011),
    interest: r2(rows.reduce((t, r) => t + r.interest, 0)), repay: p.total, eff: L.effectiveRate(p.loan, rows) * 100 };
}
function updatePlanPrev() {
  const el = $('#prev'); if (!el) return;
  const r = readPlanForm();
  document.querySelectorAll('[data-plancopy]').forEach((b) => { b.disabled = !!r.error; });
  const sharedBtn = document.querySelector('[data-plancopy="shared"]'); if (sharedBtn) sharedBtn.hidden = !(r.plan && r.plan.split.length > 1);
  if (r.error) { el.innerHTML = '<span class="help">' + esc(r.error) + '</span>'; return; }
  const { plan: p, rows } = r, m = loanMetrics(p, rows);
  el.innerHTML = '<div class="help">Monthly payment</div><div class="big n">' + money(m.pay) + '</div><div class="help">for ' + p.months + (p.months === 1 ? ' month' : ' months') + (m.same ? '' : ' (last payment ' + money(m.last) + ')') + '</div>' +
    '<div class="stats"><div><span class="help">Total interest</span><b class="n">' + money(m.interest) + '</b></div><div><span class="help">Total repayment</span><b class="n">' + money(m.repay) + '</b></div>' + (p.fee > 0 ? '<div><span class="help">Admin fee (month 1)</span><b class="n">' + money(p.fee) + '</b></div>' : '') + '<div><span class="help">Effective rate</span><b class="n">' + m.eff.toFixed(2) + '% / mo</b></div></div>' +
    (p.split.length > 1 ? '<div class="help" style="margin-top:8px">' + rows[Math.min(1, rows.length - 1)].shares.map((x) => esc(x.p) + ': <b>' + money(x.a) + '</b> a month').join('<br>') + '</div>' : '');
}
function openEditPlan(id) {
  const p = S.plans.find((x) => x.id === id); if (!p) return;
  const startDate = p.startDate || L.dueOn(p.start, p.day), offset = p.startDate ? p.offset || 0 : 0, locked = !!p.skip;
  const auto = +L.addMonthsISO(startDate, offset).slice(8) === (p.day || 1);
  const whole = p.loan !== undefined ? p.loan : p.total, cur = p.split && p.split.length ? p.split : equalSplit(whole, p.payers);
  openModal('Edit installment', '<form id="feditplan" data-id="' + esc(id) + '"><label class="f">Name<input id="pp" maxlength="80" value="' + esc(p.name) + '"></label>' +
    '<input id="mt2" type="hidden" value="' + whole + '">' + payersHTML(cur.map((x) => ({ p: x.p, a: x.a })), 'Split the ' + money(whole) + ' between people. Only months with no payment yet are re-split; paid months stay as they are.') +
    (locked ? '<p class="help" style="margin:0">This plan includes payments from earlier bills, so its dates cannot be moved. You can still rename it.</p>' :
      '<div class="f"><label for="pstart">Start date</label>' + dateStep(startDate) + '</div><div class="two-f">' + offsetSelect(offset) + '<label class="f">Due day<input id="pday" type="number" min="1" max="31" inputmode="numeric" value="' + (p.day || 1) + '" data-months="' + p.months + '"' + (auto ? '' : ' data-touched="1"') + '><span class="help" id="pdayhelp"></span></label></div>' +
      '<p class="help" style="margin:0">Moving the dates moves every payment of this plan to its new month. Payments already marked paid move with it. Amounts do not change.</p>') +
    '<div class="err" id="err" role="alert"></div><div class="row-act"><button class="counter-btn" type="submit">Save changes</button><button class="btn2" data-closem="1" type="button">Cancel</button></div></form>');
  syncPlanForm();
}

/* ---------- payment schedule pictures (borrower copy and private copy) ---------- */
function loanLine(p) {
  return p.loan === undefined ? '' : '<div class="help">Loan ' + money(r2(p.loan)) + ' · ' + p.rate + '% a month (' + (p.method === 'flat' ? 'flat rate' : 'reducing balance') + ')' + (p.fee > 0 ? ' · admin fee ' + money(p.fee) : '') + '</div>';
}
/* The rows of a schedule picture, for a plan being created (rows come from the form) or one that is saved. */
/* What each payer owes: their share of the loan, interest, and their part of every month. */
function sharedInfo(p, info) {
  const month = (k) => info?.rows[k].item;
  if (p.loan !== undefined) {
    const per = L.loanShares(p);
    return { people: per.map((x) => ({ name: x.p, share: x.share, interest: r2(x.rows.reduce((t, r) => t + r.interest, 0)) })),
      parts: [...Array(p.months).keys()].map((k) => per.map((x) => month(k)?.shares.find((q) => q.p === x.p)?.a ?? x.rows[k].payment)) };
  }
  const parts = [...Array(p.months).keys()].map((k) => p.payers.map((n) => month(k)?.shares.find((q) => q.p === n)?.a ?? 0));
  return { people: p.payers.map((name) => ({ name, share: null, interest: null })), parts };
}
/* The rows of a schedule picture, for a plan being created (rows come from the form) or one that is saved. */
function scheduleSheet(p, saved) {
  const lr = p.loan !== undefined ? L.loanRows(p) : null, info = saved ? planInfo(cardData(), p) : null;
  const group = p.payers.length > 1 ? sharedInfo(p, info) : null;
  let remaining = r2(p.total), interest = 0, principal = 0, payment = 0;
  const rows = [...Array(p.months).keys()].map((k) => {
    const pay = info ? info.rows[k].amount : lr[k].payment;
    const row = { n: k + 1, due: L.dueOn(addM(p.start, k), p.day), payment: pay, interest: lr ? lr[k].interest : 0, principal: lr ? lr[k].principal : pay, status: info && info.rows[k].paid ? 'Paid' : '' };
    if (group) row.parts = group.parts[k];
    remaining = r2(remaining - pay); row.balance = lr ? lr[k].balance : Math.max(0, remaining);
    payment += Math.round(pay * 100); interest += Math.round(row.interest * 100); principal += Math.round(row.principal * 100);
    return row;
  });
  const totals = { payment: payment / 100, interest: interest / 100, principal: principal / 100 };
  const each = (rows[1] || rows[0]).payment, n = p.months + (p.months === 1 ? ' month' : ' months');
  const who = (p.name || 'New installment') + (p.payers.length ? ' · ' + p.payers.join(', ') : '');
  const fee = p.fee > 0 ? 'Admin fee (one-time) ' + money(p.fee) + ' is included in month 1' : '';
  const method = p.method === 'flat' ? 'flat rate' : 'reducing balance';
  const lines = lr ? {
    borrower: [who, 'Loan amount ' + money(p.loan) + '   |   Term ' + n, 'Interest rate ' + p.rate + '% per month   |   Monthly payment ' + money(each), fee].filter(Boolean),
    private: [who, 'Loan ' + money(p.loan) + ' for ' + n + ' at ' + p.rate + '% per month (' + method + ')', 'Monthly payment ' + money(each) + '   |   Total interest ' + money(totals.interest) + '   |   Total repayment ' + money(totals.payment), fee, 'Effective rate ' + (L.effectiveRate(p.loan, lr) * 100).toFixed(2) + '% per month'].filter(Boolean),
  } : { borrower: [who, 'Total price ' + money(p.total) + '   |   Term ' + n, 'Monthly payment ' + money(each)], private: [who, 'Total price ' + money(p.total) + ' over ' + n, 'Monthly payment ' + money(each) + '   |   Total ' + money(totals.payment)] };
  let people;
  if (group) {
    people = group.people.map((x, i) => ({ ...x, total: rows.reduce((t, r) => t + Math.round(r.parts[i] * 100), 0) / 100, monthly: (rows[1] || rows[0]).parts[i] }));
    lines.shared = [who, lr ? 'Loan ' + money(p.loan) + ' shared by ' + people.length + ' people for ' + n + ' at ' + p.rate + '% per month (' + method + ')' : 'Total price ' + money(p.total) + ' shared by ' + people.length + ' people for ' + n]
      .concat(people.flatMap((x) => [x.name + (x.share === null ? '' : ': ' + (x.share / p.loan * 100).toFixed(1) + '% of the loan (' + money(x.share) + ')'), '      ' + (x.share === null ? '' : 'interest ' + money(x.interest) + '   |   ') + 'total ' + money(x.total) + '   |   ' + money(x.monthly) + ' a month']))
      .concat(p.fee > 0 ? ['Admin fee ' + money(p.fee) + ' is shared in the same proportion and added to month 1'] : []);
  }
  return { name: p.name, rows, totals, lines, people };
}
/* The shared pictures are always light, so they stay readable wherever they are sent. */
function pictureStyle() {
  const ios = document.documentElement?.dataset.style === 'ios';
  const c = ios ? { bg: '#f2f2f7', card: '#ffffff', ink: '#000000', accent: '#0066d6', label: '#a84b00', line: '#d1d1d6', muted: '#3a3a3c' }
    : { bg: '#f6f4ec', card: '#fbfaf3', ink: '#2b2a24', accent: '#556b2f', label: '#8a6d3b', line: '#e3e0d2', muted: '#3c4429' };
  const tint = { pink: ['#c2185b', '#8e3a9d'], neon: ['#5b21ff', '#c400a8'] }[document.documentElement?.dataset.color];
  if (tint) [c.accent, c.label] = tint;
  return { c, family: ios ? '-apple-system, BlinkMacSystemFont, Inter, Arial' : 'Arial' };
}
function scheduleCanvas(sheet, mode) {
  const { c, family } = pictureStyle(), borrower = mode === 'borrower', shared = mode === 'shared', pad = 40, rowH = 46, headH = 50;
  const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d');
  const names = shared ? sheet.people.map((x) => x.name) : [];
  ctx.font = '600 17px ' + family;
  const cols = shared ? [['Month', 90, 'l'], ['Due date', 170, 'l']].concat(names.map((n) => [n, Math.max(150, Math.ceil(ctx.measureText(n).width) + 30), 'r']), [['Total', 150, 'r']])
    : borrower ? [['Month', 110, 'l'], ['Due date', 260, 'l'], ['Payment', 250, 'r']]
    : [['Month', 90, 'l'], ['Due date', 170, 'l'], ['Payment', 150, 'r'], ['Interest', 140, 'r'], ['Principal', 150, 'r'], ['Balance', 150, 'r'], ['Status', 150, 'l']];
  const tableW = cols.reduce((t, k) => t + k[1], 0), lines = sheet.lines[mode], rows = sheet.rows;
  ctx.font = '400 18px ' + family;
  const W = Math.max(tableW, ...lines.map((t) => Math.ceil(ctx.measureText(t).width))) + pad * 2; // the picture is never narrower than its text
  const topH = 56 + 32 * lines.length + 20, H = pad + topH + headH + rowH * rows.length + rowH + pad + 24;
  // ponytail: scaled down past ~16M pixels (the iPhone canvas limit); a 120-month schedule stays well under it.
  const S2 = 2 * Math.min(1, Math.sqrt(16e6 / (W * H * 4)));
  canvas.width = Math.round(W * S2); canvas.height = Math.round(H * S2); ctx.setTransform(S2, 0, 0, S2, 0, 0);
  const text = (t, x, y, color, weight, size, align) => { ctx.font = weight + ' ' + size + 'px ' + family; ctx.fillStyle = color; ctx.textAlign = align; ctx.fillText(t, x, y); };
  const cell = (t, k, x, y, color, weight, size) => (k[2] === 'r' ? text(t, x + k[1] - 14, y, color, weight, size, 'right') : text(t, x + 14, y, color, weight, size, 'left'));
  ctx.fillStyle = c.card; ctx.fillRect(0, 0, W, H); ctx.textBaseline = 'middle';
  text('Payment schedule', pad, pad + 16, c.ink, 700, 30, 'left');
  lines.forEach((t, i) => text(t, pad, pad + 56 + 32 * i, i === 0 ? c.ink : c.muted, i === 0 ? 600 : 400, 18, 'left'));
  let y = pad + topH; const top = y;
  ctx.fillStyle = c.accent; ctx.fillRect(pad, y, tableW, headH);
  let x = pad; cols.forEach((k) => { cell(k[0], k, x, y + headH / 2, '#ffffff', 600, 17); x += k[1]; });
  y += headH;
  rows.forEach((r, i) => {
    if (i % 2) { ctx.fillStyle = c.bg; ctx.fillRect(pad, y, tableW, rowH); }
    const cells = shared ? [String(r.n), fdue(r.due)].concat(r.parts.map(money), [money(r.payment)])
      : borrower ? [String(r.n), fdue(r.due), money(r.payment)] : [String(r.n), fdue(r.due), money(r.payment), money(r.interest), money(r.principal), money(r.balance), r.status];
    let cx = pad; cols.forEach((k, j) => { cell(cells[j], k, cx, y + rowH / 2, r.status === 'Paid' && mode === 'private' && j === 6 ? c.accent : c.ink, 400, 17); cx += k[1]; });
    y += rowH;
  });
  ctx.fillStyle = c.line; ctx.fillRect(pad, y, tableW, rowH);
  const t = sheet.totals, total = shared ? ['Total', ''].concat(sheet.people.map((p) => money(p.total)), [money(t.payment)])
    : borrower ? ['Total', '', money(t.payment)] : ['Total', '', money(t.payment), money(t.interest), money(t.principal), '', ''];
  let tx = pad; cols.forEach((k, j) => { cell(total[j], k, tx, y + rowH / 2, c.ink, 700, 17); tx += k[1]; });
  const bottom = y + rowH;
  ctx.strokeStyle = c.line; ctx.lineWidth = 1;
  for (let ry = top + headH; ry <= bottom; ry += rowH) { ctx.beginPath(); ctx.moveTo(pad, ry + 0.5); ctx.lineTo(pad + tableW, ry + 0.5); ctx.stroke(); }
  let gx = pad; for (let i = 0; i <= cols.length; i++) { ctx.beginPath(); ctx.moveTo(gx + 0.5, top); ctx.lineTo(gx + 0.5, bottom); ctx.stroke(); if (i < cols.length) gx += cols[i][1]; }
  ctx.strokeStyle = c.accent; ctx.lineWidth = 2; ctx.strokeRect(pad, top, tableW, bottom - top);
  text('Generated ' + fdue(todayISO()), pad, bottom + 28, c.muted, 400, 14, 'left');
  return canvas;
}
function fileFromCanvas(canvas, name) {
  const bin = atob(canvas.toDataURL('image/png').split(',')[1]);
  return new File([Uint8Array.from(bin, (ch) => ch.charCodeAt(0))], name, { type: 'image/png' });
}
/* Built before the tap on Share: iPhone only opens the share sheet straight from a tap. */
async function openCopy(sheet, mode) {
  try { await document.fonts?.ready; } catch {}
  const canvas = scheduleCanvas(sheet, mode), title = { borrower: 'Borrower copy', private: 'Private copy', shared: 'Shared copy' }[mode];
  const hint = { borrower: 'Month, due date and payment only. Safe to send to the borrower.', private: 'Includes interest, principal and balance. Keep this one for yourself.', shared: 'Shows what each person owes and pays every month, and how it was worked out.' }[mode];
  ui.copy = { file: fileFromCanvas(canvas, 'installment-' + stamp() + '.png') };
  openModal(title, '<div class="soa"><p class="help" style="margin:0 0 10px">' + hint + '</p><div class="img-preview"><img alt="' + title + ' payment schedule" src="' + canvas.toDataURL('image/png') + '"></div></div><div class="row-act soa-act"><button class="counter-btn" data-copyshare="1" type="button">Share</button>' + (isApple() ? '' : '<button class="btn2" data-copysave="1" type="button">Download</button>') + '</div>', 'wide', '#modal2');
}
/* returns after sharing, or after saving when sharing is not possible */
async function shareFile(file) {
  try {
    if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file] });
    else if (isApple()) toast('Touch and hold the picture, then choose Save to Photos');
    else { saveFile(file); toast('Sharing is not available here, so the file was downloaded'); }
  } catch (e) { if (e.name !== 'AbortError') toast('Could not share'); }
}

/* ---------- backup and import ---------- */
function summarize(d) {
  const items = d.months.reduce((n, m) => n + m.items.length, 0);
  return { cards: d.cards?.length || 1, months: d.months.length, people: allPeople(d).length, plans: (d.plans || []).length, items, owe: totals(d, curYM).owe };
}
function openBackup() {
  const a = summarize(S);
  openModal('Backup and import', '<div class="backup"><section><h3>Export backup</h3><p class="help">Saves everything in one file: ' + a.cards + (a.cards === 1 ? ' card, ' : ' cards, ') + a.months + ' months, ' + a.people + ' people and ' + a.plans + ' installment plans. Keep it somewhere safe.</p><button class="counter-btn" data-backup-export="1" type="button">Export backup</button></section>' +
    '<section><h3>Import backup</h3><p class="help">Choose a backup file made by this app. You will see what it contains before anything changes.</p><label class="btn2 file-btn">Choose backup file<input id="importFile" type="file" accept=".json,application/json"></label><div id="importInfo" aria-live="polite"></div></section></div>', 'wide backup-sheet');
}
async function exportBackup() {
  const file = new File([JSON.stringify(S, null, 2)], 'cc-tracker-backup-' + todayISO() + '.json', { type: 'application/json' });
  try {
    if (isApple() && navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file] });
    else { saveFile(file); toast('Backup saved to your downloads'); }
  } catch (e) { if (e.name !== 'AbortError') toast('Could not export the backup'); }
}
async function readImport(file) {
  const box = $('#importInfo'); if (!box || !file) return;
  let data; try { data = JSON.parse(await file.text()); } catch { ui.importData = null; box.innerHTML = '<p class="err">That file is not a backup from this app.</p>'; return; }
  const v = L.validateState(data);
  if (!v.ok) { ui.importData = null; box.innerHTML = '<p class="err">This file cannot be used: ' + esc(v.error) + '</p>'; return; }
  ui.importData = data;
  const a = summarize(S), b = summarize(data), row = (label, x, y, fmt) => '<tr><td>' + label + '</td><td class="r n">' + (fmt ? fmt(x) : x) + '</td><td class="r n"><b>' + (fmt ? fmt(y) : y) + '</b></td></tr>';
  box.innerHTML = '<div class="tw"><table class="cmp"><thead><tr><th></th><th class="r">Now</th><th class="r">This file</th></tr></thead><tbody>' + row('Cards', a.cards, b.cards) + row('Months', a.months, b.months) + row('People', a.people, b.people) + row('Installment plans', a.plans, b.plans) + row('Charges', a.items, b.items) + row('Outstanding', a.owe, b.owe, money) + '</tbody></table></div>' +
    '<p class="warn-note"><b>Importing replaces everything in the tracker with this file.</b> You can undo it right after.</p><div class="row-act"><button class="counter-btn danger-btn" data-backup-replace="1" type="button">Replace my data with this file</button><button class="btn2" data-closem="1" type="button">Cancel</button></div>';
}
/* Swaps all data for another copy and saves it like any other edit. Returns the data it replaced. */
function replaceAll(data) {
  const before = cloneState(S), next = cloneState(data);
  next.plans = next.plans || []; next.people = next.people || [];
  next.cards = next.cards?.length ? next.cards : [{ id: 'card-default', name: 'Primary card', bank: 'Existing card' }];
  [...next.months, ...next.plans].forEach((r) => { if (!r.cardId) r.cardId = 'card-default'; });
  if (!next.cards.some((c) => c.id === 'card-default') && [...next.months, ...next.plans].some((r) => r.cardId === 'card-default')) next.cards.unshift({ id: 'card-default', name: 'Primary card', bank: 'Existing card' });
  if (!next.cards.some((c) => !c.archived)) next.cards[0].archived = false;
  S = next; ui.storage = null; repairSelectedCard(); ui.ym = ui.pm = defaultYM(cardData(), curYM);
  save(); render();
  return before;
}
function openMonth(ym) {
  openModal('New month', '<form id="fmonth"><label class="f">Bill due date<input id="mdue" type="date" required value="' + (ym ? ym + '-01' : '') + '"><span class="help">The month is taken from this date.</span></label><div class="row-act"><button class="counter-btn" type="submit">Create month</button><button class="btn2" data-closem="1" type="button">Cancel</button></div></form>');
}
function openPerson() {
  const others = activePeople().filter((p) => !onCard(p.key) && !allPeople(cardData()).some((x) => x.key === p.key));
  openModal('Add person', '<form id="fperson"><div class="err" id="err" role="alert"></div><div class="two-f person-f"><label class="f">Name<input id="pname" autocomplete="off" placeholder="Example: Juan"></label><label class="f">ID<input id="pid" readonly tabindex="-1" value="#' + nextPersonId() + '" aria-label="ID (given automatically)"></label></div><span class="help">The ID is given automatically. To add someone from another card, type their exact name; they keep their own ID and their balances on other cards stay separate.</span>' + (others.length ? '<div class="help">On other cards: ' + others.map((p) => esc(p.name) + ' ' + esc(idTag(p.key))).join(', ') + '</div>' : '') + '<div class="row-act"><button class="counter-btn" type="submit">Add person</button><button class="btn2" data-closem="1" type="button">Cancel</button></div></form>');
}
function openCard() {
  openModal('Add Card', '<form id="fcard"><label class="f">Card name<input id="cname" required maxlength="60" autocomplete="off" placeholder="Example: Travel card"></label><label class="f" style="margin-top:12px">Bank or issuer<input id="cbank" required maxlength="60" autocomplete="off" placeholder="Example: BPI"></label><div class="help" style="margin:12px 0">New card starts empty. Your existing bills and payments stay on your current card.</div><div class="err" id="err" role="alert"></div><div class="row-act"><button class="counter-btn" type="submit">Add Card</button><button class="btn2" data-closem="1" type="button">Cancel</button></div></form>');
}

function openRenameCard(id) {
  const card = S.cards.find((c) => c.id === id); if (!card) return;
  openModal('Edit bank card', '<form id="frenamecard" data-card="' + esc(id) + '"><label class="f">Card name<input id="renameCardName" value="' + esc(card.name) + '" maxlength="60" required autocomplete="off"></label><label class="f">Bank or issuer<input id="renameCardBank" value="' + esc(card.bank || '') + '" maxlength="60" required autocomplete="off"></label><label class="f">Credit limit (₱)<input id="renameCardLimit" type="number" min="0" step="1" inputmode="decimal" value="' + (cardLimit(card) || '') + '"></label>' +
    '<fieldset class="swatches"><legend>Card color</legend>' + CARD_COLORS.map(([v, label]) => '<label class="sw" title="' + label + '"><input type="radio" name="cardColor" value="' + v + '"' + (colorKey(card.color) === v ? ' checked' : '') + '><span class="cc-' + v + '"></span><em>' + label + '</em></label>').join('') + '</fieldset>' +
    '<div class="cs-preview"><div class="cs-card cs-front ' + cardColor(card) + '" id="cardPreview">' + cardFace(card, cardLimit(card)) + '</div><span class="help">Preview</span></div><div class="err" id="err" role="alert"></div><div class="row-act"><button class="counter-btn" type="submit">Save changes</button><button class="btn2" data-closem="1" type="button">Cancel</button></div></form>');
}

function cardHasRecords(cardId) {
  return [...S.months, ...S.plans].some((record) => (record.cardId || 'card-default') === cardId);
}
function canDeleteCard(card) {
  return card && !cardHasRecords(card.id) && (card.archived || activeCards().length > 1);
}
function confirmPermanentCard(cardId) {
  const card = S.cards.find((c) => c.id === cardId); if (!card) return;
  if (!canDeleteCard(card)) { toast(cardHasRecords(cardId) ? 'This card has saved records. Use Hide card instead.' : 'At least one card must remain active'); return; }
  openModal('Delete ' + esc(card.name) + '?', '<p class="card-remove-copy">Permanently delete this empty bank card from the list? It has no saved months or installment plans.</p><div class="row-act card-remove-actions"><button class="counter-btn" data-confirm-delete-card="' + esc(cardId) + '" type="button">Delete card</button><button class="btn2" data-closem="1" type="button">Cancel</button></div>');
}
async function deleteEmptyCard(cardId, button) {
  if (button) button.disabled = true;
  try {
    for (let attempt = 0; saving && attempt < 20; attempt++) await new Promise((resolve) => setTimeout(resolve, 250));
    if (dirty && !saving && !conflict) await flush();
    if (dirty || saving || conflict) { toast('Wait for your changes to save before deleting a card.'); return; }
    const row = await readRemote(); if (row.data && row.version > version) acceptRemote(row);
    if (conflict || dirty) { toast('Review the latest changes before deleting this card.'); return; }
    const card = S.cards.find((c) => c.id === cardId);
    if (!card) { closeModal(); render(); return; }
    if (!canDeleteCard(card)) { closeModal(); render(); toast(cardHasRecords(cardId) ? 'This card has saved records. Use Hide card instead.' : 'At least one card must remain active'); return; }
    S.cards = S.cards.filter((c) => c.id !== cardId); repairSelectedCard();
    closeModal(); save(); render(); await flush();
    if (!dirty && !conflict) toast(S.cards.some((c) => c.id === cardId) ? 'Card kept because another device added records.' : 'Empty card deleted');
  } catch { toast('Cannot check the latest records. The card was not deleted.'); }
  finally { if (button) button.disabled = false; }
}

function confirmHideCard(cardId) {
  const card = S.cards.find((c) => c.id === cardId && !c.archived);
  if (!card) return;
  if (activeCards().length <= 1) { toast('At least one card must remain active'); return; }
  const monthCount = S.months.filter((m) => (m.cardId || 'card-default') === cardId).length;
  const planCount = S.plans.filter((p) => p.cardId === cardId).length;
  openModal('Hide ' + esc(card.name) + '?', '<p class="card-remove-copy">This hides the card from the selector. <b>No data will be deleted.</b> Its ' + monthCount + ' month record' + (monthCount === 1 ? '' : 's') + ' and ' + planCount + ' installment plan' + (planCount === 1 ? '' : 's') + ' will be preserved and the card can be restored in Settings.</p><div class="row-act card-remove-actions"><button class="counter-btn" data-confirm-hide-card="' + esc(cardId) + '" type="button">Hide card</button><button class="btn2" data-closem="1" type="button">Cancel</button></div>');
}

function hideCard(cardId) {
  if (activeCards().length <= 1) { closeModal(); toast('At least one card must remain active'); return; }
  const card = S.cards.find((c) => c.id === cardId && !c.archived);
  if (!card) { closeModal(); return; }
  card.archived = true;
  if (ui.cardId === cardId) {
    ui.cardId = activeCards()[0].id;
    localStorage.setItem('cc-card-' + location.host, ui.cardId);
    ui.ym = ui.pm = defaultYM(cardData(), curYM);
  }
  ui.storage = null; closeModal(); save(); render(); toast('Card hidden; all records were preserved');
}

/* statement of account for one person (the SOA button on a card) */
/* Receipt: one person's charges across every card, matched by their ID (read only) */
function cardDataFor(id) { return { ...S, months: S.months.filter((m) => (m.cardId || 'card-default') === id), plans: S.plans.filter((p) => (p.cardId || 'card-default') === id) }; }
function receiptStatement(key, f) {
  const ahead = /^n(\d+)$/.exec(f || ''), ym = ahead ? null : f || null, until = ahead ? addM(curYM, +ahead[1]) : null;
  let name = key, total = 0, paid = 0, owe = 0, count = 0; const groups = [], perCard = [];
  activeCards().forEach((c) => {
    const P = allPeople(cardDataFor(c.id)).find((x) => x.key === key); if (!P || !P.lines.length) return;
    name = P.name; let st = personStatement(S, P, ym);
    if (until) { const groups = st.groups.filter((g) => g.m.ym <= until), rows = groups.flatMap((g) => g.rows), t = rows.reduce((n, l) => n + l.s.a, 0), pd = rows.reduce((n, l) => n + Math.min(l.s.a, l.s.pd || 0), 0); st = { ...st, groups, count: rows.length, total: t, paid: pd, owe: t - pd }; }
    if (!st.count) return;
    st.groups.forEach((g) => groups.push({ ...g, label: c.name + (c.bank ? ' · ' + c.bank : '') + ' — ' + ymLabel(g.m.ym) + ' · due ' + fdue(g.m.due) }));
    perCard.push({ c, st }); total += st.total; paid += st.paid; owe += st.owe; count += st.count;
  });
  const P = allPeople(S).find((x) => x.key === key); if (P) name = P.name;
  return { name: name + (idTag(key) ? ' ' + idTag(key) : ''), ym: null, groups, perCard, total, paid, owe, count, title: 'Receipt · all cards', sub: (ym ? ymLabel(ym) + ' bills' : until ? 'Unpaid up to ' + ymLabel(until) : 'All months, unpaid') + ' · ' + perCard.length + ' card' + (perCard.length === 1 ? '' : 's') };
}
const SRCH_ICON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg>';
function simpleReceipt(st) {
  const rows = st.perCard.map((x) => ({ m: {}, it: { d: x.c.name + (x.c.bank ? ' · ' + x.c.bank : ''), shares: [1] }, s: { a: x.st.owe, pd: 0, n: x.st.count + ' item' + (x.st.count === 1 ? '' : 's') + ' unpaid' } }));
  return { ...st, groups: [{ m: { ym: '', due: '' }, label: 'Balance per card', rows }], count: rows.length };
}
function openReceipt() {
  const list = activePeople().slice().sort((a, b) => a.name.localeCompare(b.name));
  ui.rc = { key: null, ym: '', q: '', view: 'simple' };
  openModal('Receipt', '<div id="rcBody"></div>', 'wide'); renderReceipt();
}
function renderReceipt() {
  const body = $('#rcBody'); if (!body || !ui.rc) return;
  const list = activePeople().slice().sort((a, b) => a.name.localeCompare(b.name));
  if (!ui.rc.key) {
    const q = ui.rc.q.trim().toLowerCase(), hits = list.filter((p) => !q || p.name.toLowerCase().includes(q) || String(idOf(p.key) || '').includes(q.replace('#', '')));
    const rows = hits.map((p) => { const st = receiptStatement(p.key, null); return '<button type="button" class="rc-person" data-rc-pick="' + esc(p.key) + '"><span class="pc-name">' + esc(p.name) + ' <span class="pc-id">' + esc(idTag(p.key)) + '</span></span><span class="help">' + st.perCard.length + ' card' + (st.perCard.length === 1 ? '' : 's') + '</span><b class="n" style="color:' + (st.owe > 0.005 ? 'var(--bronze)' : 'var(--olive)') + '">' + money(st.owe) + '</b></button>'; }).join('');
    const had = document.activeElement?.id === 'rcQ';
    body.innerHTML = '<div class="pv"><div class="rc-search">' + SRCH_ICON + '<input id="rcQ" type="search" placeholder="Search name or ID" aria-label="Search people" value="' + esc(ui.rc.q) + '" autocomplete="off"></div><div class="rc-list">' + (rows || '<p class="help">No one matches.</p>') + '</div></div>';
    if (had) { const i = $('#rcQ'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }
    return;
  }
  const yms = [...new Set(S.months.map((m) => m.ym))].sort().reverse();
  const st = receiptStatement(ui.rc.key, ui.rc.ym);
  const opts = [['', 'All months'], ['n0', 'This month'], ['n3', '3 months ahead'], ['n5', '5 months ahead']].concat(yms.map((y) => [y, ymLabel(y)]));
  const shown = ui.rc.view === 'detailed' ? st : simpleReceipt(st); ui.rc.st = shown;
  body.innerHTML = '<div class="soa"><div class="rc-top"><button class="btn2 rc-back" data-rc-back type="button">‹ Back</button><select id="rcYm" class="rc-sel" aria-label="Which months">' + opts.map(([v, l]) => '<option value="' + v + '"' + (ui.rc.ym === v ? ' selected' : '') + '>' + esc(l) + '</option>').join('') + '</select><select id="rcView" class="rc-sel" aria-label="View"><option value="simple"' + (ui.rc.view !== 'detailed' ? ' selected' : '') + '>Simple view</option><option value="detailed"' + (ui.rc.view === 'detailed' ? ' selected' : '') + '>Detailed view</option></select></div>' +
    (st.perCard.length ? '<div class="rc-cards">' + st.perCard.map((x) => '<div class="rc-card"><i class="' + cardColor(x.c) + '"></i><span>' + esc(x.c.name) + '<small>' + esc(x.c.bank || '') + '</small></span><b class="n">' + money(x.st.owe) + '</b></div>').join('') + '</div>' : '') +
    receiptHTML(shown) + '</div><div class="row-act soa-act"><button class="counter-btn" data-rcshare="1" type="button">Share</button>' + (isApple() ? '' : '<button class="btn2" data-rcimage="1" type="button">Download</button>') + '<button class="btn2" data-closem="1" type="button">Close</button></div>';
}
/* which cards a person is on, with their balance on each (read only) */
function openPersonCards(key) {
  const P = allPeople(S).find((x) => x.key === key); if (!P) return;
  const rows = activeCards().map((c) => {
    const CP = allPeople(cardDataFor(c.id)).find((x) => x.key === key), listed = (S.cardPeople?.[c.id] || []).includes(key);
    if (!CP?.lines.length && !listed) return '';
    const st = CP ? personStatement(S, CP, null) : { owe: 0 }, total = CP ? CP.lines.reduce((n, l) => n + l.s.a, 0) : 0;
    return '<div class="rc-card"><i class="' + cardColor(c) + '"></i><span>' + esc(c.name) + '<small>' + esc(c.bank || 'Credit card') + ' · ' + (CP?.lines.length || 0) + ' item' + ((CP?.lines.length || 0) === 1 ? '' : 's') + ' · total ' + money(total) + '</small></span><b class="n" style="color:' + (st.owe > 0.005 ? 'var(--bronze)' : 'var(--olive)') + '">' + money(st.owe) + '</b></div>';
  }).filter(Boolean);
  openModal(P.name + ' ' + idTag(key), '<div class="pv"><p class="help">' + (rows.length ? 'On ' + rows.length + ' card' + (rows.length === 1 ? '' : 's') + '. The amount on the right is what is still unpaid on that card.' : 'Not on any card yet.') + '</p><div class="pc-cards">' + rows.join('') + '</div><div class="row-act"><button class="btn2" data-closem="1" type="button">Close</button></div></div>');
}
function openSOA(key) {
  const P = people().find((x) => x.key === key); if (!P) return;
  ui.soa = { key, ym: ui.pm !== 'all' && P.lines.some((l) => l.m.ym === ui.pm) ? ui.pm : null };
  openModal('Statement (SOA)', '<div id="soaBody"></div>', 'wide');
  renderSOA();
}
function soaStatement() {
  const P = people().find((x) => x.key === ui.soa.key); if (!P) return null;
  return { P, st: personStatement(S, P, ui.soa.ym) };
}
function renderSOA() {
  const body = $('#soaBody'); if (!body || !ui.soa) return;
  const x = soaStatement(); if (!x) { closeModal(); return; }
  const mons = [...new Set(x.P.lines.map((l) => l.m.ym))].sort().reverse();
  const sm = ui.soa.ym ? getM(cardData(), ui.soa.ym) : null;
  body.innerHTML = '<div class="soa"><div class="soa-top"><label class="f"><select id="soaym" aria-label="Which bill"><option value="">All unpaid charges</option>' + mons.map((m) => '<option value="' + m + '"' + (ui.soa.ym === m ? ' selected' : '') + '>' + esc(ymLabel(m)) + ' bill</option>').join('') + '</select></label>' +
    (sm ? '<button class="ct-edit soa-due-btn" data-soa-due type="button" title="Edit due date" aria-label="Edit due date of ' + esc(ymLabel(sm.ym)) + '">' + PENCIL + '</button>' : '') + '</div>' +
    (sm ? '<div id="soaDueBox" class="soa-due" hidden><label class="f">Due date for ' + esc(ymLabel(sm.ym)) + '<input id="soaDue" type="date" min="' + sm.ym + '-01" max="' + L.dueOn(sm.ym, 31) + '" value="' + sm.due + '"></label><span class="help">Changes the due date of this month\'s bill for everyone.</span></div>' : '<p class="help soa-hint">Pick one month above to edit its due date.</p>') + receiptHTML(x.st) + '</div>' +
    '<div class="row-act soa-act"><button class="counter-btn" data-soashare="1" type="button">Share</button>' + (isApple() ? '' : '<button class="btn2" data-soaimage="1" type="button">Download</button>') + (x.st.owe > 0.005 ? '<button class="plaque" data-soapaid="1" type="button">Mark all paid</button>' : '') + '<button class="btn2" data-closem="1" type="button">Close</button></div>';
}
function toast(t) { const d = document.createElement('div'); d.className = 'toast'; d.setAttribute('role', 'status'); d.textContent = t; document.body.appendChild(d); setTimeout(() => d.remove(), 1800); }
function confirmPayment(lines, paid, description) {
  const rows = (lines || []).filter((l) => l && l.s);
  if (!rows.length) return;
  const host = $('#personBody') ? '#modal2' : '#modal';
  ui.pendingPayment = { lines: rows, paid: !!paid, host, description: description || (rows.length === 1 ? 'this payment' : 'these payments') };
  const action = paid ? 'mark as paid' : 'undo the payment for';
  openModal(paid ? 'Confirm payment' : 'Undo payment?', '<div class="payment-confirm-copy"><p>Are you sure you want to ' + action + ' <b>' + esc(ui.pendingPayment.description) + '</b>?</p>' + (!paid ? '<p class="help">This will change it back to unpaid.</p>' : '') + '</div><div class="row-act payment-confirm-actions"><button class="counter-btn" data-confirm-payment="1" type="button">' + (paid ? 'Yes, mark as paid' : 'Yes, undo payment') + '</button><button class="btn2" data-closem="1" type="button">Cancel</button></div>', '', host);
}

function applyPayment(lines, paid) {
  const day = todayISO();
  lines.forEach((l) => { l.s.pd = paid ? l.s.a : 0; if (paid) l.s.pt = day; else delete l.s.pt; });
  const month = getM(cardData(), ui.ym);
  const touchedSelectedMonth = lines.some((l) => l.m && l.m.ym === ui.ym);
  const finishedMonth = touchedSelectedMonth && month && mtot(month).total > 0 && mtot(month).owe <= 0.005;
  const advanced = !!(paid && finishedMonth && (ui.page === 'month' || ui.page === 'statements'));
  if (advanced) ui.ym = addM(ui.ym, 1);
  save(); render();
  if (advanced) toast('Month paid in full. Showing ' + ymLabel(ui.ym));
  return advanced;
}

function wrapText(ctx, text, maxWidth) {
  const lines = []; let line = '';
  for (const word of String(text || '').split(/\s+/)) {
    const next = line ? line + ' ' + word : word;
    if (ctx.measureText(next).width > maxWidth && line) { lines.push(line); line = word; }
    else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

/* The shared picture is always light, so it stays readable wherever it is sent. */
function soaCanvas(st) {
  const single = !!st.ym, { c, family } = pictureStyle();
  const count = st.groups.reduce((n, g) => n + g.rows.length, 0);
  const cols = count <= 12 ? 1 : count <= 30 ? 2 : count <= 60 ? 3 : 4;
  const colW = 640, gap = 48, pad = 72, width = pad * 2 + cols * colW + (cols - 1) * gap;
  const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d');
  const font = (weight, size) => { ctx.font = weight + ' ' + size + 'px ' + family; };

  const rows = st.groups.flatMap((g) => g.rows.map((l) => {
    font(600, 23); const title = wrapText(ctx, l.it.d, colW - 170);
    let detail = l.it.shares.length > 1 ? 'Your share of the ' + money(l.it.a) + ' bill' : '';
    if (l.s.n) detail += (detail ? ' · ' : '') + l.s.n;
    if (sPaid(l.s)) detail += (detail ? ' · ' : '') + 'Paid';
    font(400, 18); const notes = detail ? wrapText(ctx, detail, colW) : [];
    return { g, l, title, notes, h: title.length * 29 + notes.length * 23 + 24 };
  }));
  const col = L.columnize(rows.map((r) => r.h), cols);
  const tops = Array(cols).fill(0), shown = Array(cols).fill(null);
  rows.forEach((r, i) => {
    const x = col[i];
    r.head = !single && shown[x] !== r.g; shown[x] = r.g;
    r.x = pad + x * (colW + gap); r.y = tops[x]; tops[x] += r.h + (r.head ? 38 : 0);
  });
  const listTop = 270, listH = Math.max(40, ...tops), height = listTop + listH + 220;

  // ponytail: scaled down past ~16M pixels, the iPhone canvas limit; split into pages if statements ever get that long.
  const scale = Math.min(1, Math.sqrt(16e6 / (width * height)));
  canvas.width = Math.round(width * scale); canvas.height = Math.round(height * scale); ctx.scale(scale, scale);
  const text = (t, x, y, color, weight, size, align) => { font(weight, size); ctx.fillStyle = color; ctx.textAlign = align || 'left'; ctx.fillText(t, x, y); };
  const rule = (x, y, w, color, thick) => { ctx.fillStyle = color; ctx.fillRect(x, y, w, thick); };
  const inner = width - pad * 2;
  ctx.fillStyle = c.bg; ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = c.card; ctx.fillRect(32, 32, width - 64, height - 64);

  text(st.title ? st.title.toUpperCase() : single ? 'MONTHLY STATEMENT' : 'STATEMENT OF ACCOUNT', pad, 100, c.label, 700, 22);
  text(st.name, pad, 158, c.ink, 700, 42);
  text(st.sub || (single ? ymLabel(st.ym) + ' bill · due ' + fdue(getM(cardData(), st.ym).due) : 'All unpaid charges'), pad, 198, c.muted, 400, 22);
  rule(pad, 226, inner, c.accent, 4);
  if (!rows.length) text('Nothing unpaid', pad, listTop + 10, c.muted, 400, 23);
  rows.forEach((r) => {
    let y = listTop + r.y;
    if (r.head) { text(r.g.label || ymLabel(r.g.m.ym) + ' · due ' + fdue(r.g.m.due), r.x, y, c.label, 700, 19); y += 38; }
    text(money(r.l.s.a), r.x + colW, y, c.ink, 600, 22, 'right');
    r.title.forEach((t) => { text(t, r.x, y, c.ink, 600, 23); y += 29; });
    r.notes.forEach((t) => { text(t, r.x, y - 4, c.muted, 400, 18); y += 23; });
    rule(r.x, y - 10, colW, c.line, 1);
  });

  let y = listTop + listH + 10;
  rule(pad, y, inner, c.accent, 3); y += 44;
  [['Total charges', st.total], ['Paid so far', st.paid], ['Balance due', st.owe]].forEach(([label, value], i) => {
    const big = i === 2;
    text(label, pad, y, big ? c.accent : c.ink, big ? 700 : 400, big ? 30 : 22);
    text(money(value), width - pad, y, big ? c.accent : c.ink, big ? 700 : 400, big ? 30 : 22, 'right');
    y += big ? 52 : 38;
  });
  return canvas;
}

/* Built synchronously: iPhone only opens the share sheet straight from the tap. */
function soaFile(st) {
  const bin = atob(soaCanvas(st).toDataURL('image/png').split(',')[1]);
  const name = 'soa-' + stamp() + '.png';
  return new File([Uint8Array.from(bin, (ch) => ch.charCodeAt(0))], name, { type: 'image/png' });
}
function saveFile(file) {
  const link = document.createElement('a'); link.download = file.name; link.href = URL.createObjectURL(file);
  document.body.appendChild(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
/* iPhone and iPad often ignore downloads, so they get the share sheet (which has Save Image) instead. */
const isApple = () => /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
function downloadSOAImage() {
  const x = soaStatement(); if (!x) return;
  try { saveFile(soaFile(x.st)); } catch { toast('Image could not be downloaded'); }
}
async function shareSOA(st) {
  if (!st) return;
  try {
    const file = soaFile(st);
    if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file] });
    else if (isApple()) openModal('Save statement', '<div class="soa"><p class="help">Touch and hold the picture, then choose Save to Photos or Share.</p><img alt="Statement" style="width:100%" src="' + soaCanvas(st).toDataURL('image/png') + '"></div>', 'wide');
    else { saveFile(file); toast('Sharing is not available here, so the image was downloaded'); }
  } catch (e) { if (e.name !== 'AbortError') toast('Could not share the statement'); }
}

/* blurred page + skeleton while the hard refresh runs */
function showRefreshVeil() {
  if ($('#refreshVeil')) return;
  const v = document.createElement('div'); v.id = 'refreshVeil'; v.setAttribute('role', 'status'); v.setAttribute('aria-live', 'polite');
  v.innerHTML = '<div class="rv-box"><div class="rv-head"><i class="sk sk-title"></i><i class="sk sk-pill"></i></div><div class="rv-grid"><i class="sk sk-tile"></i><i class="sk sk-tile"></i><i class="sk sk-tile"></i><i class="sk sk-wide"></i><i class="sk sk-tile"></i><i class="sk sk-tile"></i></div><p class="rv-msg"><span class="rv-spin" aria-hidden="true"></span>Updating to the latest version…</p></div>';
  document.body.appendChild(v); document.body.classList.add('refreshing');
}
function hideRefreshVeil() { $('#refreshVeil')?.remove(); document.body.classList.remove('refreshing'); }
let refreshingSite = false;
async function refreshSite(button) {
  if (refreshingSite) return;
  refreshingSite = true; button.disabled = true; const icon = button.classList.contains('icon-btn'); if (icon) button.classList.add('spin'); else button.textContent = 'Refreshing…';
  showRefreshVeil(); const started = Date.now();
  try {
    clearTimeout(timer);
    for (let attempt = 0; saving && attempt < 20; attempt++) await new Promise((resolve) => setTimeout(resolve, 250));
    if (dirty && !saving && !conflict) await flush();
    if (dirty || saving || conflict) { toast('Please save your changes or resolve the save error before refreshing.'); return; }
    try { if (window.caches) for (const k of await caches.keys()) await caches.delete(k); const regs = await navigator.serviceWorker?.getRegistrations?.(); (regs || []).forEach((r) => r.update()); } catch {}
    const results = await Promise.all(['/', '/index.html', '/theme.js', '/dropdown.js', '/app.js', '/logic.js', '/sync.js', '/styles.css'].map((url) => fetch(url, { cache: 'reload', credentials: 'same-origin' })));
    if (results.some((response) => !response.ok)) throw new Error('Could not refresh files');
    if (!icon) try { sessionStorage.setItem('cc-refresh-settings', '1'); } catch {}
    await new Promise((r) => setTimeout(r, Math.max(0, 700 - (Date.now() - started)))); // let the loading screen show
    document.documentElement.classList.add('reloading');
    const url = new URL(location.href); url.searchParams.set('refresh', String(Date.now())); location.replace(url.href); return;
  } catch { hideRefreshVeil(); toast('Refresh failed. Check your internet and try again.'); }
  finally {
    if (!document.documentElement.classList.contains('reloading')) hideRefreshVeil();
    refreshingSite = false;
    document.querySelectorAll('[data-refresh-site]').forEach((b) => { b.disabled = false; b.classList.remove('spin'); if (!b.classList.contains('icon-btn')) b.textContent = 'Refresh'; });
  }
}

/* ---------- events ---------- */
document.addEventListener('click', (e) => {
  if (e.target.classList && e.target.classList.contains('scrim')) { requestClose(e.target.parentElement?.id === 'modal2' ? '#modal2' : '#modal'); return; }
  if (e.target.closest?.('#menuBtn')) { ui.menu = !ui.menu; render(); return; }
  const t = e.target.closest('[data-review-sync],[data-resolve-sync],[data-refresh-site],[data-show-password],[data-rename-person],[data-confirm-person-delete],[data-menu-close],[data-go],[data-back],[data-month],[data-person],[data-act],[data-statements],[data-newym],[data-allpaid],[data-del],[data-split],[data-charge-for],[data-closem],[data-addrow],[data-rmrow],[data-equal],[data-share],[data-confirm-logout],[data-month-step],[data-discard],[data-set],[data-plancopy],[data-plansheet],[data-editplan],[data-copyshare],[data-copysave],[data-backup-export],[data-backup-replace],[data-backup-undo],[data-setting],[data-allperson],[data-delplan],[data-soa],[data-soashare],[data-soaimage],[data-soapaid],[data-reload],[data-toggle-person],[data-toggle-plan],[data-storage-refresh],[data-delete-month],[data-confirm-month],[data-delete-person],[data-hide-card],[data-confirm-hide-card],[data-delete-card],[data-confirm-delete-card],[data-restore-card],[data-rename-card],[data-edit-card],[data-pick-card],[data-rc-pick],[data-rc-back],[data-view-person],[data-rcshare],[data-rcimage],[data-month-filter],[data-this-month],[data-card-view],[data-next-card],[data-open-month],[data-open-person],[data-soa-due],[data-tog],[data-plantog],[data-confirm-payment]');
  if (!t) return; const d = t.dataset;
  if (d.reviewSync) { reviewSyncConflict(); return; }
  if (d.resolveSync) { resolveSyncConflict(d.resolveSync); return; }
  if (d.refreshSite) { refreshSite(t); return; }
  if (d.showPassword) {
    const input = $('#' + d.showPassword); if (!input) return;
    const show = input.type === 'password'; input.type = show ? 'text' : 'password';
    t.textContent = show ? 'Hide' : 'Show'; t.setAttribute('aria-pressed', String(show));
    t.setAttribute('aria-label', (show ? 'Hide ' : 'Show ') + (d.showPassword === 'currentPassword' ? 'current password' : d.showPassword === 'newPassword' ? 'new password' : 'confirm new password')); return;
  }
  if (d.menuClose !== undefined) { ui.menu = false; render(); return; }
  if (d.reload) { location.reload(); return; }
  if (d.togglePerson) { ui.openPeople.has(d.togglePerson) ? ui.openPeople.delete(d.togglePerson) : ui.openPeople.add(d.togglePerson); render(); return; }
  if (d.togglePlan) { ui.openPlans.has(d.togglePlan) ? ui.openPlans.delete(d.togglePlan) : ui.openPlans.add(d.togglePlan); render(); return; }
  if (d.storageRefresh !== undefined) { ui.storage = null; refreshStorage(); return; }
  if (d.deleteMonth) { confirmDeleteMonth(d.deleteMonth); return; }
  if (d.confirmMonth) { deleteMonth(d.confirmMonth, t); return; }
  if (d.hideCard) { confirmHideCard(d.hideCard); return; }
  if (d.deleteCard) { confirmPermanentCard(d.deleteCard); return; }
  if (d.confirmDeleteCard) { deleteEmptyCard(d.confirmDeleteCard, t); return; }
  if (d.confirmHideCard) { hideCard(d.confirmHideCard); return; }
  if (d.renameCard) { openRenameCard(d.renameCard); return; }
  if (d.editCard) { openRenameCard(d.editCard); return; }
  if (d.monthFilter !== undefined) { openMonthFilter(); return; }
  if (d.thisMonth !== undefined) { ui.ym = curYM; closeModal(); render(); return; }
  if (d.cardView) { try { localStorage.setItem('cc-cardview', d.cardView); } catch {} render(); return; }
  if (d.pickCard && t.closest('.cs-wrap') && d.pickCard !== ui.cardId && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    // FLIP: remember where every card is, switch, then glide each card from its old spot to its new one
    const before = {}; document.querySelectorAll('.cs-wrap [data-cid]').forEach((el) => { before[el.dataset.cid] = el.getBoundingClientRect(); });
    const oldFront = ui.cardId; ui.noCardAnim = true; pickCard(d.pickCard);
    document.querySelectorAll('.cs-wrap [data-cid]').forEach((el) => {
      const o = before[el.dataset.cid], n = el.getBoundingClientRect();
      if (!o) { el.animate([{ opacity: 0, transform: 'translateY(-12px)' }, { opacity: 1, transform: 'none' }], { duration: 420, easing: 'ease-out' }); return; }
      const dx = o.left - n.left, dy = o.top - n.top, sx = o.width / n.width, sy = o.height / n.height, from = 'translate(' + dx + 'px,' + dy + 'px) scale(' + sx + ',' + sy + ')';
      if (el.dataset.cid === oldFront) // old front: drop down, then slip behind the stack
        el.animate([{ transform: from, zIndex: 6 }, { transform: 'translate(' + dx + 'px,' + (dy + 34) + 'px) scale(' + sx * 0.96 + ',' + sy * 0.96 + ') rotate(-2deg)', zIndex: 6, offset: 0.4 }, { transform: 'translate(0,-14px) scale(.96,.96)', zIndex: 0, offset: 0.75 }, { transform: 'none', zIndex: 0 }], { duration: 650, easing: 'cubic-bezier(.4,0,.2,1)' });
      else if (el.classList.contains('cs-front')) // new front: lift and come forward
        el.animate([{ transform: from, zIndex: 3 }, { transform: 'translate(' + dx * 0.4 + 'px,' + (dy * 0.4 - 10) + 'px) scale(1.02)', zIndex: 7, offset: 0.45 }, { transform: 'none', zIndex: 7 }], { duration: 650, easing: 'cubic-bezier(.4,0,.2,1)' });
      else el.animate([{ transform: from }, { transform: 'none' }], { duration: 500, easing: 'cubic-bezier(.4,0,.2,1)' });
    });
    return;
  }
  if (d.pickCard) { pickCard(d.pickCard); return; }
  if (d.nextCard !== undefined) { const list = activeCards(), i = list.findIndex((c) => c.id === ui.cardId); pickCard(list[(i + 1) % list.length].id); return; }
  if (d.openMonth) {
    const ym = d.openMonth, block = t.closest('.mblock'), body = block?.querySelector('.mb-body');
    if (ui.openMonths.has(ym)) {
      ui.openMonths.delete(ym);
      if (body && !matchMedia('(prefers-reduced-motion: reduce)').matches) { block.classList.add('closing'); body.style.height = body.offsetHeight + 'px'; requestAnimationFrame(() => { body.style.height = '0px'; }); setTimeout(render, 260); return; }
    } else { ui.openMonths.add(ym); ui.monthAnim = ym; }
    render(); return;
  }
  if (d.openPerson) { if (e.target.closest('details.more')) return; openPersonItems(d.openPerson); return; }
  if (d.soaDue !== undefined) { const box = $('#soaDueBox'); if (box) { box.hidden = !box.hidden; if (!box.hidden) $('#soaDue')?.focus(); } return; }
  if (d.restoreCard) { const card = S.cards.find((c) => c.id === d.restoreCard && c.archived); if (card) { card.archived = false; save(); render(); toast('Card restored'); } return; }
  if (d.tog) {
    e.preventDefault(); const q = d.tog.split('|'), f = findItem(S, q[0]), share = f && f.it.shares[+q[1]];
    if (f && share) confirmPayment([{ s: share, m: f.m }], !sPaid(share), f.it.d);
    return;
  }
  if (d.plantog) {
    e.preventDefault(); const f = findItem(S, d.plantog); if (!f) return;
    const paid = !f.it.shares.every(sPaid);
    confirmPayment(f.it.shares.map((s) => ({ s, m: f.m })), paid, f.it.d);
    return;
  }
  if (d.confirmPayment !== undefined) { const pending = ui.pendingPayment; if (!pending) { closeModal(t.closest('#modal2') ? '#modal2' : '#modal'); return; } closeModal(pending.host); ui.pendingPayment = null; const advanced = applyPayment(pending.lines, pending.paid); if (!advanced) toast(pending.paid ? 'Payment marked as paid' : 'Payment changed to unpaid'); return; }
  if (d.discard) { closeModal('#modal2'); closeModal(); return; }
  if (d.closem) { requestClose(t.closest('#modal2') ? '#modal2' : '#modal'); return; }
  if (d.go) { go(d.go); return; }
  if (d.setting === 'backup') { openBackup(); return; }
  if (d.setting) { ui.setting = d.setting; render(); window.scrollTo(0, 0); return; }
  if (d.back !== undefined && ui.page === 'settings' && ui.setting) { ui.setting = null; render(); window.scrollTo(0, 0); return; }
  if (d.back !== undefined) { go(ui.previous === ui.page ? 'dashboard' : ui.previous); return; }
  if (d.renamePerson) { openRenamePerson(d.renamePerson); return; }
  if (d.deletePerson) {
    const p = activePeople().find((p) => p.key === d.deletePerson); if (!p) return;
    openModal('Delete ' + esc(p.name) + '?', '<div class="payment-confirm-copy"><p>Remove this person from People and payer choices? Their existing bills and payment history stay saved.</p></div><div class="row-act payment-confirm-actions"><button class="counter-btn" data-confirm-person-delete="' + esc(p.key) + '" type="button">Delete person</button><button class="btn2" data-closem="1" type="button">Cancel</button></div>'); return;
  }
  if (d.confirmPersonDelete) {
    S.inactivePeople = [...new Set([...(S.inactivePeople || []), d.confirmPersonDelete])];
    ui.openPeople.delete(d.confirmPersonDelete); closeModal(); save(); render(); toast('Person removed'); return;
  }
  if (d.month) { ui.ym = d.month; go('month'); return; }
  if (d.person) { e.preventDefault(); ui.q = d.person; ui.pm = 'all'; go('people'); return; }
  if (d.statements) { go('statements'); return; }
  if (d.newym) { openMonth(d.newym); return; }
  if (d.act === 'charge') { openCharge(); return; }
  if (d.act === 'plan') { openPlan(); return; }
  if (d.viewPerson) { t.closest('details')?.removeAttribute('open'); openPersonCards(d.viewPerson); return; }
  if (d.act === 'newmonth') { openMonth(); return; }
  if (d.act === 'receipt') { ui.menu = false; render(); openReceipt(); return; }
  if (d.rcPick) { ui.rc.key = d.rcPick; ui.rc.ym = ''; renderReceipt(); return; }
  if (d.rcBack !== undefined) { ui.rc.key = null; renderReceipt(); return; }
  if (d.rcshare) { shareSOA(ui.rc?.st); return; }
  if (d.rcimage) { try { saveFile(soaFile(ui.rc.st)); } catch { toast('Image could not be downloaded'); } return; }
  if (d.act === 'person') { openPerson(); return; }
  if (d.act === 'addcard') { openCard(); return; }
  if (d.act === 'logout') { openModal('Log out?', '<div class="payment-confirm-copy"><p>Are you sure you want to log out?</p></div><div class="row-act payment-confirm-actions"><button class="counter-btn danger-btn" data-confirm-logout="1" type="button">Log out</button><button class="btn2" data-closem="1" type="button">Cancel</button></div>'); return; }
  if (d.confirmLogout) { closeModal(); fetch('/api/logout', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' }).finally(() => { S = null; showLogin(); }); return; }
  if (d.act === 'export') { openBackup(); return; }
  if (false) { const b = new Blob([JSON.stringify(S, null, 2)], { type: 'application/json' }), a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = 'cc-tracker-backup-' + now.toISOString().slice(0, 10) + '.json'; document.body.appendChild(a); a.click(); a.remove(); return; }
  if (d.chargeFor) { openCharge(null, d.chargeFor); return; }
  if (d.split) { openCharge(d.split); return; }
  if (d.soa) { openSOA(d.soa); return; }
  if (d.monthStep) {
    const el = $('#pstart'); if (!el || !el.value) return;
    const base = el.dataset.base || el.value, steps = (+el.dataset.steps || 0) + +d.monthStep;
    el.dataset.base = base; el.dataset.steps = steps; el.value = L.addMonthsISO(base, steps);
    delete $('#pday')?.dataset.touched; ui.formDirty = true; syncPlanForm(); updatePlanPrev(); return;
  }
  if (d.set) {
    ui.formDirty = true; const [id, v] = d.set.split('='), el = $('#' + id); if (el) { el.value = id === 'pfee' && el.value === v ? '' : v; if (id === 'pstart') delete $('#pday')?.dataset.touched; syncPlanForm(); updatePlanPrev(); } return; }
  if (d.plancopy) { const r = readPlanForm(); if (r.error) { $('#err').textContent = r.error; return; } openCopy(scheduleSheet(r.plan, false), d.plancopy); return; }
  if (d.plansheet) { const [id, mode] = d.plansheet.split('|'), p = S.plans.find((x) => x.id === id); if (p) openCopy(scheduleSheet(p, true), mode); return; }
  if (d.editplan) { openEditPlan(d.editplan); return; }
  if (d.copyshare) { if (ui.copy) shareFile(ui.copy.file); return; }
  if (d.copysave) { if (ui.copy) { saveFile(ui.copy.file); toast('Image saved to your downloads'); } return; }
  if (d.backupExport) { exportBackup(); return; }
  if (d.backupReplace) {
    if (!ui.importData) return;
    if (conflict || saving) { toast('Wait for the current save to finish, or resolve the conflict first'); return; }
    ui.undo = replaceAll(ui.importData); ui.importData = null;
    openModal('Backup imported', '<div class="payment-confirm-copy"><p>Your data now matches the file. It is saving to the server now.</p><p class="help">Not what you expected? Undo puts back exactly what was here before.</p></div><div class="row-act payment-confirm-actions"><button class="btn2" data-backup-undo="1" type="button">Undo import</button><button class="counter-btn" data-closem="1" type="button">Done</button></div>'); return;
  }
  if (d.backupUndo) { if (ui.undo) { replaceAll(ui.undo); ui.undo = null; closeModal(); toast('Import undone'); } return; }
  if (d.soashare) { shareSOA(soaStatement()?.st); return; }
  if (d.soaimage) { downloadSOAImage(); return; }
  if (d.soapaid) { const x = soaStatement(); if (x) confirmPayment(x.st.groups.flatMap((g) => g.rows.map((l) => ({ s: l.s, m: l.m }))), true, 'all listed charges'); return; }
  if (d.allperson) {
    const P = people().find((x) => x.key === d.allperson); if (!P) return;
    const lines = personLines(P).filter((l) => !sPaid(l.s)), owe = lines.reduce((n, l) => n + l.s.a - paidOf(l.s), 0);
    confirmPayment(lines.map((l) => ({ s: l.s, m: l.m })), true, lines.length + (lines.length === 1 ? ' charge' : ' charges') + ' for ' + P.name + ' (' + money(r2(owe)) + ', ' + (ui.pm === 'all' ? 'all months including upcoming' : ymLabel(ui.pm)) + ')'); return;
  }
  if (d.allpaid) { const a = d.allpaid.split('|'), m = getM(S, a[0], ui.cardId); if (!m) return; const lines = []; m.items.forEach((it) => it.shares.forEach((s) => { if (s.p.trim().toLowerCase() === a[1]) lines.push({ s, m }); })); confirmPayment(lines, true, 'all ' + a[1] + ' charges for ' + ymLabel(a[0])); return; }
  if (d.del) { const p = d.del.split('|'); if (ui.sure === d.del) { const f = findItem(S, p[0]); f.it.shares.splice(+p[1], 1); if (!f.it.shares.length) f.m.items.splice(f.j, 1); else f.it.a = sumShares(f.it); ui.sure = null; save(); } else ui.sure = d.del; render(); return; }
  if (d.delplan) {
    if (ui.sure === 'plan:' + d.delplan) { const id = d.delplan; S.plans = S.plans.filter((x) => x.id !== id); S.months.forEach((m) => { m.items = m.items.flatMap((it) => { if (!it.plan || it.plan.id !== id) return [it]; if (iPaid(it) < it.a - 0.005) return []; const historical = { ...it }; delete historical.plan; return [historical]; }); }); ui.sure = null; save(); } else ui.sure = 'plan:' + d.delplan;
    render(); return;
  }
  if (d.addrow || d.rmrow || d.equal) ui.formDirty = true;
  if (d.addrow) { const rows = readRows(); rows.push({ p: '', a: '' }); writeRows(rows); return; }
  if (d.rmrow) { const row = t.closest('.prow'), all = readRows(), idx = [...document.querySelectorAll('#modal .prow')].indexOf(row); all.splice(idx, 1); writeRows(all); return; }
  if (d.equal) {
    const rs = readRows().filter((r) => r.p), tot = parseFloat($('#mt2').value);
    if (!rs.length || !(tot > 0)) { $('#err').textContent = 'Enter the total bill and choose at least one person first.'; return; }
    $('#err').textContent = ''; writeRows(equalSplit(tot, rs.map((r) => r.p)).map((s) => ({ p: s.p, a: s.a }))); return;
  }
  if (d.share) { shareSOA(monthStatements(cardData(), ui.ym).find((x) => x.key === d.share)); return; }
});
// close a card's ⋮ menu after choosing something or tapping elsewhere
document.addEventListener('click', (e) => {
  if (!e.target.isConnected) return; // the page was redrawn by the tap itself: it was inside the menu
  document.querySelectorAll('details.more[open]').forEach((m) => {
    const outside = !m.contains(e.target);
    if (outside || e.target.closest('button')) m.open = false;
    // leaving the menu cancels a half-done "tap again to delete"
    if (outside && m.dataset.plan && ui.sure === 'plan:' + m.dataset.plan) { ui.sure = null; const label = m.querySelector('[data-delplan] span'); if (label) label.textContent = 'Delete plan'; }
  });
});
document.addEventListener('toggle', (e) => {
  const m = e.target; if (!m.matches?.('details.more') || !m.open) return;
  const menu = m.querySelector('.menu'); menu.classList.remove('up');
  const r = menu.getBoundingClientRect(), free = window.innerHeight - (window.innerWidth <= 800 ? 96 : 12);
  if (r.bottom > free && m.getBoundingClientRect().top - r.height > 60) menu.classList.add('up');
}, true);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && $('#modal2')?.firstChild) { closeModal('#modal2'); return; }
  if (e.key === 'Escape' && $('#modal').firstChild) { requestClose(); return; }
  if (e.key === 'Escape' && ui.menu) { ui.menu = false; render(); return; }
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('tr.click, .ov-row, .pc[data-open-person]')) { e.preventDefault(); e.target.click(); }
});
document.addEventListener('change', (e) => {
  const t = e.target;
  if (t.closest?.('#modal form')) ui.formDirty = true;
  if (t.classList.contains('pn')) { const nw = t.closest('.prow').querySelector('.pnew'); nw.hidden = t.value !== '__new'; if (!nw.hidden) nw.focus(); updateAssigned(); return; }
  if (t.id === 'rcYm') { ui.rc.ym = t.value; renderReceipt(); return; }
  if (t.id === 'rcView') { ui.rc.view = t.value; renderReceipt(); return; }
  if (t.id === 'soaym') { ui.soa.ym = t.value || null; renderSOA(); return; }
  if (t.id === 'soaDue') {
    const m = ui.soa?.ym && getM(S, ui.soa.ym, ui.cardId), v = t.value;
    if (!m || !/^\d{4}-\d{2}-\d{2}$/.test(v) || v.slice(0, 7) !== m.ym) { toast('Pick a date inside ' + (m ? ymLabel(m.ym) : 'that month')); return; }
    m.due = v; save(); render(); toast('Due date updated'); return;
  }
  if (t.dataset.tog) { const p = t.dataset.tog.split('|'), f = findItem(S, p[0]), s = f && f.it.shares[+p[1]]; if (s) { t.checked = sPaid(s); confirmPayment([{ s, m: f.m }], !sPaid(s), f.it.d); } return; }
  if (t.dataset.plantog) { const f = findItem(S, t.dataset.plantog); if (f) { const paid = f.it.shares.every(sPaid); t.checked = paid; confirmPayment(f.it.shares.map((s) => ({ s, m: f.m })), !paid, f.it.d); } return; }
  if (t.dataset.f) {
    const q = t.dataset.f.split('|'), g = findItem(S, q[1]), sh = g.it.shares[+q[2]];
    if (q[0] === 'a') { const v = r2(parseFloat(t.value)); if (!(v > 0)) { render(); return; } sh.a = v; if (sh.pd > v) sh.pd = v; g.it.a = sumShares(g.it); }
    else if (q[0] === 'd') { if (!t.value.trim()) { render(); return; } g.it.d = t.value.trim(); }
    else sh.n = t.value.trim();
    save(); render(); return;
  }
  if (t.id === 'cardSelect') { ui.cardId = t.value; localStorage.setItem('cc-card-' + location.host, ui.cardId); ui.ym = ui.pm = defaultYM(cardData(), curYM); ui.settingsYear = null; ui.storage = null; render(); return; }
  if (t.id === 'importFile') { readImport(t.files?.[0]); return; }
  const linked = { pnsel: 'pn', pratesel: 'prate', pfeesel: 'pfee' };
  if (linked[t.id]) {
    const field = $('#' + linked[t.id]);
    if (t.value === 'custom') { field.hidden = false; field.focus(); } else { field.value = t.value === 'none' ? '' : t.value; field.hidden = true; }
    syncPlanForm(); updatePlanPrev(); return;
  }
  if (t.id === 'pmethod') { updatePlanPrev(); return; }
  if (t.id === 'pstartsel') {
    const field = $('#pstart');
    if (t.value === 'custom') { field.focus(); return; }
    field.value = addDaysISO(todayISO(), { today: 0, yesterday: -1, tomorrow: 1 }[t.value]);
    delete field.dataset.base; delete field.dataset.steps; delete $('#pday')?.dataset.touched;
    syncPlanForm(); updatePlanPrev(); return;
  }
  if (t.id === 'poffset' || t.id === 'pstart') { if (t.id === 'pstart') delete $('#pday')?.dataset.touched; syncPlanForm(); updatePlanPrev(); return; }
  if (t.id === 'uiStyle') { window.theme.set('style', t.value); return; }
  if (t.id === 'uiMode') { window.theme.set('mode', t.value); return; }
  if (t.id === 'uiColor') { window.theme.set('color', t.value); return; }
  if (t.id === 'planOrder') { ui.planOrder = t.value; render(); return; }
  if (t.id === 'settingsYear') { ui.settingsYear = t.value; render(); return; }
  if (t.id === 'yy' || t.id === 'mm') { ui.ym = $('#yy').value + '-' + $('#mm').value; render(); return; }
  if (t.id === 'pm') { ui.pm = t.value; render(); return; }
  if (t.id === 'onlyowing') { ui.onlyOwing = t.checked; render(); return; }
});
document.addEventListener('input', (e) => {
  const t = e.target;
  if (t.id === 'rcQ') { ui.rc.q = t.value; renderReceipt(); return; }
  if (t.closest?.('#modal form')) ui.formDirty = true;
  if (t.id === 'pstart') { delete t.dataset.base; delete t.dataset.steps; }
  if (t.id === 'statementDay') {
    const day = Number(t.value), valid = t.value !== '' && Number.isInteger(day) && day >= 1 && day <= 31;
    t.setAttribute('aria-invalid', String(!valid));
    const help = $('#statementDayHelp'); if (help) help.textContent = valid ? 'Saves automatically.' : 'Enter a whole number from 1 to 31.';
    const nextStatement = $('#nextStatement'); if (nextStatement) nextStatement.innerHTML = valid ? statementNote(day) : '';
    const pp = $('#predictedPay'); if (pp) pp.innerHTML = payNote(valid ? predictedPayment(day, payDaysOf(activeCard())) : null);
    if (valid && activeCard().statementDay !== day) { activeCard().statementDay = day; delete activeCard().statementDate; save(); }
    return;
  }
  if (t.closest?.('#frenamecard') && $('#cardPreview')) {
    const lim = Number($('#renameCardLimit').value) || 0, pv = $('#cardPreview');
    pv.className = 'cs-card cs-front cc-' + colorKey($('#frenamecard input[name=cardColor]:checked')?.value); pv.innerHTML = cardFace({ name: $('#renameCardName').value || 'Card name', bank: $('#renameCardBank').value }, lim);
  }
  if (t.id === 'payDays') {
    const n = Number(t.value), valid = Number.isInteger(n) && n >= 1 && n <= 60, card = activeCard();
    t.setAttribute('aria-invalid', String(!valid)); if (!valid) return;
    const day = card.statementDay || (card.statementDate ? Number(card.statementDate.slice(-2)) : 0);
    const pp = $('#predictedPay'); if (pp) pp.innerHTML = payNote(predictedPayment(day, n));
    if (card.payDays !== n) { card.payDays = n; save(); }
    return;
  }
  if (t.id === 'q') { ui.q = t.value; const pos = t.selectionStart; render(); const q = $('#q'); q.focus(); try { q.setSelectionRange(pos, pos); } catch (x) { /* ignore */ } return; }
  if (t.id === 'mt2' || t.classList.contains('pa') || t.classList.contains('pnew')) updateAssigned();
  if (t.id === 'pday') { t.dataset.touched = '1'; syncPlanForm(); updatePlanPrev(); return; }
  if (['mt2', 'pn', 'prate', 'pfee', 'pstart'].includes(t.id)) { syncPlanForm(); updatePlanPrev(); }
});
document.addEventListener('submit', (e) => {
  e.preventDefault(); const f = e.target, err = $('#err');
  if (f.id === 'loginForm') {
    const pw = $('#pw').value; $('#loginErr').textContent = '';
    fetch('/api/login', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: pw }) })
      .then(async (r) => { if (r.ok) { halted = false; if (S) { $('#login').hidden = true; $('#shell').hidden = false; if (dirty) flush(); render(); } else boot(); } else { const j = await r.json().catch(() => ({})); $('#loginErr').textContent = j.error || 'Could not sign in.'; } })
      .catch(() => { $('#loginErr').textContent = 'Cannot reach the server.'; });
    return;
  }
  if (f.id === 'fname') {
    const input = $('#uiName'), name = input.value.trim() || 'CC Tracker';
    window.theme.set('name', name); input.value = name === 'CC Tracker' ? '' : name;
    const brand = $('.brand'); if (brand) brand.textContent = name;
    toast('Name saved'); return;
  }
  if (f.id === 'fpassword') {
    const currentPassword = f.elements.currentPassword.value, newPassword = f.elements.newPassword.value;
    const confirmPassword = f.elements.confirmPassword.value, err = $('#passwordErr');
    err.textContent = '';
    if (newPassword !== confirmPassword) { err.textContent = 'The new passwords do not match.'; return; }
    if (newPassword.length < 8) { err.textContent = 'The new password must be at least 8 characters.'; return; }
    const button = f.querySelector('button[type="submit"]'); button.disabled = true;
    fetch('/api/password', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ currentPassword, newPassword }) })
      .then(async (r) => {
        const j = await r.json().catch(() => ({}));
        if (!r.ok) { err.textContent = j.error || 'Could not update the password.'; return; }
        f.reset(); f.querySelectorAll('[data-show-password]').forEach((b) => { const input = f.elements[b.dataset.showPassword]; input.type = 'password'; b.textContent = 'Show'; b.setAttribute('aria-pressed', 'false'); b.setAttribute('aria-label', 'Show ' + (input.id === 'currentPassword' ? 'current password' : input.id === 'newPassword' ? 'new password' : 'confirm new password')); }); toast('Password updated');
      })
      .catch(() => { err.textContent = 'Cannot reach the server. Try again.'; })
      .finally(() => { button.disabled = false; });
    return;
  }
  if (f.id === 'fcharge') {
    const tot = r2(parseFloat($('#mt2').value)), d = $('#mp2').value.trim(), itemId = f.dataset.item;
    if (!d || !(tot > 0)) { err.textContent = 'Enter a product and a total bill.'; return; }
    const read = readShares(tot); if (read.error) { err.textContent = read.error; return; }
    const shares = read.shares.map((s) => ({ ...s, pd: 0, n: '' }));
    if (itemId) {
      const fi = findItem(S, itemId);
      shares.forEach((s) => { const old = fi.it.shares.find((o) => o.p.trim().toLowerCase() === s.p.toLowerCase()); if (old) { s.pd = Math.min(old.pd || 0, s.a); s.n = old.n || ''; } });
      fi.it.d = d; fi.it.a = tot; fi.it.shares = shares;
    } else { getM(S, $('#mm2').value, ui.cardId).items.push({ id: uid(), d, a: tot, shares }); }
    shares.forEach((x) => addToCard(personKey(x.p)));
    save(); closeModal(); render(); return;
  }
  if (f.id === 'fplan') {
    const r = readPlanForm(); if (r.error) { err.textContent = r.error; return; }
    if (!r.plan.name) { err.textContent = 'Enter a product name.'; return; }
    if (r.sharesError) { err.textContent = r.sharesError; return; }
    const plan = r.plan;
    S.inactivePeople = (S.inactivePeople || []).filter((key) => !plan.payers.some((name) => personKey(name) === key));
    S.plans.push(plan); generatePlan(S, plan); save(); closeModal(); ui.page = 'plans'; ui.anim = true; render(); toast('Installment plan created'); return;
  }
  if (f.id === 'feditplan') {
    const p = S.plans.find((x) => x.id === f.dataset.id), name = $('#pp').value.trim(); if (!p) { closeModal(); return; }
    if (!name) { err.textContent = 'Enter a name.'; return; }
    if (!p.skip) {
      const startDate = $('#pstart').value, offset = +$('#poffset').value, day = parseInt($('#pday').value, 10);
      if (!startDate) { err.textContent = 'Pick a start date.'; return; }
      if (!(day >= 1 && day <= 31)) { err.textContent = 'The due day must be from 1 to 31.'; return; }
      const startYM = L.addMonthsISO(startDate, offset).slice(0, 7);
      if (startYM !== p.start || day !== p.day) L.reschedulePlan(S, p, startYM, day);
      p.startDate = startDate; p.offset = offset;
    }
    const whole = p.loan !== undefined ? p.loan : p.total, sh = readShares(whole);
    if (sh.error) { err.textContent = sh.error; return; }
    const before = JSON.stringify((p.split && p.split.length ? p.split : equalSplit(whole, p.payers)).map((x) => [personKey(x.p), r2(x.a)]));
    if (JSON.stringify(sh.shares.map((x) => [personKey(x.p), r2(x.a)])) !== before) {
      p.payers = sh.shares.map((x) => x.p); p.split = sh.shares.map((x) => ({ p: x.p, a: x.a }));
      const lr = p.loan !== undefined ? L.loanRows(p) : null, n = p.months;
      S.months.forEach((m) => m.items.forEach((it) => {
        if (!it.plan || it.plan.id !== p.id || it.shares.some((x) => (x.pd || 0) > 0)) return; // months with a payment keep their split
        const k = it.plan.k;
        it.shares = lr ? lr[k].shares.map((x) => ({ p: x.p, a: x.a, pd: 0, n: '' })) : p.split.map((x) => { const a = planAmounts(x.a, n); return { p: x.p, a: k === n - 1 ? a.last : a.each, pd: 0, n: '' }; });
        it.a = sumShares(it);
      }));
      S.inactivePeople = (S.inactivePeople || []).filter((key) => !p.payers.some((nm) => personKey(nm) === key));
      p.payers.forEach((nm) => addToCard(personKey(nm)));
    }
    if (name !== p.name) L.renamePlan(S, p, name);
    save(); closeModal(); render(); toast('Installment updated'); return;
  }
  if (f.id === 'fmonth') { const due = $('#mdue').value; if (!due) return; const mo = ensureMonth(S, due.slice(0, 7), 1, ui.cardId); mo.due = due; ui.ym = mo.ym; save(); closeModal(); go('month'); return; }
  if (f.id === 'frenameperson') {
    const oldKey = f.dataset.key, name = $('#renamePersonName').value.trim(), key = personKey(name);
    if (!name) return;
    if (key === 'former person' || (key !== oldKey && allPeople(S).some((p) => p.key === key))) { err.textContent = 'That name is already in use. Choose a different name.'; return; }
    S.months.forEach((m) => m.items.forEach((it) => it.shares.forEach((share) => { if (personKey(share.p) === oldKey) share.p = name; })));
    S.plans.forEach((plan) => { plan.payers = plan.payers.map((payer) => personKey(payer) === oldKey ? name : payer); });
    S.people = (S.people || []).map((n) => personKey(n) === oldKey ? name : n);
    if (key !== oldKey) {
      if (S.personIds?.[oldKey]) { S.personIds[key] = S.personIds[oldKey]; delete S.personIds[oldKey]; }
      Object.values(S.cardPeople || {}).forEach((list) => { const i = list.indexOf(oldKey); if (i >= 0) list[i] = key; });
      S.inactivePeople = (S.inactivePeople || []).map((k) => (k === oldKey ? key : k));
    }
    ui.q = ''; ui.openPeople.delete(oldKey); closeModal(); save(); render(); toast('Name updated'); return;
  }
  if (f.id === 'fmfilter') { ui.ym = $('#fyy').value + '-' + $('#fmm').value; closeModal(); render(); return; }
  if (f.id === 'fperson') {
    let nm = $('#pname').value.trim(); const rawId = '';
    if (!nm && !rawId) { err.textContent = 'Enter a name or an ID.'; return; }
    if (rawId && !/^\d{1,9}$/.test(rawId)) { err.textContent = 'The ID must be a number.'; return; }
    let newId = null;
    if (rawId) {
      const idKey = Object.keys(S.personIds || {}).find((k) => String(S.personIds[k]) === rawId), P = idKey && allPeople(S).find((p) => p.key === idKey);
      if (P) { if (nm && personKey(nm) !== P.key) { err.textContent = 'ID #' + rawId + ' belongs to ' + P.name + '. Clear the name or the ID.'; return; } nm = P.name; }
      else if (!nm) { err.textContent = 'No person has ID #' + rawId + '. Type a name to create one with this ID.'; return; }
      else if (S.personIds?.[personKey(nm)]) { err.textContent = nm + ' already has ID #' + S.personIds[personKey(nm)] + '.'; return; }
      else newId = +rawId;
    }
    const key = personKey(nm), existing = allPeople(S).find((p) => p.key === key);
    if (key === 'former person') { err.textContent = 'Choose a different name.'; return; }
    if (existing && (onCard(key) || allPeople(cardData()).some((p) => p.key === key)) && !(S.inactivePeople || []).includes(key)) { err.textContent = existing.name + ' (' + idTag(key) + ') is already on this card.'; return; }
    if (existing) nm = existing.name;
    S.inactivePeople = (S.inactivePeople || []).filter((k) => k !== key);
    S.people = S.people || []; if (!S.people.some((n) => personKey(n) === key)) S.people.push(nm);
    addToCard(key); if (newId) { S.personIds = S.personIds || {}; S.personIds[key] = newId; }
    save(); closeModal(); ui.q = nm; ui.pm = 'all'; if (ui.page !== 'people') go('people'); else render(); toast(existing ? nm + ' ' + idTag(key) + ' added to this card' : 'Person added'); return;
  }
  if (f.id === 'frenamecard') {
    const card = S.cards.find((c) => c.id === f.dataset.card), name = $('#renameCardName').value.trim(), bank = $('#renameCardBank').value.trim();
    if (!card || !name || !bank) { err.textContent = 'Enter the card name and bank.'; return; }
    const lim = $('#renameCardLimit').value === '' ? 0 : Number($('#renameCardLimit').value);
    if (!(lim >= 0)) { err.textContent = 'Enter a credit limit of 0 or more.'; return; }
    const color = f.querySelector('input[name=cardColor]:checked')?.value || 'theme'; if (color === 'theme') delete card.color; else card.color = color;
    card.name = name; card.bank = bank; card.limit = Math.round(lim * 100) / 100; save(); closeModal(); render(); toast('Card updated'); return;
  }
  if (f.id === 'fcard') { const name = $('#cname').value.trim(), bank = $('#cbank').value.trim(); if (!name || !bank) return; const id = 'card-' + uid(); S.cards.push({ id, name, bank }); ui.cardId = id; localStorage.setItem('cc-card-' + location.host, id); save(); closeModal(); ui.ym = ui.pm = defaultYM(cardData(), curYM); render(); toast('Card added'); return; }
});

boot();
