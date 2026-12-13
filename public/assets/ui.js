// Shared UI helpers + navigation. Include app.css + this file on every page.
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

const money = (n, cur = 'INR') => {
  try {
    return new Intl.NumberFormat('en-IN', { style: 'currency', currency: cur }).format(n || 0);
  } catch { return `${cur} ${(+n || 0).toFixed(2)}`; }
};
const fmtDate = (d) => d || '—';

async function api(path, opts = {}) {
  const r = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (r.status === 401 && !path.startsWith('/api/auth')) {
    location.href = '/login';
    throw new Error('Session expired');
  }
  const isJson = (r.headers.get('content-type') || '').includes('json');
  const data = isJson ? await r.json().catch(() => ({})) : await r.blob();
  if (!r.ok) throw new Error(data.error || `Request failed (${r.status})`);
  return data;
}

let _toastTimer;
function toast(msg, isErr = false) {
  let t = $('#toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; t.className = 'toast hidden'; document.body.appendChild(t); }
  t.textContent = msg;
  t.className = 'toast' + (isErr ? ' error' : '');
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => t.classList.add('hidden'), 4000);
}

function badge(status) { return `<span class="badge ${status}">${status}</span>`; }

const NAV_ITEMS = [
  ['/', 'Dashboard', 'dashboard', '📊'],
  ['/invoices', 'Invoices', 'invoices', '🧾'],
  ['/invoices/new', 'New Invoice', 'new', '➕'],
  ['/customers', 'Customers', 'customers', '👥'],
  ['/settings', 'Settings', 'settings', '⚙️'],
];

async function initNav(active) {
  const { user } = await api('/api/auth/me');
  if (!user) { location.href = '/login'; return null; }
  const sb = document.createElement('aside');
  sb.className = 'sidebar';
  sb.innerHTML = `
    <a class="brand" href="/"><span class="logo">🧾</span> Invoicer</a>
    <nav>
      ${NAV_ITEMS.map(([href, label, key, ico]) => `<a href="${href}" class="${key === active ? 'active' : ''}"><span class="ico">${ico}</span>${label}</a>`).join('')}
    </nav>
    <div class="userbox">
      <div class="name">${user.name || 'User'}</div>
      <div class="email">${user.email}</div>
      <button id="logoutBtn">Sign out</button>
    </div>`;
  document.body.prepend(sb);
  const main = document.createElement('div');
  main.className = 'main';
  const nodes = [...document.body.childNodes].filter((n) => n !== sb);
  nodes.forEach((n) => main.appendChild(n));
  document.body.appendChild(main);
  $('#logoutBtn').addEventListener('click', async (e) => {
    e.preventDefault();
    await api('/api/auth/logout', { method: 'POST' });
    location.href = '/login';
  });
  return user;
}

// Currency options shared by invoice form
let _meta = null;
async function getMeta() {
  if (!_meta) _meta = await api('/api/meta');
  return _meta;
}
function currencyOptions(selected) {
  return _meta.currencies.map((c) =>
    `<option value="${c}" ${c === selected ? 'selected' : ''}>${c}</option>`).join('');
}
