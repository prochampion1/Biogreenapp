'use strict';

// Biogreen Kho – app quét mã + nhập liệu kho. Dữ liệu nằm ở Google Sheets Quan_Ly_Kho,
// đọc/ghi qua Apps Script (link trong config.js).

const CFG = window.KHO_CONFIG || {};
const KHO = ['Kho trên 1', 'Kho trên 2', 'Kho dưới', 'Kho mẫu', 'Khu sản xuất'];
const KHO_SHORT = { 'Kho trên 1': 'Trên 1', 'Kho trên 2': 'Trên 2', 'Kho dưới': 'Dưới', 'Kho mẫu': 'Mẫu', 'Khu sản xuất': 'SX' };
const KHO_MAU = 'Kho mẫu';
const KHO_SX = 'Khu sản xuất';
const ADMIN = 'Quản lý';
const STAFF = 'Nhân viên kho';
const MODE = {
  nhap: { title: 'Nhập kho', verb: 'Đã nhập', save: 'Lưu phiếu nhập' },
  xuat: { title: 'Xuất kho', verb: 'Đã xuất', save: 'Lưu phiếu xuất' },
  chuyen: { title: 'Chuyển kho', verb: 'Đã chuyển', save: 'Lưu phiếu chuyển' },
};
const SCAN_TITLE = { '': 'Quét mã vạch', nhap: 'Quét để nhập kho', xuat: 'Quét để xuất kho', chuyen: 'Quét để chuyển kho', kiemke: 'Quét để kiểm đếm' };
const SCREENS = ['login', 'password', 'home', 'scan', 'form', 'stock', 'kiemke', 'sanxuat', 'phieu', 'dsphieu', 'shopee', 'tem', 'timma', 'dsnhap', 'erp', 'account'];
const LIST_LIMIT = 60;

const $ = (id) => document.getElementById(id);
const fmt = (n) => Number(n || 0).toLocaleString('vi-VN', { maximumFractionDigits: 3 });
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd');
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const isAdmin = () => state.user && state.user.role === ADMIN;
// Tên trong tab Sản phẩm có các phần "None" (vd "phi 6 -197mm - nâu - None -None - None"): bỏ cho gọn.
const nice = (name) => String(name || '').replace(/\s*-\s*None\b/gi, '').replace(/\s+/g, ' ').trim();

const state = {
  token: null,
  user: null,
  products: [],
  byCode: new Map(),
  history: [],
  boms: [],
  current: null,
  stack: [],
  scanMode: '',
  product: null,
  form: null,
  stockTab: 'low',
  kk: { kho: null, data: null },
  phieu: null,
  sp: null,
  ds: { list: null, range: 'all' },
};

// ───────────────────────── Lưu phiên ─────────────────────────

const SESSION_KEY = 'kho.session';
const store = {
  load() {
    try {
      const s = localStorage.getItem(SESSION_KEY) || sessionStorage.getItem(SESSION_KEY);
      return s ? JSON.parse(s) : null;
    } catch (e) {
      return null;
    }
  },
  save(sess, remember) {
    try {
      const keep = remember ? localStorage : sessionStorage;
      const drop = remember ? sessionStorage : localStorage;
      keep.setItem(SESSION_KEY, JSON.stringify(sess));
      drop.removeItem(SESSION_KEY);
    } catch (e) { /* trình duyệt chặn lưu: vẫn dùng được trong phiên này */ }
  },
  remembered() {
    try { return !!localStorage.getItem(SESSION_KEY); } catch (e) { return false; }
  },
  clear() {
    try { localStorage.removeItem(SESSION_KEY); sessionStorage.removeItem(SESSION_KEY); } catch (e) { /* bỏ qua */ }
  },
  get(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  },
  set(key, val) {
    try { localStorage.setItem(key, val); } catch (e) { /* bỏ qua */ }
  },
};

// ───────────────────────── Gọi máy chủ ─────────────────────────

async function api(action, data = {}, { quiet = false } = {}) {
  if (CFG.ERP) return erpApi(action, data, quiet);
  if (!CFG.API_URL || !/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)[:/])/.test(CFG.API_URL)) {
    throw new Error('Chưa cấu hình link máy chủ trong config.js.');
  }
  if (!quiet) busy(true);
  try {
    let res;
    try {
      res = await fetch(CFG.API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action, token: state.token, data }),
      });
    } catch (e) {
      throw new Error('Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.');
    }
    let j;
    try {
      j = await res.json();
    } catch (e) {
      throw new Error('Máy chủ trả lời không hợp lệ. Kiểm tra lại link Apps Script.');
    }
    if (!j.ok) {
      if (j.code === 'AUTH' && action !== 'login') logout(true);
      const e = new Error(j.error || 'Có lỗi xảy ra.');
      e.code = j.code || '';
      throw e;
    }
    return j.data;
  } finally {
    if (!quiet) busy(false);
  }
}

function setProducts(list) {
  state.products = list;
  state.byCode = new Map(list.map((p) => [p.code.toLowerCase(), p]));
  // Báo các mã mới xuống ngưỡng kể từ lần trước (kể cả do người khác xuất). Lần đầu chỉ ghi nhớ.
  const low = list.filter(isLow);
  const seen = lowSeen();
  if (seen) lowAlert(low.filter((p) => !seen.has(p.code.toLowerCase())));
  saveLowSeen(new Set(low.map((p) => p.code.toLowerCase())));
}

function updateProduct(p) {
  if (!p) return;
  const c = p.code.toLowerCase();
  const old = state.byCode.get(c);
  if (old) Object.assign(old, p);
  else {
    state.products.push(p);
    state.byCode.set(c, p);
  }
  const seen = lowSeen() || new Set();
  if (isLow(p) && !seen.has(c)) {
    seen.add(c);
    saveLowSeen(seen);
    lowAlert([state.byCode.get(c)]);
  } else if (!isLow(p) && seen.delete(c)) saveLowSeen(seen);
}

// ── Báo hàng vừa xuống dưới mức tối thiểu ──
// Máy nhớ các mã đang dưới ngưỡng đã báo (theo tài khoản); mã hồi lại rồi xuống lần nữa sẽ báo lại.
const isLow = (p) => p.min != null && p.min > 0 && (p.status === 'SẮP HẾT' || p.status === 'HẾT HÀNG');
const lowKey = () => 'kho-low-seen:' + (state.user ? state.user.username : '');
function lowSeen() {
  try {
    const s = localStorage.getItem(lowKey());
    return s ? new Set(JSON.parse(s)) : null;
  } catch (e) {
    return null;
  }
}
function saveLowSeen(set) {
  try { localStorage.setItem(lowKey(), JSON.stringify([...set])); } catch (e) { /* bộ nhớ đầy: bỏ qua */ }
}

let lowShown = [];
function lowAlert(list) {
  if (!list.length) return;
  list.forEach((p) => { lowShown = lowShown.filter((x) => x.code !== p.code).concat(p); });
  const one = lowShown.length === 1 ? lowShown[0] : null;
  $('la-text').innerHTML = one
    ? `<b>${esc(nice(one.name))}</b> vừa xuống dưới mức tối thiểu: còn ${fmt(one.sellable)} / ${fmt(one.min)} ${esc(one.unit)}.`
    : `<b>${lowShown.length} mặt hàng</b> vừa xuống dưới mức tối thiểu: ${lowShown.map((p) => esc(nice(p.name))).join(', ')}.`;
  $('lowalert').hidden = false;
  if (navigator.vibrate) navigator.vibrate(200);
}
function closeLowAlert() {
  $('lowalert').hidden = true;
  lowShown = [];
}
$('la-close').addEventListener('click', closeLowAlert);
$('la-view').addEventListener('click', () => {
  const one = lowShown.length === 1 ? lowShown[0] : null;
  closeLowAlert();
  if (one) productSheet(one);
  else show('home');
});

function refreshHistory() {
  api('history', {}, { quiet: true }).then((h) => {
    state.history = h;
    if (state.current === 'home') renderHome();
  }).catch(() => {});
}

// ───────────────────────── Điều hướng ─────────────────────────

function show(name, { push = true } = {}) {
  if (state.current === 'scan' && name !== 'scan') stopCamera();
  closeSheet({ silent: true });
  SCREENS.forEach((s) => { $('s-' + s).hidden = s !== name; });
  if (push && state.current && state.current !== name) {
    state.stack.push(state.current);
    history.pushState({ s: name }, '');
  }
  state.current = name;
  window.scrollTo(0, 0);
  const render = RENDER[name];
  if (render) render();
  if (name === 'scan') startCamera();
}

function goBack() {
  if (state.stack.length) history.back();
  else show('home', { push: false });
}

window.addEventListener('popstate', () => {
  if (!$('sheet').hidden) {
    closeSheet();
    history.pushState({ s: state.current }, '');
    return;
  }
  if (state.current === 'password' && state.user && state.user.mustChange) {
    history.pushState({ s: state.current }, '');
    return;
  }
  const prev = state.stack.pop();
  if (prev) show(prev, { push: false });
});

const RENDER = {
  password: renderPassword,
  home: renderHome,
  form: renderForm,
  stock: renderStock,
  kiemke: () => loadKiemke(),
  sanxuat: () => renderSanxuat(),
  phieu: () => renderPhieu(),
  dsphieu: () => loadDsPhieu(),
  shopee: () => renderShopee(),
  tem: renderTem,
  timma: renderTimma,
  dsnhap: () => loadDsNhap(),
  erp: () => loadErp(),
  account: renderAccount,
};

// ───────────────────────── Tiện ích giao diện ─────────────────────────

let busyCount = 0;
function busy(on) {
  busyCount = Math.max(0, busyCount + (on ? 1 : -1));
  $('busy').hidden = busyCount === 0;
}

let toastTimer = null;
function toast(msg, err = false) {
  const t = $('toast');
  t.textContent = msg;
  t.className = 'toast' + (err ? ' err' : '');
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, err ? 4500 : 2500);
}

function showError(id, msg) {
  const el = $(id);
  el.textContent = msg || '';
  el.hidden = !msg;
}

let sheetActions = {};
let sheetOnClose = null;

function openSheet(html, { actions = {}, onClose = null } = {}) {
  $('sheet-body').innerHTML = html;
  $('sheet').hidden = false;
  sheetActions = actions;
  sheetOnClose = onClose;
  const f = $('sheet-body').querySelector('[autofocus]');
  if (f) setTimeout(() => { f.focus(); if (f.select) f.select(); }, 60);
}

function closeSheet({ silent = false } = {}) {
  if ($('sheet').hidden) return;
  $('sheet').hidden = true;
  $('sheet-body').innerHTML = '';
  const cb = sheetOnClose;
  sheetActions = {};
  sheetOnClose = null;
  if (silent) return;
  if (cb) cb();
  // Đóng bảng ở màn quét thì quét tiếp, bỏ qua mã vừa quét thêm vài giây.
  if (state.current === 'scan') {
    cam.ignoreUntil = Date.now() + 3000;
    startCamera();
  }
}

$('sheet').addEventListener('click', (e) => {
  if (e.target === $('sheet')) { closeSheet(); return; }
  const btn = e.target.closest('[data-act]');
  if (btn && sheetActions[btn.dataset.act]) sheetActions[btn.dataset.act](btn);
});
$('sheet').addEventListener('submit', (e) => {
  e.preventDefault();
  if (sheetActions.submit) sheetActions.submit(e.target);
});

function statusClass(s) {
  return { 'ĐỦ HÀNG': 'b-ok', 'SẮP HẾT': 'b-low', 'HẾT HÀNG': 'b-out', 'KIỂM TRA LẠI': 'b-check' }[s] || 'b-ok';
}

function searchProducts(q, list = state.products) {
  const words = norm(q).split(/\s+/).filter(Boolean);
  if (!words.length) return list;
  return list.filter((p) => {
    const hay = p._hay || (p._hay = norm(p.name + ' ' + p.code));
    return words.every((w) => hay.includes(w));
  });
}

function parseQty(s) {
  const t = String(s || '').trim().replace(/\s/g, '');
  if (!t) return 0;
  // "20.000" hoặc "20,000" = hai mươi nghìn; "12,5" = mười hai phẩy năm.
  const n = /^\d{1,3}([.,]\d{3})+$/.test(t) ? Number(t.replace(/[.,]/g, '')) : Number(t.replace(',', '.'));
  return isFinite(n) ? n : NaN;
}

function stepFor(unit) {
  return /^(cái|chiếc|đôi)$/i.test(String(unit).trim()) ? 100 : 1;
}

function quickFor(unit) {
  return stepFor(unit) === 100 ? [100, 1000, 5000, 10000] : [1, 5, 10, 50];
}

function productCard(p) {
  return `<span class="product-ic" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 7l8-4 8 4v10l-8 4-8-4z"/><path d="M4 7l8 4 8-4M12 11v10"/></svg></span>
    <span class="grow"><strong>${esc(nice(p.name))}</strong><span class="mono">${esc(p.code)} · ${esc(p.unit)}</span></span>`;
}

function stocksGrid(p) {
  return `<div class="stocks">${KHO.map((k) => `<div><span>${KHO_SHORT[k]}</span><b>${fmt(p.stock[k])}</b></div>`).join('')}</div>`;
}

// ───────────────────────── Đăng nhập ─────────────────────────

function setSession(r, remember) {
  state.token = r.token;
  state.user = r.user;
  store.save({ token: r.token, user: r.user }, remember);
}

async function afterLogin() {
  state.stack = [];
  if (state.user.mustChange) {
    show('password', { push: false });
    return;
  }
  await loadAll();
  show('home', { push: false });
}

async function loadAll({ quiet = false } = {}) {
  const d = await api('bootstrap', {}, { quiet });
  state.user = d.user;
  store.save({ token: state.token, user: d.user }, store.remembered());
  setProducts(d.products);
  state.history = d.history;
  state.boms = d.boms || [];
  state.erpMaster = !!d.erpMaster;
}

// Màn đăng nhập: điền sẵn tên đăng nhập lần trước + nhờ Chrome điền mật khẩu đã lưu (2026-11-25).
const LAST_USER_KEY = 'kho.lastUser';
async function prepLogin() {
  const u = store.get(LAST_USER_KEY);
  if (u && !$('l-user').value) $('l-user').value = u;
  if (!window.PasswordCredential || !navigator.credentials) return;
  try {
    const c = await navigator.credentials.get({ password: true, mediation: 'optional' });
    if (c && c.type === 'password' && c.password) {
      $('l-user').value = c.id;
      $('l-pass').value = c.password;
    }
  } catch (e) { /* trình duyệt không hỗ trợ: bỏ qua */ }
}

function savePasswordToBrowser(username, password) {
  store.set(LAST_USER_KEY, username);
  if (!window.PasswordCredential || !navigator.credentials) return;
  try {
    navigator.credentials.store(new PasswordCredential({ id: username, password, name: username })).catch(() => {});
  } catch (e) { /* bỏ qua */ }
}

// Che do noi thang ERP: dang nhap bang tai khoan ERP (cookie phien), moi thao tac goi /api/kho/app.
async function erpApi(action, data, quiet) {
  if (!quiet) busy(true);
  const call = async (url, body) => {
    let res;
    try {
      res = await fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'erp' }, body: JSON.stringify(body) });
    } catch (e) {
      throw new Error('Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.');
    }
    const j = await res.json().catch(() => ({}));
    if (!res.ok || j.ok === false) {
      const e = new Error(j.error || 'Có lỗi xảy ra.');
      e.code = j.code || (res.status === 401 ? 'AUTH' : '');
      throw e;
    }
    return j;
  };
  const me = async (username) => {
    try { return (await call(CFG.API_URL, { action: 'me' })).data; } catch (e) {
      if (e.code !== 'MUST_CHANGE') throw e;
      return { token: 'erp', user: { username, name: username, role: STAFF, khos: KHO, active: true, mustChange: true } };
    }
  };
  try {
    if (action === 'login') {
      await call('/api/login', { username: data.username, password: data.password, remember: true });
      return await me(data.username);
    }
    if (action === 'changePassword') {
      await call('/api/password', { current: data.oldPassword, next: data.newPassword });
      return await me(state.user && state.user.username);
    }
    return (await call(CFG.API_URL, { action, data })).data;
  } catch (e) {
    if (e.code === 'AUTH' && action !== 'login') logout(true);
    throw e;
  } finally {
    if (!quiet) busy(false);
  }
}

function logout(expired = false) {
  if (CFG.ERP && !expired) fetch('/api/logout', { method: 'POST', credentials: 'same-origin', headers: { 'X-Requested-With': 'erp' } }).catch(() => {});
  stopCamera();
  closeLowAlert();
  store.clear();
  state.token = null;
  state.user = null;
  state.stack = [];
  state.kk = { kho: null, data: null };
  show('login', { push: false });
  prepLogin();
  if (expired) toast('Phiên đăng nhập đã hết, vui lòng đăng nhập lại.', true);
}

$('f-login').addEventListener('submit', async (e) => {
  e.preventDefault();
  showError('l-err', '');
  try {
    const user = $('l-user').value.trim().toLowerCase(), pass = $('l-pass').value;
    const r = await api('login', { username: user, password: pass });
    setSession(r, $('l-remember').checked);
    savePasswordToBrowser(user, pass);
    $('l-pass').value = '';
    await afterLogin();
  } catch (err) {
    showError('l-err', err.message);
  }
});

function renderPassword() {
  const first = !!(state.user && state.user.mustChange);
  $('pw-first').hidden = !first;
  $('pw-back').hidden = first;
  ['pw-old', 'pw-new', 'pw-new2'].forEach((id) => { $(id).value = ''; });
  showError('pw-err', '');
}

$('f-password').addEventListener('submit', async (e) => {
  e.preventDefault();
  const pw = $('pw-new').value;
  if (pw.length < 6) return showError('pw-err', 'Mật khẩu mới phải có ít nhất 6 ký tự.');
  if (pw !== $('pw-new2').value) return showError('pw-err', 'Hai lần nhập mật khẩu mới không giống nhau.');
  showError('pw-err', '');
  try {
    const wasFirst = state.user.mustChange;
    const r = await api('changePassword', { oldPassword: $('pw-old').value, newPassword: pw });
    setSession(r, store.remembered() || wasFirst);
    if (state.user && state.user.username) savePasswordToBrowser(state.user.username, pw);
    toast('Đã đổi mật khẩu.');
    if (wasFirst) await afterLogin();
    else goBack();
  } catch (err) {
    showError('pw-err', err.message);
  }
});

// ───────────────────────── Trang chủ ─────────────────────────

function needsAttention(p) {
  return p.status === 'KIỂM TRA LẠI' || isLow(p);
}

function renderHome() {
  // ERP là sổ chính: các màn trừ kho thẳng trong Sheet bị ẩn
  document.querySelectorAll('[data-go="shopee"], [data-go="phieu"], [data-go="dsphieu"]').forEach((el) => { if (state.erpMaster) el.hidden = true; });
  const u = state.user;
  const name = u.name || u.username;
  $('h-hello').textContent = 'Chào ' + name;
  $('h-avatar').textContent = name.slice(0, 1).toUpperCase();
  const d = new Date().toLocaleDateString('vi-VN', { weekday: 'long', day: '2-digit', month: '2-digit' });
  $('h-date').textContent = d.charAt(0).toUpperCase() + d.slice(1) + ' · Kho Biogreen';

  const attn = state.products.filter(needsAttention);
  $('h-low-n').textContent = attn.length;
  $('h-low-n').hidden = !attn.length;
  const low = attn
    .sort((a, b) => (a.sellable / (a.min || 1)) - (b.sellable / (b.min || 1)))
    .slice(0, 5);
  $('h-low').innerHTML = low.length
    ? low.map((p) => {
      const pct = p.min ? Math.max(0, Math.min(100, Math.round((p.sellable / p.min) * 100))) : 0;
      const color = p.status === 'KIỂM TRA LẠI' ? 'var(--purple)' : p.sellable <= 0 ? 'var(--red)' : 'var(--orange)';
      return `<button class="low-item" data-code="${esc(p.code)}">
        <span class="low-top"><span>${esc(nice(p.name))}</span><b style="color:${color}">${p.status === 'KIỂM TRA LẠI' ? 'kiểm tra lại' : 'còn ' + fmt(p.sellable)}</b></span>
        <span class="meter"><i style="width:${pct}%;background:${color}"></i></span>
        <span class="small muted">${p.min ? 'Tối thiểu ' + fmt(p.min) + ' · ' : ''}${esc(p.unit)}</span>
      </button>`;
    }).join('')
    : '<p class="empty">Chưa có mã nào dưới mức tối thiểu. Điền cột "Tồn tối thiểu" ở tab Sản phẩm để app cảnh báo.</p>';

  $('h-dsnhap').hidden = !isAdmin() || state.erpMaster;
  $('h-recent').innerHTML = state.history.length
    ? state.history.slice(0, 6).map((h) => `<div class="recent">
        <span class="q q-${h.type}">${h.type === 'nhap' ? '+' : '−'}${fmt(h.qty)}</span>
        <span class="grow">${esc(nice(h.name) || h.code)}<br><span class="muted">${h.type === 'nhap' ? 'Nhập' : 'Xuất'} · ${esc(h.kho)} · ${esc(h.time)}${h.who ? ' · ' + esc(h.who) : ''}</span></span>
      </div>`).join('')
    : '<p class="empty">Chưa có phiếu nào ghi từ app.</p>';
}

$('h-low').addEventListener('click', (e) => {
  const b = e.target.closest('[data-code]');
  if (!b) return;
  const p = state.byCode.get(b.dataset.code.toLowerCase());
  if (p) productSheet(p);
});

// ───────────────────────── Quét mã ─────────────────────────

const cam = { stream: null, timer: null, detector: null, ignore: '', ignoreUntil: 0 };

async function startScan(mode) {
  state.scanMode = mode;
  $('sc-title').textContent = SCAN_TITLE[mode] || SCAN_TITLE[''];
  $('sc-search').value = '';
  $('sc-results').innerHTML = '';
  if (state.current === 'scan') startCamera();
  else show('scan');
}

async function startCamera() {
  const hint = $('sc-hint');
  if (cam.stream) return;
  if (!('BarcodeDetector' in window) || !navigator.mediaDevices) {
    $('s-scan').classList.add('no-cam');
    hint.textContent = 'Máy này chưa hỗ trợ quét bằng camera. Gõ mã hoặc tên sản phẩm ở ô dưới.';
    return;
  }
  try {
    if (!cam.detector) {
      const wanted = ['code_128', 'code_39', 'code_93', 'ean_13', 'ean_8', 'upc_a', 'upc_e', 'itf', 'codabar', 'qr_code', 'data_matrix'];
      const supported = await BarcodeDetector.getSupportedFormats();
      cam.detector = new BarcodeDetector({ formats: supported.filter((f) => wanted.includes(f)) });
    }
    cam.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
    if (state.current !== 'scan') { stopCamera(); return; }
    const v = $('sc-video');
    v.srcObject = cam.stream;
    await v.play();
    hint.textContent = 'Đưa mã vạch vào khung';
    const track = cam.stream.getVideoTracks()[0];
    const caps = track.getCapabilities ? track.getCapabilities() : {};
    $('sc-torch').hidden = !caps.torch;
    tick();
  } catch (e) {
    cam.stream = null;
    hint.textContent = e && e.name === 'NotAllowedError'
      ? 'Chưa cho phép dùng camera. Vào Cài đặt → Ứng dụng → Biogreen Kho → Quyền → Camera.'
      : 'Không mở được camera. Gõ mã hoặc tên ở ô dưới.';
  }
}

function tick() {
  clearTimeout(cam.timer);
  cam.timer = setTimeout(async () => {
    if (!cam.stream) return;
    try {
      const v = $('sc-video');
      if (v.readyState >= 2 && $('sheet').hidden) {
        const codes = await cam.detector.detect(v);
        const raw = codes.length ? String(codes[0].rawValue || '').trim() : '';
        if (raw && !(raw === cam.ignore && Date.now() < cam.ignoreUntil)) {
          onScanned(raw);
        }
      }
    } catch (e) { /* khung hình lỗi: thử khung sau */ }
    tick();
  }, 180);
}

function stopCamera() {
  clearTimeout(cam.timer);
  if (cam.stream) cam.stream.getTracks().forEach((t) => t.stop());
  cam.stream = null;
  $('sc-video').srcObject = null;
  $('sc-torch').setAttribute('aria-pressed', 'false');
}

function onScanned(raw) {
  if (navigator.vibrate) navigator.vibrate(60);
  const p = state.byCode.get(raw.toLowerCase());
  if (!p) {
    cam.ignore = raw;
    cam.ignoreUntil = Date.now() + 3000;
    toast(`Mã "${raw}" chưa có trong tab Sản phẩm.`, true);
    return;
  }
  cam.ignore = raw;
  cam.ignoreUntil = Date.now() + 2500;
  pickProduct(p);
}

function pickProduct(p) {
  state.product = p;
  const mode = state.scanMode;
  if (mode === 'nhap' || mode === 'xuat' || mode === 'chuyen') openForm(mode);
  else if (mode === 'kiemke') countSheet(p, { fromScan: true });
  else productSheet(p);
}

$('sc-torch').addEventListener('click', async () => {
  if (!cam.stream) return;
  const btn = $('sc-torch');
  const on = btn.getAttribute('aria-pressed') !== 'true';
  try {
    await cam.stream.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: on }] });
    btn.setAttribute('aria-pressed', String(on));
  } catch (e) {
    toast('Máy không bật được đèn.', true);
  }
});

$('sc-search').addEventListener('input', () => {
  const q = $('sc-search').value.trim();
  const box = $('sc-results');
  if (!q) { box.innerHTML = ''; return; }
  const exact = state.byCode.get(q.toLowerCase());
  const list = (exact ? [exact] : []).concat(searchProducts(q).filter((p) => p !== exact)).slice(0, 8);
  box.innerHTML = list.length
    ? list.map((p) => `<button data-code="${esc(p.code)}"><strong>${esc(nice(p.name))}</strong><span class="mono">${esc(p.code)}</span></button>`).join('')
    : '<p class="small" style="color:#C9D3CC;margin:4px 0">Không thấy sản phẩm nào khớp.</p>';
});

$('sc-results').addEventListener('click', (e) => {
  const b = e.target.closest('[data-code]');
  if (!b) return;
  const p = state.byCode.get(b.dataset.code.toLowerCase());
  if (p) {
    $('sc-search').blur();
    pickProduct(p);
  }
});

// Bảng sản phẩm sau khi quét (hoặc bấm vào một dòng tồn kho).
function productSheet(p) {
  state.product = p;
  const fromScan = state.current === 'scan';
  openSheet(`
    <div class="product" style="padding:0">${productCard(p)}</div>
    ${stocksGrid(p)}
    <div class="row-between small"><span class="muted">Có thể bán (trừ Kho mẫu)</span><span><b>${fmt(p.sellable)}</b> ${esc(p.unit)} · <span class="badge ${statusClass(p.status)}">${esc(p.status || '—')}</span></span></div>
    <div class="actions3">
      <button class="btn a-nhap" data-act="nhap">Nhập</button>
      <button class="btn a-xuat" data-act="xuat">Xuất</button>
      <button class="btn a-chuyen" data-act="chuyen">Chuyển</button>
    </div>
    ${fromScan ? '<button class="btn btn-ghost" data-act="close">Quét mã khác</button>' : ''}
  `, {
    actions: {
      nhap: () => openForm('nhap'),
      xuat: () => openForm('xuat'),
      chuyen: () => openForm('chuyen'),
      close: () => closeSheet(),
    },
  });
}

// ───────────────────────── Phiếu nhập / xuất / chuyển ─────────────────────────

function allowedKhos() {
  return KHO.filter((k) => state.user.khos.includes(k));
}

function openForm(mode) {
  const p = state.product;
  const khos = allowedKhos();
  const last = store.get('kho.last.' + mode);
  const best = (list) => list.slice().sort((a, b) => p.stock[b] - p.stock[a])[0] || null;
  const fromList = khos.filter((k) => k !== KHO_MAU || (mode === 'chuyen' && isAdmin()));
  const f = { mode, qty: 0, from: null, to: null, clientId: uuid(), extra: {} };
  if (mode === 'nhap') f.to = khos.includes(last) ? last : khos[0] || null;
  if (mode === 'xuat') f.from = fromList.includes(last) && p.stock[last] > 0 ? last : best(fromList);
  if (mode === 'chuyen') f.from = best(fromList);
  state.form = f;
  if (state.current === 'form') renderForm();
  else show('form');
}

function chipHtml(kind, k, f, p) {
  const sel = f[kind] === k;
  const disabled = kind === 'to' && f.mode === 'chuyen' && f.from === k;
  return `<button type="button" class="chip" role="radio" aria-checked="${sel}" data-kho="${esc(k)}" data-kind="${kind}" ${disabled ? 'disabled' : ''}>
    ${esc(k)}<small>còn ${fmt(p.stock[k])}</small></button>`;
}

function renderForm() {
  const f = state.form;
  const p = state.product;
  if (!f || !p) { show('home', { push: false }); return; }
  const m = MODE[f.mode];
  $('s-form').className = 'screen mode-' + f.mode;
  $('fm-title').textContent = m.title;
  $('fm-date').textContent = new Date().toLocaleDateString('vi-VN');
  $('fm-product').innerHTML = productCard(p);
  $('fm-unit').textContent = '(' + p.unit + ')';
  $('fm-save').textContent = m.save;

  $('fm-from-wrap').hidden = f.mode === 'nhap';
  $('fm-to-wrap').hidden = f.mode === 'xuat';
  $('fm-from-label').textContent = f.mode === 'chuyen' ? 'Kho đi' : 'Xuất từ kho';
  $('fm-to-label').textContent = f.mode === 'chuyen' ? 'Kho đến' : 'Kho nhận';

  $('fm-qty').value = f.qty ? fmt(f.qty) : '';
  $('fm-quick').innerHTML = quickFor(p.unit).map((n) => `<button type="button" data-add="${n}">+${fmt(n)}</button>`).join('');

  const field = (id, label, ph, span) => `<div class="field${span ? ' span2' : ''}"><label for="fx-${id}">${label}</label><input id="fx-${id}" data-extra="${id}" placeholder="${esc(ph)}" value="${esc(f.extra[id] || '')}" autocomplete="off"></div>`;
  if (f.mode === 'nhap' && !f.extra.date) f.extra.date = todayIso();
  const dateField = `<div class="field"><label for="fx-date">Ngày nhập</label><input id="fx-date" type="date" data-extra="date" value="${esc(f.extra.date || '')}" max="${todayIso()}" required></div>`;
  $('fm-extra').innerHTML = f.mode === 'nhap'
    ? dateField + field('ncc', 'Nhà cung cấp', 'Tên NCC') + field('po', 'Số PO / chứng từ', 'Không bắt buộc') + field('note', 'Ghi chú', 'vd: hàng kiểm kê dư', true)
    : f.mode === 'xuat'
      ? field('khach', 'Khách hàng / nơi nhận', 'Tên khách hoặc "Hàng hỏng"', true) + field('so', 'Số đơn', 'Không bắt buộc') + field('note', 'Ghi chú', 'Lý do')
      : field('note', 'Ghi chú', 'Không bắt buộc', true);
  showError('fm-err', '');
  renderChips();
  if (!f.qty) setTimeout(() => $('fm-qty').focus(), 80);
}

// Ngày hôm nay theo giờ máy (yyyy-MM-dd) cho ô chọn ngày.
function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function updateFormHints() {
  const f = state.form;
  const p = state.product;
  let over = '';
  let after = '';
  if (f.mode === 'nhap' && f.to) after = `${f.to} sau khi nhập: <b>${fmt(p.stock[f.to] + f.qty)}</b> ${esc(p.unit)}`;
  if (f.mode !== 'nhap' && f.from) {
    const left = p.stock[f.from] - f.qty;
    if (f.qty > p.stock[f.from]) over = `${f.from} chỉ còn ${fmt(p.stock[f.from])} ${p.unit}. Chọn kho khác hoặc giảm số lượng.`;
    else after = `${f.from} sau khi ${f.mode === 'xuat' ? 'xuất' : 'chuyển'}: <b>${fmt(left)}</b> ${esc(p.unit)}`;
    if (f.mode === 'chuyen' && f.to && !over) after += ` · ${f.to}: <b>${fmt(p.stock[f.to] + f.qty)}</b>`;
  }
  showError('fm-over', over);
  $('fm-qty').classList.toggle('bad', !!over || Number.isNaN(f.qty));
  $('fm-after').innerHTML = after;
  const ready = f.qty > 0 && !over
    && (f.mode === 'nhap' ? !!f.to : f.mode === 'xuat' ? !!f.from : !!(f.from && f.to && f.from !== f.to));
  $('fm-save').disabled = !ready;
}

$('s-form').addEventListener('click', (e) => {
  const f = state.form;
  if (!f) return;
  const chip = e.target.closest('[data-kho]');
  if (chip && !chip.disabled) {
    f[chip.dataset.kind] = chip.dataset.kho;
    if (f.mode === 'chuyen' && f.from === f.to) f.to = null;
    renderChips();
    return;
  }
  const add = e.target.closest('[data-add]');
  if (add) {
    f.qty = (Number.isNaN(f.qty) ? 0 : f.qty) + Number(add.dataset.add);
    $('fm-qty').value = fmt(f.qty);
    updateFormHints();
    return;
  }
  const step = e.target.closest('[data-step]');
  if (step) {
    const s = stepFor(state.product.unit) * Number(step.dataset.step);
    f.qty = Math.max(0, (Number.isNaN(f.qty) ? 0 : f.qty) + s);
    $('fm-qty').value = f.qty ? fmt(f.qty) : '';
    updateFormHints();
  }
});

function renderChips() {
  const f = state.form;
  const p = state.product;
  const khos = allowedKhos();
  if (!$('fm-from-wrap').hidden) {
    $('fm-from').innerHTML = khos.filter((k) => k !== KHO_MAU || (f.mode === 'chuyen' && isAdmin()))
      .map((k) => chipHtml('from', k, f, p)).join('');
  }
  if (!$('fm-to-wrap').hidden) $('fm-to').innerHTML = khos.map((k) => chipHtml('to', k, f, p)).join('');
  updateFormHints();
}

$('fm-qty').addEventListener('input', () => {
  state.form.qty = parseQty($('fm-qty').value);
  updateFormHints();
});
$('fm-qty').addEventListener('blur', () => {
  const q = state.form && state.form.qty;
  if (q > 0) $('fm-qty').value = fmt(q);
});
$('fm-extra').addEventListener('input', (e) => {
  const k = e.target.dataset.extra;
  if (k) state.form.extra[k] = e.target.value;
});
$('fm-extra').addEventListener('change', (e) => {
  const k = e.target.dataset.extra;
  if (k) state.form.extra[k] = e.target.value;
});

$('f-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = state.form;
  const p = state.product;
  if ($('fm-save').disabled) return;
  showError('fm-err', '');
  const data = { code: p.code, qty: f.qty, clientId: f.clientId, note: f.extra.note || '' };
  if (f.mode === 'nhap') Object.assign(data, { kho: f.to, ncc: f.extra.ncc || '', po: f.extra.po || '', date: f.extra.date || todayIso() });
  if (f.mode === 'xuat') Object.assign(data, { kho: f.from, khach: f.extra.khach || '', so: f.extra.so || '' });
  if (f.mode === 'chuyen') Object.assign(data, { from: f.from, to: f.to });
  try {
    const r = await api(f.mode, data);
    updateProduct(r.product);
    store.set('kho.last.' + f.mode, f.mode === 'nhap' ? f.to : f.from);
    refreshHistory();
    doneSheet(f, r);
  } catch (err) {
    showError('fm-err', err.message);
  }
});

// Link phiếu PDF máy chủ vừa lưu vào Drive (thư mục Phòng kho), hoặc báo nếu chưa lưu được.
function pdfLine(r) {
  if (r.pdf) return `<a class="btn btn-ghost" href="${esc(r.pdf)}" target="_blank" rel="noopener">Xem phiếu PDF đã lưu</a>`;
  return r.pdfError ? `<p class="alert">${esc(r.pdfError)}</p>` : '';
}

function doneSheet(f, r) {
  const p = state.product;
  const where = f.mode === 'nhap' ? `vào ${f.to}` : f.mode === 'xuat' ? `từ ${f.from}` : `${f.from} → ${f.to}${r.so ? ' · ' + r.so : ''}`;
  const tab = f.mode === 'nhap' ? '"Nhập kho"' : f.mode === 'xuat' ? '"Xuất kho"' : '"Chuyển kho", "Xuất kho" và "Nhập kho"';
  openSheet(`
    <span class="done-ic" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>
    <h2 id="sheet-title" class="center">${r.pending ? 'Đã gửi' : MODE[f.mode].verb} ${fmt(f.qty)} ${esc(p.unit)}</h2>
    <p class="center muted" style="margin:0">${esc(nice(p.name))}<br>${esc(where)}${r.pending ? `<br><strong>${esc(r.so)}: chờ kế toán duyệt trên ERP</strong>` : ` · đã ghi vào tab ${tab}`}</p>
    ${stocksGrid(r.product)}
    ${pdfLine(r)}
    <div class="grid2">
      <button class="btn btn-ghost" data-act="home">Về trang chủ</button>
      <button class="btn btn-primary" data-act="again">Quét tiếp</button>
    </div>
  `, {
    actions: {
      home: () => { state.stack = []; show('home', { push: false }); },
      again: () => { closeSheet({ silent: true }); state.stack = state.stack.filter((s) => s === 'home'); startScan(f.mode); },
    },
    onClose: () => { state.stack = state.stack.filter((s) => s === 'home'); show('home', { push: false }); },
  });
}

// ───────────────────────── Tồn kho ─────────────────────────

const STOCK_TABS = [
  { id: 'low', label: 'Cần chú ý', test: needsAttention },
  { id: 'all', label: 'Tất cả', test: () => true },
  { id: 'straw', label: 'Ống hút', test: (p) => norm(p.name).includes('ong hut') },
  { id: 'cup', label: 'Ly giấy', test: (p) => norm(p.name).includes('ly giay') },
];

function renderStock() {
  $('st-tabs').innerHTML = STOCK_TABS.map((t) => `<button aria-pressed="${t.id === state.stockTab}" data-tab="${t.id}">${t.label}</button>`).join('');
  renderStockList();
}

function renderStockList() {
  const tab = STOCK_TABS.find((t) => t.id === state.stockTab);
  const list = searchProducts($('st-q').value, state.products.filter(tab.test));
  const shown = list;
  $('st-list').innerHTML = (list.length
    ? `<span class="small muted">${list.length} sản phẩm · có thể bán = Trên 1 + Trên 2 + Dưới</span>`
      + shown.map((p) => `<button class="card stock-item" data-code="${esc(p.code)}">
          <span class="stock-top"><span><strong>${esc(nice(p.name))}</strong><span class="mono">${esc(p.code)}</span></span><span class="badge ${statusClass(p.status)}">${esc(p.status || '—')}</span></span>
          <span class="stock-bottom"><span>Trên 1 ${fmt(p.stock['Kho trên 1'])} · Trên 2 ${fmt(p.stock['Kho trên 2'])} · Dưới ${fmt(p.stock['Kho dưới'])} · Mẫu ${fmt(p.stock['Kho mẫu'])} · SX ${fmt(p.stock[KHO_SX])}</span><span><b>${fmt(p.sellable)}</b> ${esc(p.unit)}</span></span>
        </button>`).join('')
      + (list.length > shown.length ? `<p class="more">Còn ${list.length - shown.length} mã nữa, gõ tên hoặc mã để tìm.</p>` : '')
    : state.stockTab === 'low' && !$('st-q').value
      ? '<p class="more">Chưa có mã nào dưới mức tối thiểu. Điền cột "Tồn tối thiểu" ở tab Sản phẩm để app cảnh báo.</p>'
      : '<p class="more">Không thấy sản phẩm nào khớp.</p>');
}

$('st-tabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-tab]');
  if (!b) return;
  state.stockTab = b.dataset.tab;
  renderStock();
});
$('st-q').addEventListener('input', renderStockList);
$('st-list').addEventListener('click', (e) => {
  const b = e.target.closest('[data-code]');
  if (!b) return;
  const p = state.byCode.get(b.dataset.code.toLowerCase());
  if (p) { state.scanMode = ''; productSheet(p); }
});
$('st-refresh').addEventListener('click', async () => {
  try {
    await loadAll();
    renderStock();
    toast('Đã cập nhật tồn kho.');
  } catch (err) {
    toast(err.message, true);
  }
});

// ───────────────────────── Kiểm kê ─────────────────────────

// Khu sản xuất không có khối trong tab Kiểm kê.
const kiemkeKhos = () => allowedKhos().filter((k) => k !== KHO_SX);

async function loadKiemke(kho) {
  const khos = kiemkeKhos();
  state.kk.kho = kho || (khos.includes(state.kk.kho) ? state.kk.kho : khos[0]);
  renderKiemkeTabs();
  $('kk-new').hidden = !isAdmin();
  if (!state.kk.data || state.kk.data.kho !== state.kk.kho || kho) {
    $('kk-list').innerHTML = '<p class="more">Đang tải…</p>';
    $('kk-sum').innerHTML = '';
    try {
      state.kk.data = await api('kiemkeGet', { kho: state.kk.kho }, { quiet: true });
    } catch (err) {
      $('kk-list').innerHTML = `<p class="alert">${esc(err.message)}</p>`;
      return;
    }
  }
  renderKiemke();
}

function renderKiemkeTabs() {
  $('kk-khos').innerHTML = kiemkeKhos().map((k) => `<button role="tab" aria-selected="${k === state.kk.kho}" data-kk="${esc(k)}">${KHO_SHORT[k]}</button>`).join('');
}

function renderKiemke() {
  const d = state.kk.data;
  if (!d) return;
  const counted = d.items.filter((i) => i.counted != null);
  const lech = counted.filter((i) => i.diff != null && i.diff !== 0).length;
  const pct = d.items.length ? Math.round((counted.length / d.items.length) * 100) : 0;
  $('kk-date').textContent = d.date ? 'Kỳ ' + d.date.slice(0, 5) : '';
  $('kk-sum').innerHTML = `
    <div class="row-between"><span><b>${esc(d.kho)}</b>: đã đếm ${counted.length}/${d.items.length} mã</span><span class="small" style="color:var(--red);font-weight:600">${lech} mã lệch</span></div>
    <span class="meter" style="height:8px"><i style="width:${pct}%;background:var(--purple)"></i></span>
    <span class="small muted">${d.date ? 'Ngày kiểm kỳ này: ' + esc(d.date) : 'Kỳ này chưa bắt đầu (lần đếm đầu sẽ lấy ngày hôm nay)'}${d.prevDate ? ' · Kỳ trước: ' + esc(d.prevDate) : ''}</span>`;
  renderKiemkeList();
}

function renderKiemkeList() {
  const d = state.kk.data;
  if (!d) return;
  const q = $('kk-q').value;
  const pool = q ? searchProducts(q, d.items) : d.items.filter((i) => i.counted != null);
  const shown = pool.slice(0, LIST_LIMIT);
  const diffCell = (i) => {
    if (i.counted == null) return '<span class="d-none">chưa đếm</span>';
    if (i.diff == null || i.diff === 0) return '<b class="d-zero">0</b>';
    return `<b class="${i.diff < 0 ? 'd-minus' : 'd-plus'}">${i.diff > 0 ? '+' : '−'}${fmt(Math.abs(i.diff))}</b>`;
  };
  $('kk-list').innerHTML = shown.length
    ? `<div class="kk-row kk-head"><span>Sản phẩm</span><span class="num">Sổ sách</span><span class="num">Đếm</span><span class="num">Lệch</span></div>`
      + shown.map((i) => `<button class="card kk-row" data-code="${esc(i.code)}">
          <span><strong class="small" style="display:block;line-height:1.3">${esc(nice(i.name))}</strong><span class="mono">${esc(i.code)}</span></span>
          <span class="num muted">${fmt(i.counted != null && i.diff != null ? i.counted - i.diff : i.stock)}</span>
          <span class="num"><b>${i.counted != null ? fmt(i.counted) : '—'}</b></span>
          <span class="num">${diffCell(i)}</span>
        </button>`).join('')
      + (pool.length > shown.length ? `<p class="more">Còn ${pool.length - shown.length} mã, gõ để tìm.</p>` : '')
    : `<p class="more">${q ? 'Không thấy sản phẩm nào khớp.' : 'Chưa đếm mã nào. Bấm "Quét để đếm" hoặc gõ tên để tìm.'}</p>`;
}

$('kk-khos').addEventListener('click', (e) => {
  const b = e.target.closest('[data-kk]');
  if (b && b.dataset.kk !== state.kk.kho) loadKiemke(b.dataset.kk);
});
$('kk-q').addEventListener('input', renderKiemkeList);
$('kk-list').addEventListener('click', (e) => {
  const b = e.target.closest('[data-code]');
  if (!b) return;
  const p = state.byCode.get(b.dataset.code.toLowerCase());
  if (p) countSheet(p, { fromScan: false });
});

function countSheet(p, { fromScan }) {
  const kho = state.kk.kho;
  if (!kho) { toast('Chọn kho kiểm kê trước.', true); return; }
  const item = state.kk.data && state.kk.data.items.find((i) => i.code === p.code);
  const prev = item && item.counted != null ? item.counted : '';
  openSheet(`
    <form class="stack-sm">
      <h2 id="sheet-title">${esc(nice(p.name))}</h2>
      <span class="mono">${esc(p.code)} · ${esc(kho)}</span>
      <div class="row-between small"><span class="muted">Tồn sổ sách ${esc(kho)}</span><b>${fmt(p.stock[kho])} ${esc(p.unit)}</b></div>
      <div class="field">
        <label for="kk-count">Số đếm thực tế (${esc(p.unit)})</label>
        <input id="kk-count" inputmode="decimal" autocomplete="off" value="${prev !== '' ? fmt(prev) : ''}" autofocus>
      </div>
      <p class="alert" id="kk-err" role="alert" hidden></p>
      <div class="grid2">
        <button type="button" class="btn btn-ghost" data-act="close">${fromScan ? 'Xong' : 'Huỷ'}</button>
        <button type="submit" class="btn btn-kk">${fromScan ? 'Lưu, quét tiếp' : 'Lưu số đếm'}</button>
      </div>
    </form>
  `, {
    actions: {
      close: () => { if (fromScan) { closeSheet({ silent: true }); goBack(); } else closeSheet(); },
      submit: async () => {
        const n = parseQty($('kk-count').value);
        if ($('kk-count').value.trim() === '' || Number.isNaN(n) || n < 0) {
          showError('kk-err', 'Nhập số đếm (ghi 0 nếu không còn).');
          return;
        }
        try {
          const r = await api('kiemkeCount', { kho, code: p.code, count: n, clientId: uuid() });
          if (item) Object.assign(item, { counted: r.counted, diff: r.diff });
          if (state.kk.data) state.kk.data.date = r.date;
          const d = r.diff;
          toast(`${r.pending ? 'Đã gửi ' + r.so + ' chờ duyệt:' : 'Đã lưu'} ${fmt(n)} · ${d == null || d === 0 ? 'khớp sổ sách' : (d > 0 ? 'thừa ' : 'thiếu ') + fmt(Math.abs(d))}`);
          closeSheet({ silent: true });
          api('products', {}, { quiet: true }).then(setProducts).catch(() => {});
          if (!fromScan) renderKiemke();
        } catch (err) {
          showError('kk-err', err.message);
        }
      },
    },
    onClose: () => { if (state.current === 'kiemke') renderKiemke(); },
  });
}

$('kk-new').addEventListener('click', () => {
  const kho = state.kk.kho;
  openSheet(`
    <h2 id="sheet-title">Bắt đầu kỳ kiểm kê mới?</h2>
    <p style="margin:0">${esc(kho)}: số đếm kỳ này sẽ chuyển sang cột "Kỳ trước", cột "Kỳ này" được xoá trắng và đặt ngày hôm nay. Lịch sử từng lần đếm vẫn còn ở tab "Lịch sử kiểm kê".</p>
    <div class="grid2">
      <button class="btn btn-ghost" data-act="close">Huỷ</button>
      <button class="btn btn-kk" data-act="ok">Bắt đầu</button>
    </div>
  `, {
    actions: {
      close: () => closeSheet(),
      ok: async () => {
        try {
          state.kk.data = await api('kiemkeNewPeriod', { kho });
          closeSheet({ silent: true });
          renderKiemke();
          const r = state.kk.data;
          if (r.pdfError) toast(r.pdfError, true);
          else toast(r.pdf ? 'Đã sang kỳ mới. Biên bản kiểm kê đã lưu vào Drive.' : 'Đã sang kỳ kiểm kê mới.');
        } catch (err) {
          toast(err.message, true);
        }
      },
    },
  });
});

// ───────────────────────── Tài khoản ─────────────────────────

async function renderAccount() {
  const u = state.user;
  const name = u.name || u.username;
  $('ac-me').innerHTML = `<span class="avatar" style="display:flex;align-items:center;justify-content:center">${esc(name.slice(0, 1).toUpperCase())}</span>
    <span class="grow"><strong>${esc(name)}</strong> <span class="muted">· ${esc(u.username)}</span><br><span class="small muted">${esc(u.role)} · ${u.khos.length === KHO.length ? 'mọi kho' : esc(u.khos.join(', '))}</span></span>`;
  // Che do ERP: tai khoan quan ly tren ERP (Nguoi dung), khong quan ly trong app
  const manage = isAdmin() && !CFG.ERP;
  $('ac-add').hidden = !manage;
  $('ac-admin').hidden = !manage;
  if (manage) await loadUsers();
}

let users = [];
async function loadUsers() {
  try {
    users = await api('usersList', {}, { quiet: true });
  } catch (err) {
    $('ac-users').innerHTML = `<p class="alert">${esc(err.message)}</p>`;
    return;
  }
  $('ac-count').textContent = `TÀI KHOẢN (${users.length})`;
  $('ac-users').innerHTML = users.map((x) => `<div class="card user-row${x.active ? '' : ' off'}">
      <span class="avatar" style="display:flex;align-items:center;justify-content:center">${esc((x.name || x.username).slice(0, 1).toUpperCase())}</span>
      <span class="grow"><strong class="small">${esc(x.name)}</strong> <span class="small muted">· ${esc(x.username)}</span><br>
        <span class="small muted">${x.active ? esc(x.role) : 'Đã khoá'} · ${x.khos.length === KHO.length ? 'mọi kho' : esc(x.khos.join(', '))}</span></span>
      <button class="btn btn-ghost btn-sm" data-user="${esc(x.username)}">Sửa</button>
    </div>`).join('');
}

$('ac-users').addEventListener('click', (e) => {
  const b = e.target.closest('[data-user]');
  if (!b) return;
  const x = users.find((u) => u.username === b.dataset.user);
  if (x) userSheet(x);
});

$('ac-logout').addEventListener('click', () => logout(false));
$('ac-add').addEventListener('click', () => userSheet(null));

function userForm(x) {
  const khos = x ? x.khos : KHO;
  return `
    <div class="grid2">
      <div class="field"><label for="u-name">Họ tên</label><input id="u-name" value="${esc(x ? x.name : '')}" autocomplete="off" ${x ? '' : 'autofocus'}></div>
      <div class="field"><label for="u-login">Tên đăng nhập</label><input id="u-login" value="${esc(x ? x.username : '')}" autocapitalize="none" spellcheck="false" autocomplete="off" placeholder="vd: an.kho" ${x ? 'disabled' : ''}></div>
    </div>
    <div class="field"><label for="u-role">Quyền</label>
      <select id="u-role"><option${!x || x.role === STAFF ? ' selected' : ''}>${STAFF}</option><option${x && x.role === ADMIN ? ' selected' : ''}>${ADMIN}</option></select>
    </div>
    <fieldset style="border:0;padding:0;margin:0" class="stack-sm">
      <legend class="label" style="margin-bottom:6px">Được làm ở kho</legend>
      <div class="checks">${KHO.map((k) => `<label class="check"><input type="checkbox" name="u-kho" value="${esc(k)}"${khos.includes(k) ? ' checked' : ''}> ${esc(k)}</label>`).join('')}</div>
    </fieldset>
    <p class="alert" id="u-err" role="alert" hidden></p>`;
}

function readUserForm() {
  return {
    name: $('u-name').value.trim(),
    username: $('u-login').value.trim().toLowerCase(),
    role: $('u-role').value,
    khos: Array.from(document.querySelectorAll('input[name="u-kho"]:checked')).map((i) => i.value),
  };
}

function tempPasswordSheet(username, pw, title) {
  openSheet(`
    <h2 id="sheet-title">${esc(title)}</h2>
    <div class="temp-pw">Tên đăng nhập: <b style="font-size:18px">${esc(username)}</b><br>Mật khẩu tạm:<b>${esc(pw)}</b></div>
    <p class="small muted" style="margin:0">Đưa mật khẩu này cho nhân viên. Lần đăng nhập đầu, app sẽ bắt đổi mật khẩu riêng. Mật khẩu tạm không hiện lại lần nữa.</p>
    <button class="btn btn-primary btn-lg" data-act="close">Đã ghi lại</button>
  `, { actions: { close: () => closeSheet() }, onClose: loadUsers });
}

function userSheet(x) {
  const me = x && x.username === state.user.username;
  openSheet(`
    <form class="stack-sm">
      <h2 id="sheet-title">${x ? 'Sửa tài khoản' : 'Thêm nhân viên'}</h2>
      ${userForm(x)}
      ${x ? '' : '<p class="small muted" style="margin:0">App tự tạo mật khẩu tạm. Nhân viên đổi mật khẩu ở lần đăng nhập đầu.</p>'}
      <div class="grid2">
        <button type="button" class="btn btn-ghost" data-act="close">Huỷ</button>
        <button type="submit" class="btn btn-primary">${x ? 'Lưu' : 'Tạo tài khoản'}</button>
      </div>
      ${x ? `<div class="grid2">
        <button type="button" class="btn btn-ghost" data-act="reset">Đặt lại mật khẩu</button>
        ${me ? '' : `<button type="button" class="btn btn-ghost danger" data-act="toggle">${x.active ? 'Khoá tài khoản' : 'Mở khoá'}</button>`}
      </div>` : ''}
    </form>
  `, {
    actions: {
      close: () => closeSheet(),
      submit: async () => {
        const v = readUserForm();
        if (!v.khos.length) { showError('u-err', 'Chọn ít nhất một kho.'); return; }
        try {
          if (x) {
            await api('userUpdate', { username: x.username, name: v.name, role: v.role, khos: v.khos });
            closeSheet();
            toast('Đã lưu tài khoản.');
          } else {
            const r = await api('userCreate', v);
            tempPasswordSheet(r.username, r.tempPassword, 'Đã tạo tài khoản');
          }
        } catch (err) {
          showError('u-err', err.message);
        }
      },
      reset: async () => {
        try {
          const r = await api('userResetPassword', { username: x.username });
          tempPasswordSheet(r.username, r.tempPassword, 'Đã đặt lại mật khẩu');
        } catch (err) {
          showError('u-err', err.message);
        }
      },
      toggle: async () => {
        try {
          await api('userUpdate', { username: x.username, active: !x.active });
          closeSheet();
          toast(x.active ? 'Đã khoá tài khoản.' : 'Đã mở khoá tài khoản.');
        } catch (err) {
          showError('u-err', err.message);
        }
      },
    },
    onClose: loadUsers,
  });
}

// ───────────────────────── Sản xuất (định mức BOM) ─────────────────────────

const bomOf = (code) => state.boms.find((b) => b.code.toLowerCase() === String(code).toLowerCase());
const round6 = (x) => Math.round(x * 1e6) / 1e6;

function renderSanxuat() {
  $('sx-add').hidden = !isAdmin();
  renderSanxuatList();
}

function renderSanxuatList() {
  const withBom = state.boms.map((b) => state.byCode.get(b.code.toLowerCase())).filter(Boolean);
  const list = searchProducts($('sx-q').value, withBom);
  $('sx-list').innerHTML = list.length
    ? list.map((p) => {
      const b = bomOf(p.code);
      return `<button class="card product" data-code="${esc(p.code)}">${productCard(p)}<span class="small muted">${b.lines.length} nguyên liệu</span></button>`;
    }).join('')
    : `<p class="more">${state.boms.length ? 'Không có thành phẩm nào khớp.' : 'Chưa có định mức nào.' + (isAdmin() ? ' Bấm "+ Định mức" để tạo.' : ' Nhờ quản lý tạo định mức.')}</p>`;
}

$('sx-q').addEventListener('input', renderSanxuatList);
$('sx-list').addEventListener('click', (e) => {
  const b = e.target.closest('[data-code]');
  const p = b && state.byCode.get(b.dataset.code.toLowerCase());
  if (p) produceSheet(p);
});
$('sx-add').addEventListener('click', () => {
  pickSheet('Chọn thành phẩm cần lập định mức', () => true, (p) => {
    const old = bomOf(p.code);
    bomEditSheet(p, old ? old.lines : []);
  });
});

// Bảng chọn một sản phẩm bằng cách gõ tìm.
function pickSheet(title, filter, onPick, onBack) {
  openSheet(`<h2 id="sheet-title">${esc(title)}</h2>
    <div class="search"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg>
    <input id="pk-q" placeholder="Gõ mã hoặc tên" autocomplete="off" spellcheck="false" autofocus></div>
    <div class="stack-sm" id="pk-list"></div>
    ${onBack ? '<button class="btn btn-ghost" data-act="back">Quay lại</button>' : ''}`, {
    actions: {
      pick: (btn) => { const p = state.byCode.get(btn.dataset.code.toLowerCase()); if (p) onPick(p); },
      back: () => onBack && onBack(),
    },
  });
  const draw = () => {
    const q = $('pk-q').value;
    const res = searchProducts(q, state.products.filter(filter)).slice(0, 30);
    $('pk-list').innerHTML = !q.trim() ? '<p class="more">Gõ để tìm.</p>'
      : res.length ? res.map((p) => `<button class="card product" data-act="pick" data-code="${esc(p.code)}">${productCard(p)}</button>`).join('')
        : '<p class="more">Không thấy mã nào.</p>';
  };
  $('pk-q').addEventListener('input', draw);
  draw();
}

// Báo đã làm ra N thành phẩm: trừ nguyên liệu theo định mức khỏi Khu sản xuất.
function produceSheet(p) {
  const b = bomOf(p.code);
  const khos = allowedKhos();
  if (!b) return;
  if (!khos.includes(KHO_SX)) { toast('Tài khoản của bạn chưa được làm ở Khu sản xuất.', true); return; }
  const last = store.get('kho.last.sx');
  const s = { qty: 0, out: khos.includes(last) ? last : khos.includes('Kho dưới') ? 'Kho dưới' : khos[0], note: '', clientId: uuid() };
  const need = () => b.lines.map((l) => {
    const m = state.byCode.get(l.code.toLowerCase());
    const q = round6(l.qty * (s.qty > 0 ? s.qty : 0));
    const have = m ? m.stock[KHO_SX] : 0;
    return { l, m, q, have, short: !m || have < q };
  });
  const body = () => {
    const n = need();
    const bad = s.qty > 0 && n.some((x) => x.short);
    $('sx-lines').innerHTML = n.map((x) => `<div class="bom-line${s.qty > 0 && x.short ? ' short' : ''}">
        <span class="grow">${esc(x.m ? nice(x.m.name) : x.l.code)}<br><span class="mono">${esc(x.l.code)}</span></span>
        <span class="num"><b>${s.qty > 0 ? fmt(x.q) : fmt(x.l.qty) + ' / cái'}</b> ${esc(x.m ? x.m.unit : '')}<br><small>Khu SX còn ${fmt(x.have)}</small></span>
      </div>`).join('');
    showError('sx-over', bad ? 'Khu sản xuất chưa đủ nguyên liệu (dòng đỏ). Chuyển thêm nguyên liệu vào Khu sản xuất trước.' : '');
    $('sx-go').disabled = !(s.qty > 0) || bad;
    $('sx-after').innerHTML = s.qty > 0 && !bad ? `${esc(s.out)} sau khi nhập: <b>${fmt((state.byCode.get(p.code.toLowerCase()) || p).stock[s.out] + s.qty)}</b> ${esc(p.unit)}` : '';
  };
  const outs = () => khos.map((k) => `<button type="button" class="chip" role="radio" aria-checked="${s.out === k}" data-act="out" data-kho="${esc(k)}">${esc(k)}<small>có ${fmt(p.stock[k])}</small></button>`).join('');
  openSheet(`<div class="sx">
    <h2 id="sheet-title">Báo sản xuất</h2>
    <div class="card product">${productCard(p)}</div>
    <div class="field"><label for="sx-qty">Số lượng làm ra (${esc(p.unit)})</label><input id="sx-qty" inputmode="decimal" autocomplete="off" autofocus></div>
    <span class="label">Thành phẩm nhập vào kho</span>
    <div class="chips" id="sx-out" role="radiogroup">${outs()}</div>
    <span class="label">Nguyên liệu sẽ trừ khỏi Khu sản xuất</span>
    <div class="card list" id="sx-lines"></div>
    <p class="alert" id="sx-over" role="alert" hidden></p>
    <div class="field"><label for="sx-note">Ghi chú</label><input id="sx-note" placeholder="Không bắt buộc" autocomplete="off"></div>
    <p class="alert" id="sx-err" role="alert" hidden></p>
    <span class="muted small center" id="sx-after"></span>
    <button class="btn btn-primary btn-lg" id="sx-go" data-act="go" disabled>Ghi sản xuất</button>
    ${isAdmin() ? '<button class="btn btn-ghost" data-act="edit">Sửa định mức</button>' : ''}
  </div>`, {
    actions: {
      out: (btn) => { s.out = btn.dataset.kho; $('sx-out').innerHTML = outs(); body(); },
      edit: () => bomEditSheet(p, b.lines),
      go: async () => {
        showError('sx-err', '');
        try {
          const r = await api('sanxuat', { code: p.code, qty: s.qty, out: s.out, note: s.note, clientId: s.clientId });
          updateProduct(r.product);
          r.used.forEach((u) => updateProduct(u.product));
          store.set('kho.last.sx', s.out);
          refreshHistory();
          openSheet(`<span class="done-ic" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>
            <h2 id="sheet-title" class="center">Đã làm ra ${fmt(r.qty)} ${esc(p.unit)}</h2>
            <p class="center muted" style="margin:0">${esc(nice(p.name))}<br>Nhập vào ${esc(r.out)} · lệnh ${esc(r.so)}</p>
            <div class="card list">${r.used.map((u) => `<div class="bom-line"><span class="grow">${esc(nice(u.name))}</span><span class="num">−${fmt(u.qty)} ${esc(u.unit)}</span></div>`).join('')}</div>
            ${sxErpLine(r.erp)}
            ${pdfLine(r)}
            <button class="btn btn-primary" data-act="close">Xong</button>`, { actions: { close: () => closeSheet() } });
        } catch (err) {
          showError('sx-err', err.message);
        }
      },
    },
  });
  $('sx-qty').addEventListener('input', () => { s.qty = parseQty($('sx-qty').value); if (Number.isNaN(s.qty)) s.qty = 0; body(); });
  $('sx-note').addEventListener('input', () => { s.note = $('sx-note').value; });
  body();
}

// Quản lý sửa định mức: mỗi dòng = 1 nguyên liệu và số lượng cho 1 thành phẩm.
function bomEditSheet(p, lines) {
  const ed = lines.map((l) => ({ code: l.code, qty: l.qty }));
  const render = () => {
    openSheet(`<div class="sx">
      <h2 id="sheet-title">Định mức</h2>
      <div class="card product">${productCard(p)}</div>
      <span class="label">Để làm 1 ${esc(p.unit)} cần</span>
      <div class="stack-sm">${ed.length ? ed.map((l, i) => {
        const m = state.byCode.get(l.code.toLowerCase());
        return `<div class="card bom-edit"><span class="grow">${esc(m ? nice(m.name) : l.code)}<br><span class="mono">${esc(l.code)}</span></span>
          <input data-i="${i}" inputmode="decimal" value="${l.qty ? esc(String(l.qty).replace('.', ',')) : ''}" aria-label="Số lượng ${esc(l.code)}"><span class="small muted">${esc(m ? m.unit : '')}</span>
          <button class="icon-btn" data-act="del" data-i="${i}" aria-label="Xoá dòng"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>`;
      }).join('') : '<p class="more">Chưa có nguyên liệu nào.</p>'}</div>
      <button class="btn btn-ghost" data-act="add">+ Thêm nguyên liệu</button>
      <p class="alert" id="be-err" role="alert" hidden></p>
      <button class="btn btn-primary btn-lg" data-act="save">${ed.length ? 'Lưu định mức' : 'Xoá định mức'}</button>
    </div>`, {
      actions: {
        del: (btn) => { ed.splice(Number(btn.dataset.i), 1); render(); },
        add: () => pickSheet('Chọn nguyên liệu', (x) => x.code.toLowerCase() !== p.code.toLowerCase() && !ed.some((l) => l.code.toLowerCase() === x.code.toLowerCase()),
          (x) => { ed.push({ code: x.code, qty: 0 }); render(); }, render),
        save: async () => {
          showError('be-err', '');
          const bad = ed.find((l) => !(l.qty > 0));
          if (bad) { showError('be-err', `Nhập số lượng cho ${bad.code}.`); return; }
          try {
            const r = await api('bomSave', { code: p.code, lines: ed });
            state.boms = state.boms.filter((b) => b.code.toLowerCase() !== p.code.toLowerCase());
            if (r.lines.length) state.boms.push({ code: p.code, lines: r.lines });
            closeSheet();
            renderSanxuatList();
            toast(r.lines.length ? 'Đã lưu định mức.' : 'Đã xoá định mức.');
          } catch (err) {
            showError('be-err', err.message);
          }
        },
      },
    });
    $('sheet-body').querySelectorAll('input[data-i]').forEach((inp) => inp.addEventListener('input', () => {
      const v = parseQty(inp.value);
      ed[Number(inp.dataset.i)].qty = Number.isNaN(v) ? 0 : v;
    }));
  };
  render();
}

// ───────────────────────── In tem mã vạch (máy in tem nhiệt) ─────────────────────────
// Vẽ Code 128 (bộ B) ngay trên máy, mỗi tem là 1 trang đúng khổ cuộn. Trên tem: vạch + mã SP.

const C128 = ['212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112'];
const C128_QUIET = 10;

// Độ rộng các vạch/khoảng trắng (đơn vị module), bắt đầu bằng vạch. null nếu có ký tự ngoài ASCII 32–126.
function code128(text) {
  const vals = [104];
  for (const ch of String(text)) {
    const c = ch.charCodeAt(0);
    if (c < 32 || c > 126) return null;
    vals.push(c - 32);
  }
  vals.push(vals.reduce((sum, v, i) => sum + v * (i || 1), 0) % 103, 106);
  return vals.map((v) => C128[v]).join('').split('').map(Number);
}

const TEM_SIZES = ['50x30', '40x30', '50x25', '40x25', '35x25', '30x20'];
const TEM_DEF = { size: '50x30', dpi: 203 };
const tem = { queue: [] };
function temCfg() {
  try { return Object.assign({}, TEM_DEF, JSON.parse(store.get('kho.tem') || '{}')); } catch (e) { return Object.assign({}, TEM_DEF); }
}

// Một tem: SVG vạch có độ rộng module = số nguyên chấm in (tránh vạch méo trên máy nhiệt).
function temSvg(code, cfg) {
  const bars = code128(code);
  if (!bars) return { err: 'Mã có ký tự không in được (dấu tiếng Việt?).' };
  const [w, h] = cfg.size.split('x').map(Number);
  const dot = 25.4 / cfg.dpi;
  const mods = bars.reduce((a, b) => a + b, 0) + C128_QUIET * 2;
  const k = Math.floor((w - 2) / (mods * dot));
  const mod = Math.min(Math.max(1, k), 4) * dot; // tối đa 4 chấm/module cho mã ngắn
  let x = C128_QUIET;
  let rects = '';
  bars.forEach((b, i) => {
    if (i % 2 === 0) rects += `<rect x="${x}" y="0" width="${b}" height="1"/>`;
    x += b;
  });
  const bw = mods * mod;
  const barH = Math.max(8, h - 11);
  return {
    tooWide: k < 1,
    html: `<div class="tem" style="width:${w}mm;height:${h}mm">
      <svg class="tem-bar" viewBox="0 0 ${mods} 1" preserveAspectRatio="none" shape-rendering="crispEdges"
        style="width:${bw.toFixed(3)}mm;height:${barH}mm" aria-label="Mã vạch ${esc(code)}">${rects}</svg>
      <span class="tem-code" style="font-size:${code.length > 18 ? 2.6 : 3.2}mm">${esc(code)}</span>
    </div>`,
  };
}

function renderTem() {
  const cfg = temCfg();
  $('tem-size').innerHTML = TEM_SIZES.map((s) => `<option value="${s}"${s === cfg.size ? ' selected' : ''}>${s.replace('x', ' × ')} mm</option>`).join('');
  $('tem-dpi').value = String(cfg.dpi);
  drawTemQueue();
}

function drawTemQueue() {
  const cfg = temCfg();
  const q = tem.queue;
  const total = q.reduce((a, it) => a + it.qty, 0);
  const first = q.length ? temSvg(q[0].code, cfg) : null;
  $('tem-prev').innerHTML = first ? (first.err ? `<p class="alert">${esc(first.err)}</p>` : first.html)
    : '<p class="more">Chưa có mã nào. Bấm "+ Thêm mã".</p>';
  $('tem-list').innerHTML = q.map((it, i) => {
    const p = state.byCode.get(it.code.toLowerCase());
    const t = temSvg(it.code, cfg);
    const warn = t.err || (t.tooWide ? 'Mã quá dài cho khổ tem này, chọn khổ rộng hơn.' : '');
    return `<div class="tem-row">
      <span class="grow"><strong>${esc(p ? nice(p.name) : it.code)}</strong><span class="mono">${esc(it.code)}</span>
        ${warn ? `<span class="small" style="color:var(--red)">${esc(warn)}</span>` : ''}</span>
      <input type="number" inputmode="numeric" min="1" max="500" value="${it.qty}" data-i="${i}" aria-label="Số tem">
      <button class="icon-btn" data-del="${i}" aria-label="Bỏ mã này"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
    </div>`;
  }).join('');
  $('tem-list').hidden = !q.length;
  $('tem-print').disabled = !total;
  $('tem-print').textContent = total ? `In ${fmt(total)} tem` : 'In tem';
}

function temAdd(p) {
  const it = tem.queue.find((x) => x.code === p.code);
  if (it) it.qty += 1;
  else tem.queue.push({ code: p.code, qty: 1 });
  drawTemQueue();
}

function saveTemCfg() {
  store.set('kho.tem', JSON.stringify({ size: $('tem-size').value, dpi: Number($('tem-dpi').value) }));
  drawTemQueue();
}
$('tem-size').addEventListener('change', saveTemCfg);
$('tem-dpi').addEventListener('change', saveTemCfg);
$('tem-add').addEventListener('click', () => {
  pickSheet('Chọn mã cần in tem', () => true, (p) => { closeSheet(); temAdd(p); });
});
$('tem-list').addEventListener('input', (e) => {
  const i = e.target.dataset.i;
  if (i == null) return;
  const n = Math.round(Number(e.target.value));
  tem.queue[i].qty = Math.min(500, Math.max(1, isFinite(n) ? n : 1));
  $('tem-print').textContent = `In ${fmt(tem.queue.reduce((a, it) => a + it.qty, 0))} tem`;
});
$('tem-list').addEventListener('change', drawTemQueue);
$('tem-list').addEventListener('click', (e) => {
  const b = e.target.closest('[data-del]');
  if (!b) return;
  tem.queue.splice(Number(b.dataset.del), 1);
  drawTemQueue();
});
$('tem-print').addEventListener('click', () => {
  const cfg = temCfg();
  const [w, h] = cfg.size.split('x');
  const out = [];
  for (const it of tem.queue) {
    const t = temSvg(it.code, cfg);
    if (t.err || t.tooWide) { toast(`${it.code}: ${t.err || 'mã quá dài cho khổ tem này.'}`, true); return; }
    for (let n = 0; n < it.qty; n++) out.push(t.html);
  }
  $('tem-page').textContent = `@page { size: ${w}mm ${h}mm; margin: 0; }`;
  $('print-area').innerHTML = out.join('');
  window.print();
});
window.addEventListener('afterprint', () => { $('print-area').innerHTML = ''; });

// ───────────────────────── Xuất theo ảnh phiếu ECOUNT ─────────────────────────
// Máy chủ đọc mã bằng OCR; thủ kho nhập số lượng theo phiếu, kiểm tra rồi mới bấm trừ kho.

const PHIEU_MAX_SIDE = 2000;
const PHIEU_MAX_B64 = 2600000;
const phieuKhos = () => allowedKhos().filter((k) => k !== KHO_MAU);

function photoToBase64(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const scale = Math.min(1, PHIEU_MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * scale);
      c.height = Math.round(img.naturalHeight * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      let q = 0.85;
      let data = c.toDataURL('image/jpeg', q).split(',')[1];
      while (data.length > PHIEU_MAX_B64 && q > 0.4) {
        q -= 0.15;
        data = c.toDataURL('image/jpeg', q).split(',')[1];
      }
      resolve(data);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Không mở được ảnh này. Chụp lại giúp mình.')); };
    img.src = url;
  });
}

function phieuIntro(error, reading) {
  $('ph-foot').hidden = true;
  $('ph-main').innerHTML = reading
    ? '<div class="stack-sm center"><span class="spinner" aria-hidden="true"></span><p class="muted">Đang đọc phiếu, chờ vài giây…</p></div>'
    : `${error ? `<p class="alert" role="alert">${esc(error)}</p>` : ''}
      <p class="muted" style="margin:0">Đặt phiếu phẳng, đủ sáng, chụp thẳng và đủ cột Mã mặt hàng. App đọc mã, bạn nhập số lượng theo phiếu rồi mới trừ kho.</p>
      <button class="btn btn-primary btn-lg" id="ph-shoot">Chụp phiếu</button>
      <button class="btn btn-ghost" id="ph-choose">Chọn ảnh có sẵn</button>`;
}

function renderPhieu() {
  if (state.phieu) drawPhieu();
  else phieuIntro();
}

async function readPhieu(file) {
  if (!file) return;
  phieuIntro('', true);
  try {
    const image = await photoToBase64(file);
    const r = await api('docPhieu', { image }, { quiet: true });
    const khos = phieuKhos();
    state.phieu = {
      so: r.so,
      khach: r.khach,
      dup: r.dup,
      repeat: false,
      kho: khos.includes('Kho dưới') ? 'Kho dưới' : khos[0] || null, // kho tổng
      lines: r.lines.map((l) => ({ ...l, sl: 0, qty: 0, note: '', oddOk: null })),
      clientId: uuid(),
    };
    if (state.current === 'phieu') drawPhieu();
  } catch (err) {
    state.phieu = null;
    if (state.current === 'phieu') phieuIntro(err.message);
    else toast(err.message, true);
  }
}

// Tổng số cần trừ theo mã: hai dòng cùng mã trên phiếu phải cộng lại khi so tồn.
function phieuNeed(ph) {
  const need = new Map();
  ph.lines.forEach((l) => {
    if (l.code) need.set(l.code.toLowerCase(), (need.get(l.code.toLowerCase()) || 0) + (l.qty || 0));
  });
  return need;
}

// Trạng thái một dòng theo số lượng đang nhập.
function phieuLineState(ph, l, need) {
  const p = l.code && state.byCode.get(l.code.toLowerCase());
  const short = !!(p && ph.kho && need.get(l.code.toLowerCase()) > p.stock[ph.kho]);
  const odd = l.factor > 1 && l.sl > 0 && !Number.isInteger(l.qty) && l.oddOk !== l.sl;
  const msg = [
    short ? `${ph.kho} chỉ còn ${fmt(p.stock[ph.kho])} ${p.unit}.` : '',
    odd ? `${fmt(l.sl)} ${l.srcUnit} = ${fmt(l.qty)} ${l.unit}, không chia hết.` : '',
    l.msg,
  ].filter(Boolean).join(' ');
  const cls = l.status === 'none' || short ? ' bad' : l.status === 'check' || odd ? ' warn' : '';
  const stock = p && ph.kho ? `${KHO_SHORT[ph.kho]} còn ${fmt(p.stock[ph.kho])} ${p.unit}` : '';
  const hint = [l.factor > 1 && l.sl > 0 ? `= ${fmt(l.qty)} ${l.unit}` : '', stock].filter(Boolean).join(' · ');
  return { p, short, odd, msg, cls, hint, ready: !!l.code && l.qty > 0 && l.status === 'ok' && !short && !odd };
}

function drawPhieu() {
  const ph = state.phieu;
  const lines = ph.lines.map((l, i) => {
    const p = l.code && state.byCode.get(l.code.toLowerCase());
    return `<div class="card ph-line" data-ph-card="${i}">
      <div class="ph-top"><span class="grow"><strong>${esc(p ? nice(p.name) : 'Chưa nhận ra mã')}</strong><br><span class="mono">${esc(p ? p.code : l.ma)}</span></span>
        <button class="icon-btn" data-ph="del" data-i="${i}" aria-label="Bỏ dòng này"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
      <p class="ph-src">Đọc từ phiếu: ${esc(l.ma)}</p>
      <p class="ph-msg" data-ph-msg="${i}"></p>
      <div class="ph-qty"><input inputmode="decimal" data-ph-qty="${i}" value="${l.sl ? esc(fmt(l.sl)) : ''}" placeholder="Số lượng" aria-label="Số lượng trên phiếu, dòng ${i + 1}" autocomplete="off"><span class="small muted">${esc(l.srcUnit || (p ? p.unit : ''))}</span></div>
      <span class="small muted" data-ph-hint="${i}"></span>
      <div class="ph-acts">
        <button class="btn btn-ghost btn-sm" data-ph="pick" data-i="${i}">Chọn mã khác</button>
        <button class="btn btn-primary btn-sm" data-ph="okline" data-i="${i}" data-ph-ok="${i}" hidden>Đã kiểm tra, đúng</button>
      </div>
    </div>`;
  }).join('');
  const dup = ph.dup
    ? `<p class="alert" role="alert">Phiếu này đã xuất ngày ${esc(ph.dup.date)} (${esc(ph.dup.who)}, ${fmt(ph.dup.lines)} dòng).${isAdmin() ? '' : ' Nhờ quản lý nếu đây là đợt giao tiếp theo.'}</p>
      ${isAdmin() ? `<label class="ph-check"><input type="checkbox" id="ph-repeat" ${ph.repeat ? 'checked' : ''}> Đây là đợt giao tiếp theo, vẫn xuất</label>` : ''}`
    : '';
  $('ph-main').innerHTML = `${dup}
    <div class="grid2">
      <div class="field span2"><label for="ph-so">Số phiếu (so lại với phiếu giấy)</label><input id="ph-so" value="${esc(ph.so)}" placeholder="vd 202611/DO/0041" autocomplete="off" spellcheck="false"><p class="ph-msg" id="ph-so-msg" hidden></p></div>
      <div class="field span2"><label for="ph-khach">Khách hàng</label><input id="ph-khach" value="${esc(ph.khach)}" autocomplete="off"></div>
    </div>
    <section class="stack-sm"><span class="label">Xuất từ kho</span>
      <div class="chips" role="radiogroup">${phieuKhos().map((k) => `<button type="button" class="chip" role="radio" aria-checked="${ph.kho === k}" data-ph="kho" data-kho="${esc(k)}">${esc(k)}</button>`).join('')}</div>
    </section>
    <section class="stack-sm"><h2>Hàng trên phiếu (${ph.lines.length} dòng)</h2>
      <p class="muted small" style="margin:0">Đếm lại số dòng so với phiếu giấy, rồi nhập số lượng đúng như trên phiếu.</p>
      ${lines || '<p class="more">Chưa có dòng nào.</p>'}
      <button class="btn btn-ghost" data-ph="add">+ Thêm mã còn thiếu</button></section>`;
  $('ph-foot').hidden = false;
  showError('ph-err', '');
  updatePhieuSave();
}

// Số phiếu bắt đầu bằng năm tháng. OCR đọc lệch số thì chống trừ trùng không bắt được, nên nhắc so lại.
function phieuSoMsg(so) {
  const m = /^(\d{4})(\d{2})\//.exec(so.trim());
  if (!m) return so.trim() ? 'Số phiếu không đúng dạng 202611/DO/0041.' : 'Nhập số phiếu.';
  const d = new Date();
  const now = d.getFullYear() * 12 + d.getMonth();
  const age = now - (Number(m[1]) * 12 + Number(m[2]) - 1);
  return age === 0 || age === 1 ? '' : `Tháng ${m[2]}/${m[1]} khác tháng hiện tại, có thể đọc sai. So lại với phiếu giấy.`;
}

// Cập nhật tại chỗ, không vẽ lại, để không mất ô đang nhập khi chuyển dòng.
function updatePhieuSave() {
  const ph = state.phieu;
  const soMsg = phieuSoMsg(ph.so);
  $('ph-so-msg').textContent = soMsg;
  $('ph-so-msg').hidden = !soMsg;
  const need = phieuNeed(ph);
  const q = (attr, i) => $('ph-main').querySelector(`[${attr}="${i}"]`);
  const states = ph.lines.map((l, i) => {
    const st = phieuLineState(ph, l, need);
    q('data-ph-card', i).className = 'card ph-line' + st.cls;
    const m = q('data-ph-msg', i);
    m.textContent = st.msg || '';
    m.hidden = !st.msg;
    q('data-ph-hint', i).textContent = st.hint;
    q('data-ph-ok', i).hidden = !((l.status === 'check') || st.odd);
    return st;
  });
  $('ph-save').disabled = !(ph.so.trim() && ph.kho && ph.lines.length && states.every((s) => s.ready)
    && (!ph.dup || (isAdmin() && ph.repeat)));
}

function phieuPick(onPick) {
  pickSheet('Chọn mã để trừ kho', () => true, (p) => {
    onPick({ code: p.code, name: p.name, unit: p.unit, srcUnit: p.unit, factor: 1, status: 'ok', msg: '', note: '', oddOk: null });
    closeSheet({ silent: true });
    drawPhieu();
  });
}

$('s-phieu').addEventListener('click', (e) => {
  if (e.target.closest('#ph-shoot')) { $('ph-cam').click(); return; }
  if (e.target.closest('#ph-choose')) { $('ph-pick').click(); return; }
  const b = e.target.closest('[data-ph]');
  const ph = state.phieu;
  if (!b || !ph) return;
  const i = Number(b.dataset.i);
  if (b.dataset.ph === 'kho') { ph.kho = b.dataset.kho; drawPhieu(); }
  if (b.dataset.ph === 'del') { ph.lines.splice(i, 1); drawPhieu(); }
  if (b.dataset.ph === 'okline') {
    const l = ph.lines[i];
    l.status = 'ok';
    l.msg = '';
    if (!Number.isInteger(l.qty)) l.oddOk = l.sl;
    updatePhieuSave();
  }
  if (b.dataset.ph === 'pick') {
    phieuPick((v) => {
      const l = ph.lines[i];
      Object.assign(l, v, { sl: 0, qty: 0 });
    });
  }
  if (b.dataset.ph === 'add') {
    phieuPick((v) => { ph.lines.push({ ma: 'Thêm tay', sl: 0, qty: 0, ...v }); });
  }
});

$('s-phieu').addEventListener('input', (e) => {
  const ph = state.phieu;
  if (!ph) return;
  if (e.target.id === 'ph-so') ph.so = e.target.value;
  if (e.target.id === 'ph-khach') ph.khach = e.target.value;
  if (e.target.id === 'ph-repeat') ph.repeat = e.target.checked;
  if (e.target.dataset.phQty != null) {
    const l = ph.lines[Number(e.target.dataset.phQty)];
    const n = parseQty(e.target.value);
    l.sl = Number.isNaN(n) ? 0 : n;
    l.qty = round6(l.sl / l.factor);
    l.note = l.factor > 1 && l.sl > 0 ? `${fmt(l.sl)} ${l.srcUnit} = ${fmt(l.qty)} ${l.unit}` : '';
  }
  updatePhieuSave();
});

['ph-cam', 'ph-pick'].forEach((id) => {
  $(id).addEventListener('change', (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    readPhieu(f);
  });
});

$('ph-again').addEventListener('click', () => {
  state.phieu = null;
  phieuIntro();
});

$('ph-save').addEventListener('click', async () => {
  const ph = state.phieu;
  if (!ph || $('ph-save').disabled) return;
  showError('ph-err', '');
  try {
    const r = await api('xuatPhieu', {
      so: ph.so.trim(),
      kho: ph.kho,
      khach: ph.khach.trim(),
      repeat: ph.repeat,
      clientId: ph.clientId,
      lines: ph.lines.map((l) => ({ code: l.code, qty: l.qty, note: l.note })),
    });
    r.products.forEach(updateProduct);
    refreshHistory();
    state.phieu = null;
    state.ds.list = null;
    openSheet(`<span class="done-ic" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>
      <h2 id="sheet-title" class="center">Đã trừ kho phiếu ${esc(r.so)}</h2>
      <p class="center muted" style="margin:0">Từ ${esc(r.kho)} · đã ghi vào tab "Xuất kho"</p>
      <div class="card list">${r.lines.map((l) => `<div class="bom-line"><span class="grow">${esc(nice(l.name))}</span><span class="num">−${fmt(l.qty)} ${esc(l.unit)}</span></div>`).join('')}</div>
      ${pdfLine(r)}
      <div class="grid2">
        <button class="btn btn-ghost" data-act="home">Về trang chủ</button>
        <button class="btn btn-primary" data-act="again">Chụp phiếu tiếp</button>
      </div>`, {
      actions: {
        home: () => { state.stack = []; show('home', { push: false }); },
        again: () => { closeSheet({ silent: true }); phieuIntro(); },
      },
      onClose: () => phieuIntro(),
    });
  } catch (err) {
    showError('ph-err', err.message);
  }
});

// ───────────────────────── Xuất kho theo đơn Shopee ─────────────────────────
// Đọc file Excel tải từ Shopee (Đơn hàng → Xuất) ngay trên máy, gửi lên máy chủ để đổi ra mã kho
// theo tab "Map Shopee". Máy chủ chỉ nhận đơn Đã giao, Đang giao, Chờ giao hàng đã có mã kiện.

const XLSX_URL = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
const SP_COLS = {
  id: 'ma don hang', kien: 'ma kien hang', date: 'ngay dat hang', status: 'trang thai don hang',
  name: 'ten san pham', variant: 'ten phan loai hang', qty: 'so luong',
};
let xlsxLoading = null;

function loadXlsx() {
  if (window.XLSX) return Promise.resolve();
  if (!xlsxLoading) {
    xlsxLoading = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = XLSX_URL;
      s.onload = () => resolve();
      s.onerror = () => { xlsxLoading = null; reject(new Error('Không tải được bộ đọc Excel. Kiểm tra mạng rồi thử lại.')); };
      document.head.appendChild(s);
    });
  }
  return xlsxLoading;
}

async function readShopeeFile(file) {
  await loadXlsx();
  const wb = window.XLSX.read(await file.arrayBuffer(), { type: 'array' });
  const ws = wb.Sheets.orders || wb.Sheets[wb.SheetNames[0]];
  const rows = window.XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false });
  if (rows.length < 2) throw new Error('File không có dòng đơn nào.');
  const head = rows[0].map((h) => norm(h).replace(/\s+/g, ' ').trim());
  const col = {};
  Object.entries(SP_COLS).forEach(([k, label]) => { col[k] = head.indexOf(label); });
  const missing = Object.entries(col).filter(([, i]) => i < 0).map(([k]) => SP_COLS[k]);
  if (missing.length) throw new Error('File này không giống file đơn hàng Shopee (thiếu cột: ' + missing.join(', ') + ').');
  const byId = new Map();
  rows.slice(1).forEach((r) => {
    const id = String(r[col.id] || '').trim();
    if (!id) return;
    if (!byId.has(id)) {
      byId.set(id, { id, kien: String(r[col.kien] || '').trim(), date: String(r[col.date] || '').trim(),
        status: String(r[col.status] || '').trim(), items: [] });
    }
    byId.get(id).items.push({ name: String(r[col.name] || '').trim(), variant: String(r[col.variant] || '').trim(),
      qty: Number(String(r[col.qty]).replace(/[^\d.]/g, '')) || 0 });
  });
  return Array.from(byId.values());
}

const spKhos = () => allowedKhos().filter((k) => k !== KHO_MAU);
const spKey = (it) => norm(it.name) + '|' + norm(it.variant);

function shopeeIntro(error, reading) {
  $('sp-foot').hidden = true;
  $('sp-main').innerHTML = reading
    ? '<div class="stack-sm center"><span class="spinner" aria-hidden="true"></span><p class="muted">Đang đọc file đơn Shopee…</p></div>'
    : `${error ? `<p class="alert" role="alert">${esc(error)}</p>` : ''}
      <p class="muted" style="margin:0">Trên Shopee: Đơn hàng → Xuất, tải file Excel về rồi chọn file đó ở đây. App chỉ trừ đơn <b>Đã giao</b>, <b>Đang giao</b> và <b>Chờ giao hàng đã có mã kiện</b>. Đơn đã trừ rồi sẽ không trừ lần nữa.</p>
      <button class="btn btn-primary btn-lg" id="sp-choose">Chọn file Excel Shopee</button>`;
}

function renderShopee() {
  if (state.sp) drawShopee();
  else shopeeIntro();
}

async function loadShopee(file) {
  if (!file) return;
  shopeeIntro('', true);
  try {
    const orders = await readShopeeFile(file);
    const r = await api('shopeePreview', { orders }, { quiet: true });
    const khos = spKhos();
    state.sp = {
      file: file.name,
      orders,
      res: r,
      kho: khos.includes('Kho dưới') ? 'Kho dưới' : khos[0] || null,
      sel: new Set(r.orders.filter((o) => o.ready).map((o) => o.id)),
      clientId: uuid(),
      known: new Set(r.orders.filter((o) => o.ready).map((o) => o.id)),
    };
    if (state.current === 'shopee') drawShopee();
  } catch (err) {
    state.sp = null;
    if (state.current === 'shopee') shopeeIntro(err.message);
    else toast(err.message, true);
  }
}

// Gọi lại máy chủ với cùng file (sau khi quản lý duyệt / sửa Map Shopee).
async function refreshShopee() {
  const sp = state.sp;
  const r = await api('shopeePreview', { orders: sp.orders });
  sp.res = r;
  const ready = new Set(r.orders.filter((o) => o.ready).map((o) => o.id));
  sp.sel = new Set([...sp.sel].filter((id) => ready.has(id)));
  r.orders.forEach((o) => { if (o.ready && !sp.known.has(o.id)) sp.sel.add(o.id); });
  sp.known = ready;
  sp.clientId = uuid();
  drawShopee();
}

// Các tổ hợp Tên SP + phân loại chưa đổi được ra mã kho, gộp theo tổ hợp.
function spProblems(sp) {
  const map = new Map();
  sp.res.orders.forEach((o) => {
    if (o.dup) return;
    o.items.forEach((it) => {
      if (it.state === 'ok') return;
      const k = spKey(it);
      if (!map.has(k)) map.set(k, { ...it, orders: 0, units: 0 });
      const m = map.get(k);
      m.orders += 1;
      m.units += it.qty;
    });
  });
  return Array.from(map.values());
}

function spNeed(sp) {
  const need = new Map();
  sp.res.orders.forEach((o) => {
    if (!sp.sel.has(o.id)) return;
    o.items.forEach((it) => it.lines.forEach((l) => {
      const k = l.code.toLowerCase();
      need.set(k, round6((need.get(k) || 0) + l.qty));
    }));
  });
  return need;
}

function spLinesText(lines) {
  return lines.map((l) => `${fmt(l.qty)} ${esc(l.unit)} ${esc(l.code)}`).join(' + ');
}

function drawShopee() {
  const sp = state.sp;
  const orders = sp.res.orders;
  const ready = orders.filter((o) => o.ready);
  const dup = orders.filter((o) => o.dup);
  const blocked = orders.filter((o) => !o.ready && !o.dup);
  const skipped = Object.entries(sp.res.skipped).map(([k, n]) => `${fmt(n)} ${esc(k)}`).join(', ');
  const probs = spProblems(sp);
  const probHtml = probs.map((it, i) => {
    const sug = it.lines.length ? `<p class="small" style="margin:0">Gợi ý: ${spLinesText(it.lines.map((l) => ({ ...l, qty: l.per })))} cho 1 sản phẩm</p>` : '';
    return `<div class="card ph-line ${it.state === 'pending' ? 'warn' : 'bad'}">
      <strong>${esc(it.variant || '(không có phân loại)')}</strong>
      <span class="small muted">${esc(it.name)}</span>
      ${sug}
      ${it.note ? `<p class="small muted" style="margin:0">Ghi chú: ${esc(it.note)}</p>` : ''}
      <p class="ph-msg">${esc(it.msg)} · ${fmt(it.orders)} đơn, ${fmt(it.units)} sản phẩm</p>
      ${isAdmin() ? `<div class="ph-acts">
        ${it.state === 'pending' ? `<button class="btn btn-primary btn-sm" data-sp="approve" data-i="${i}">Gợi ý đúng, duyệt</button>` : ''}
        <button class="btn btn-ghost btn-sm" data-sp="edit" data-i="${i}">${it.lines.length ? 'Sửa mã' : 'Chọn mã kho'}</button></div>` : ''}
    </div>`;
  }).join('');
  const need = spNeed(sp);
  const short = [];
  const needHtml = Array.from(need.entries()).map(([k, qty]) => {
    const p = state.byCode.get(k);
    const have = p && sp.kho ? p.stock[sp.kho] : 0;
    const bad = !p || qty > have;
    if (bad) short.push(k);
    return `<div class="bom-line${bad ? ' bad' : ''}"><span class="grow">${esc(p ? nice(p.name) : k)}<br><span class="mono small">${esc(p ? p.code : k)}</span></span>
      <span class="num">−${fmt(qty)} ${esc(p ? p.unit : '')}<br><span class="small ${bad ? '' : 'muted'}">${sp.kho ? `${esc(KHO_SHORT[sp.kho])} còn ${fmt(have)}` : ''}</span></span></div>`;
  }).join('');
  const orderRow = (o, check) => `<label class="sp-order">
      ${check ? `<input type="checkbox" data-sp-sel="${esc(o.id)}" ${sp.sel.has(o.id) ? 'checked' : ''}>` : ''}
      <span class="grow"><span class="mono">${esc(o.id)}</span> <span class="small muted">· ${esc(o.status)}${o.date ? ' · ' + esc(o.date) : ''}</span><br>
      <span class="small">${o.items.map((it) => `${fmt(it.qty)} × ${esc(it.variant || it.name)}`).join('; ')}</span>
      ${o.dup ? `<br><span class="small muted">Đã trừ ngày ${esc(o.dup.date)} (${esc(o.dup.who)})</span>` : ''}</span></label>`;

  $('sp-main').innerHTML = `
    <p class="muted small" style="margin:0">File ${esc(sp.file)} · ${fmt(orders.length)} đơn đủ điều kiện${skipped ? ` · bỏ qua ${skipped}` : ''}</p>
    <section class="stack-sm"><span class="label">Xuất từ kho</span>
      <div class="chips" role="radiogroup">${spKhos().map((k) => `<button type="button" class="chip" role="radio" aria-checked="${sp.kho === k}" data-sp="kho" data-kho="${esc(k)}">${esc(k)}</button>`).join('')}</div>
    </section>
    ${probs.length ? `<section class="stack-sm"><h2>Cần đổi ra mã kho (${probs.length})</h2>
      <p class="muted small" style="margin:0">${isAdmin() ? 'Duyệt xong một lần, các lần sau app tự nhận.' : 'Nhờ quản lý duyệt các sản phẩm này. Các đơn có sản phẩm này chưa trừ được.'}</p>
      ${probHtml}</section>` : ''}
    <section class="stack-sm"><div class="row-between"><h2>Đơn sẽ trừ (${fmt(sp.sel.size)}/${fmt(ready.length)})</h2>
      ${ready.length ? `<button class="link" data-sp="all">${sp.sel.size === ready.length ? 'Bỏ chọn hết' : 'Chọn hết'}</button>` : ''}</div>
      <div class="card list">${ready.map((o) => orderRow(o, true)).join('') || '<p class="more">Chưa có đơn nào trừ được.</p>'}</div></section>
    ${need.size ? `<section class="stack-sm"><h2>Tổng hàng trừ</h2><div class="card list">${needHtml}</div></section>` : ''}
    ${blocked.length ? `<details class="stack-sm"><summary>Đơn chờ đổi mã (${fmt(blocked.length)})</summary><div class="card list">${blocked.map((o) => orderRow(o, false)).join('')}</div></details>` : ''}
    ${dup.length ? `<details class="stack-sm"><summary>Đã trừ trước đó (${fmt(dup.length)})</summary><div class="card list">${dup.map((o) => orderRow(o, false)).join('')}</div></details>` : ''}`;
  $('sp-foot').hidden = false;
  showError('sp-err', short.length && sp.sel.size ? `${sp.kho} không đủ hàng cho ${short.length} mã (dòng đỏ). Bỏ chọn bớt đơn hoặc đổi kho.` : '');
  $('sp-save').textContent = sp.sel.size ? `Trừ kho ${fmt(sp.sel.size)} đơn` : 'Chọn đơn để trừ kho';
  $('sp-save').disabled = !(sp.kho && sp.sel.size && !short.length);
}

// Quản lý chọn mã kho + số lượng trừ cho 1 sản phẩm Shopee (combo thì nhiều mã).
function spEditor(it) {
  const ed = { it, lines: it.lines.map((l) => ({ code: l.code, per: l.per })) };
  const draw = () => {
    openSheet(`<h2 id="sheet-title">Đổi ra mã kho</h2>
      <p style="margin:0"><strong>${esc(it.variant || '(không có phân loại)')}</strong><br><span class="small muted">${esc(it.name)}</span></p>
      <p class="muted small" style="margin:0">Nhập số lượng trừ kho cho <b>1</b> sản phẩm Shopee. Vd "Thùng 1000 ống" = 10 túi 100 cái; combo thì thêm đủ ly, nắp, ống.</p>
      <div class="stack-sm">${ed.lines.map((l, i) => {
        const p = state.byCode.get(l.code.toLowerCase());
        return `<div class="card ph-line"><div class="ph-top"><span class="grow"><strong>${esc(p ? nice(p.name) : l.code)}</strong><br><span class="mono small">${esc(l.code)}</span></span>
          <button class="icon-btn" data-act="del" data-i="${i}" aria-label="Bỏ mã này"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
          <div class="ph-qty"><input inputmode="decimal" data-per="${i}" value="${l.per ? esc(fmt(l.per)) : ''}" placeholder="SL" aria-label="Số lượng trừ cho mã ${esc(l.code)}" autocomplete="off"><span class="small muted">${esc(p ? p.unit : '')} / 1 sản phẩm</span></div></div>`;
      }).join('') || '<p class="more">Chưa có mã nào.</p>'}</div>
      <button class="btn btn-ghost" data-act="add">+ Thêm mã kho</button>
      <p class="alert" id="sp-ed-err" role="alert" hidden></p>
      <button class="btn btn-primary btn-lg" data-act="save">Lưu và duyệt</button>`, {
      actions: {
        del: (b) => { ed.lines.splice(Number(b.dataset.i), 1); draw(); },
        add: () => pickSheet('Chọn mã kho', () => true, (p) => { ed.lines.push({ code: p.code, per: 0 }); draw(); }, draw),
        save: () => saveMap(ed, (m) => showError('sp-ed-err', m)),
      },
    });
    $('sheet-body').querySelectorAll('[data-per]').forEach((inp) => inp.addEventListener('input', () => {
      const n = parseQty(inp.value);
      ed.lines[Number(inp.dataset.per)].per = Number.isNaN(n) ? 0 : n;
    }));
  };
  draw();
}

async function saveMap(ed, onError) {
  if (!ed.lines.length) { onError('Chọn ít nhất một mã kho.'); return; }
  if (ed.lines.some((l) => !(l.per > 0))) { onError('Nhập số lượng cho từng mã.'); return; }
  try {
    await api('shopeeMapSave', { name: ed.it.name, variant: ed.it.variant, lines: ed.lines });
    closeSheet({ silent: true });
    toast('Đã lưu vào MapShopee (file Tồn kho Ecount).');
    await refreshShopee();
  } catch (err) {
    onError(err.message);
  }
}

$('s-shopee').addEventListener('click', async (e) => {
  if (e.target.closest('#sp-choose')) { $('sp-file').click(); return; }
  const b = e.target.closest('[data-sp]');
  const sp = state.sp;
  if (!b || !sp) return;
  const probs = spProblems(sp);
  if (b.dataset.sp === 'kho') { sp.kho = b.dataset.kho; drawShopee(); }
  if (b.dataset.sp === 'all') {
    const ready = sp.res.orders.filter((o) => o.ready).map((o) => o.id);
    sp.sel = sp.sel.size === ready.length ? new Set() : new Set(ready);
    drawShopee();
  }
  if (b.dataset.sp === 'edit') spEditor(probs[Number(b.dataset.i)]);
  if (b.dataset.sp === 'approve') {
    const it = probs[Number(b.dataset.i)];
    try {
      await api('shopeeMapSave', { name: it.name, variant: it.variant, lines: it.lines.map((l) => ({ code: l.code, per: l.per })) });
      toast('Đã duyệt.');
      await refreshShopee();
    } catch (err) {
      toast(err.message, true);
    }
  }
});

$('s-shopee').addEventListener('change', (e) => {
  const id = e.target.dataset && e.target.dataset.spSel;
  if (id == null || !state.sp) return;
  if (e.target.checked) state.sp.sel.add(id);
  else state.sp.sel.delete(id);
  drawShopee();
});

$('sp-file').addEventListener('change', (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  loadShopee(f);
});

$('sp-again').addEventListener('click', () => {
  state.sp = null;
  shopeeIntro();
});

$('sp-save').addEventListener('click', async () => {
  const sp = state.sp;
  if (!sp || $('sp-save').disabled) return;
  showError('sp-err', '');
  try {
    const r = await api('shopeeXuat', { kho: sp.kho, ids: [...sp.sel], orders: sp.orders, clientId: sp.clientId });
    r.products.forEach(updateProduct);
    refreshHistory();
    state.sp = null;
    openSheet(`<span class="done-ic" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>
      <h2 id="sheet-title" class="center">Đã trừ kho ${fmt(r.ids.length)} đơn Shopee</h2>
      <p class="center muted" style="margin:0">Từ ${esc(r.kho)} · đã ghi vào tab "Xuất kho"</p>
      <div class="card list">${r.lines.map((l) => `<div class="bom-line"><span class="grow">${esc(nice(l.name))}</span><span class="num">−${fmt(l.qty)} ${esc(l.unit)}</span></div>`).join('')}</div>
      ${pdfLine(r)}
      <div class="grid2">
        <button class="btn btn-ghost" data-act="home">Về trang chủ</button>
        <button class="btn btn-primary" data-act="again">Chọn file khác</button>
      </div>`, {
      actions: {
        home: () => { state.stack = []; show('home', { push: false }); },
        again: () => { closeSheet({ silent: true }); shopeeIntro(); },
      },
      onClose: () => shopeeIntro(),
    });
  } catch (err) {
    showError('sp-err', err.message);
  }
});

// ───────────────────────── Tab Phiếu: phiếu ECOUNT đã trừ kho ─────────────────────────

const DS_RANGES = [{ id: 'all', label: 'Tất cả', days: 0 }, { id: 'today', label: 'Hôm nay', days: 1 }, { id: 'week', label: '7 ngày', days: 7 }];

async function loadDsPhieu(force) {
  renderDsPhieu();
  if (state.ds.list && !force) return;
  try {
    state.ds.list = await api('phieuList');
  } catch (err) {
    if (!state.ds.list) $('dp-list').innerHTML = `<p class="alert" role="alert">${esc(err.message)}</p>`;
    toast(err.message, true);
    return;
  }
  if (state.current === 'dsphieu') renderDsPhieu();
}

function renderDsPhieu() {
  const ds = state.ds;
  $('dp-range').innerHTML = DS_RANGES.map((r) => `<button data-r="${r.id}" aria-pressed="${ds.range === r.id}">${r.label}</button>`).join('');
  if (!ds.list) { $('dp-list').innerHTML = '<p class="more">Đang tải…</p>'; return; }
  const range = DS_RANGES.find((r) => r.id === ds.range);
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - (range.days - 1));
  const q = norm($('dp-q').value).trim();
  const list = ds.list.filter((p) => (!range.days || p.ts >= start.getTime())
    && (!q || norm([p.so, p.khach, ...p.lines.map((l) => l.code + ' ' + l.name)].join(' ')).includes(q)));
  $('dp-list').innerHTML = list.length
    ? `<p class="muted small" style="margin:0">${fmt(list.length)} phiếu</p>` + list.slice(0, LIST_LIMIT).map((p) => {
      const when = p.lines[p.lines.length - 1].time;
      return `<button class="card dp-item" data-so="${esc(p.so)}"><strong>${esc(p.so)}</strong>
        <span>${esc(p.khach || 'Không ghi khách')}</span>
        <span>${esc(when)} · ${fmt(p.lines.length)} dòng · ${esc(p.lines[0].kho)}</span></button>`;
    }).join('') + (list.length > LIST_LIMIT ? `<p class="more">Còn ${fmt(list.length - LIST_LIMIT)} phiếu nữa, gõ để tìm.</p>` : '')
    : `<p class="more">${ds.list.length ? 'Không có phiếu nào khớp.' : 'Chưa có phiếu ECOUNT nào được trừ kho.'}</p>`;
}

function dsPhieuSheet(p) {
  const whos = [...new Set(p.lines.map((l) => l.who).filter(Boolean))].join(', ');
  openSheet(`<h2 id="sheet-title">${esc(p.so)}</h2>
    <p class="dp-info">${esc(p.khach || 'Không ghi khách')}<br>Người xuất: ${esc(whos || 'không rõ')}</p>
    <div class="card list">${p.lines.map((l) => `<div class="bom-line"><span class="grow">${esc(nice(l.name))}<br><span class="mono">${esc(l.code)}</span><br><small>${esc(l.time)} · ${esc(l.kho)}${l.note ? ' · ' + esc(l.note) : ''}</small></span><span class="num">−${fmt(l.qty)} ${esc(l.unit)}</span></div>`).join('')}</div>
    <div id="dp-pdf"></div>
    <button class="btn btn-ghost" data-act="pdf">Tìm phiếu PDF</button>
    <button class="btn btn-primary" data-act="close">Đóng</button>`, {
    actions: {
      close: () => closeSheet(),
      pdf: async () => {
        try {
          const files = await api('phieuPdf', { so: p.so });
          if (!$('dp-pdf')) return;
          $('dp-pdf').innerHTML = files.length
            ? files.map((f) => `<a class="btn btn-ghost" href="${esc(f.url)}" target="_blank" rel="noopener">${esc(f.name)}</a>`).join('')
            : '<p class="dp-info">Không có PDF gộp cho phiếu này. Phiếu xuất tay từng mã có PDF riêng trong thư mục Phòng kho.</p>';
        } catch (err) {
          toast(err.message, true);
        }
      },
    },
  });
}

$('dp-q').addEventListener('input', renderDsPhieu);
$('dp-refresh').addEventListener('click', () => loadDsPhieu(true));
$('dp-range').addEventListener('click', (e) => {
  const b = e.target.closest('[data-r]');
  if (b) { state.ds.range = b.dataset.r; renderDsPhieu(); }
});
$('dp-list').addEventListener('click', (e) => {
  const b = e.target.closest('[data-so]');
  const p = b && state.ds.list.find((x) => x.so === b.dataset.so);
  if (p) dsPhieuSheet(p);
});

// ───────────────────────── Sửa ngày nhập (quản lý) ─────────────────────────

const dn = { list: null };

async function loadDsNhap(force) {
  renderDsNhap();
  if (dn.list && !force) return;
  try {
    dn.list = await api('nhapList');
  } catch (err) {
    if (!dn.list) $('dn-list').innerHTML = `<p class="alert" role="alert">${esc(err.message)}</p>`;
    toast(err.message, true);
    return;
  }
  if (state.current === 'dsnhap') renderDsNhap();
}

const dmy = (iso) => (iso ? iso.split('-').reverse().join('/') : 'chưa có ngày');

function renderDsNhap() {
  if (!dn.list) { $('dn-list').innerHTML = '<p class="more">Đang tải…</p>'; return; }
  const q = norm($('dn-q').value).trim();
  const list = dn.list.filter((x) => !q || norm([x.code, x.name, x.ncc, x.po, x.kho].join(' ')).includes(q));
  const max = todayIso();
  $('dn-list').innerHTML = list.length
    ? '<p class="muted small" style="margin:0">Chọn ngày mới rồi bấm Lưu. Chỉ đổi ngày, số lượng và tồn kho giữ nguyên.</p>' + list.slice(0, LIST_LIMIT).map((x) => `
      <div class="card dn-item" data-row="${x.row}">
        <strong>${esc(nice(x.name) || x.code)}</strong>
        <span class="small muted">+${fmt(x.qty)} · ${esc(x.kho)}${x.ncc ? ' · ' + esc(x.ncc) : ''}${x.who ? ' · ' + esc(x.who) : ''}${x.ts ? ' · ghi ' + esc(x.ts) : ''}</span>
        <span class="small">Ngày nhập: <b>${esc(dmy(x.date))}</b></span>
        <div class="dn-row">
          <label class="sr-only" for="dn-d-${x.row}">Ngày nhập mới</label>
          <input id="dn-d-${x.row}" type="date" value="${esc(x.date)}" max="${max}">
          <button class="btn btn-primary" data-save="${x.row}" disabled>Lưu</button>
        </div>
      </div>`).join('') + (list.length > LIST_LIMIT ? `<p class="more">Còn ${fmt(list.length - LIST_LIMIT)} dòng nữa, gõ để tìm.</p>` : '')
    : `<p class="more">${dn.list.length ? 'Không có dòng nào khớp.' : 'Chưa có dòng nhập kho nào.'}</p>`;
}

$('dn-q').addEventListener('input', renderDsNhap);
$('dn-refresh').addEventListener('click', () => loadDsNhap(true));
const dnToggle = (e) => {
  const card = e.target.closest('.dn-item');
  if (!card || e.target.type !== 'date') return;
  const x = dn.list.find((r) => r.row === Number(card.dataset.row));
  card.querySelector('[data-save]').disabled = !e.target.value || e.target.value === x.date;
};
$('dn-list').addEventListener('input', dnToggle);
$('dn-list').addEventListener('change', dnToggle);
$('dn-list').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-save]');
  if (!b || b.disabled) return;
  const x = dn.list.find((r) => r.row === Number(b.dataset.save));
  const val = $('dn-d-' + x.row).value;
  if (!val) return;
  b.disabled = true;
  try {
    const r = await api('editNhapDate', { row: x.row, code: x.code, date: val });
    x.date = r.date;
    toast(`Đã đổi ngày nhập ${x.code} thành ${dmy(r.date)}`);
    renderDsNhap();
  } catch (err) {
    toast(err.message, true);
    b.disabled = false;
  }
});

// ───────────────────────── Phiếu ERP chờ thủ kho xác nhận ─────────────────────────
// Xuất: phiếu giao hàng nháp trên ERP. Nhập: đơn mua đã duyệt còn hàng chưa nhận.
// Thủ kho sửa số thực giao / thực nhận rồi xác nhận: ERP ghi sổ trước, rồi app ghi Xuất kho / Nhập kho vào Sheet.

const er = { data: null, tab: 'out', error: '' };

// Kết quả gửi lệnh sản xuất sang ERP (null = app chưa kết nối ERP)
function sxErpLine(e) {
  if (!e) return '';
  if (e.error) return `<p class="alert" role="alert">Chưa lên ERP: ${esc(e.error)}<br>Sổ app đã ghi. Sửa xong vào <strong>Xác nhận phiếu ERP → Sản xuất</strong> bấm Gửi lại.</p>`;
  return `<p class="center muted" style="margin:0">Đã lên ERP: ${esc(e.no)}${e.mi_no ? ' · xuất NL ' + esc(e.mi_no) : ''}</p>`;
}

async function loadErp(force) {
  renderErp();
  if (er.data && !force) return;
  try {
    er.data = await api('erpQueue');
    er.error = '';
  } catch (err) {
    er.error = err.message;
  }
  if (state.current === 'erp') renderErp();
}

const erDate = (iso) => (iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '');
const erTitle = (x) => (x.order_no ? `Giao theo đơn ${x.order_no}` : x.shopee ? 'Đơn Shopee (phiếu tổng)' : `Phiếu giao #${x.id}`);

function renderErp() {
  const d = er.data;
  const n = (k) => (d ? ` (${d[k].length})` : '');
  $('er-tabs').innerHTML = `<button data-t="out" aria-pressed="${er.tab === 'out'}">Xuất · giao hàng${n('deliveries')}</button>
    <button data-t="in" aria-pressed="${er.tab === 'in'}">Nhập · đơn mua${n('receipts')}</button>
    <button data-t="sx" aria-pressed="${er.tab === 'sx'}">Sản xuất lỗi${n('production')}</button>`;
  if (!d) {
    $('er-list').innerHTML = er.error ? `<p class="alert" role="alert">${esc(er.error)}</p>` : '<p class="more">Đang tải từ ERP…</p>';
    return;
  }
  const err = er.error ? `<p class="alert" role="alert">${esc(er.error)}</p>` : '';
  if (er.tab === 'out') {
    $('er-list').innerHTML = err + (d.deliveries.length
      ? d.deliveries.map((x) => `<button class="card dp-item" data-out="${x.id}"><strong>${esc(erTitle(x))}</strong>
          <span>${esc(x.partner || 'Không ghi khách')}</span>
          <span>${esc(erDate(x.date))} · ${fmt(x.lines.length)} dòng · ${esc(x.warehouse || 'chưa chọn kho')}</span></button>`).join('')
      : '<p class="more">Không có phiếu giao hàng nào chờ xác nhận.</p>');
  } else if (er.tab === 'sx') {
    $('er-list').innerHTML = err + (d.production.length
      ? d.production.map((x) => `<div class="card dp-item"><strong>${esc(x.so)} · ${fmt(x.qty)} ${esc(x.code)}</strong>
          <span>${esc(nice(x.name))}</span>
          <span>${esc(erDate(x.date))} · vào ${esc(x.out)} · ${esc(x.who)}</span>
          <p class="alert" role="alert" style="margin:6px 0">${esc(x.error)}</p>
          <button class="btn btn-ghost" data-sx="${esc(x.so)}">Gửi lại ERP</button></div>`).join('')
      : '<p class="more">Không có lệnh sản xuất nào bị lỗi khi gửi ERP.</p>');
  } else {
    $('er-list').innerHTML = err + (d.receipts.length
      ? d.receipts.map((x) => `<button class="card dp-item" data-in="${x.id}"><strong>Đơn mua ${esc(x.no)}</strong>
          <span>${esc(x.partner || 'Không ghi nhà cung cấp')}</span>
          <span>${esc(erDate(x.date))} · ${fmt(x.lines.length)} mã còn chờ nhận</span></button>`).join('')
      : '<p class="more">Không có đơn mua nào chờ nhận hàng.</p>');
  }
}

function erWhChips(list, cur) {
  return list.map((w) => `<button type="button" class="chip" role="radio" aria-checked="${cur === w.id}" data-act="wh" data-wh="${w.id}">${esc(w.name)}${w.appKho ? '' : '<small>chỉ có trên ERP</small>'}</button>`).join('');
}

// Gửi xác nhận; ERP báo số lẻ túi thì hỏi lại rồi gửi kèm confirmFractional (cùng clientId, không ghi 2 lần).
async function erSend(action, payload, errId) {
  showError(errId, '');
  try {
    return await api(action, payload);
  } catch (err) {
    if (err.code === 'FRACTIONAL' && window.confirm(err.message.replace(/^ERP:\s*/, '') + '\n\nVẫn xác nhận?')) {
      return erSend(action, Object.assign({}, payload, { confirmFractional: true }), errId);
    }
    showError(errId, err.message);
    return null;
  }
}

function erDone(r, title) {
  const m = r.mirror || {};
  const mirrorText = m.off ? 'Không trừ / cộng tồn trong app (đã chọn bỏ qua).'
    : m.already ? 'Phiếu này đã ghi vào sổ app từ trước, không ghi lại.'
    : m.written ? `Đã ghi ${fmt(m.written)} dòng vào sổ app (${esc(r.kho)}).` : (m.reason || 'Không có dòng nào ghi vào sổ app.');
  const skipped = m.skipped && m.skipped.length ? `<p class="alert">Mã không có trong app, chỉ ghi trên ERP: ${esc(m.skipped.join(', '))}</p>` : '';
  openSheet(`<span class="done-ic" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>
    <h2 id="sheet-title" class="center">${esc(title)}</h2>
    <p class="center muted" style="margin:0">ERP số <b>${esc(r.no)}</b> · ${esc(r.warehouse || r.kho)}${r.partner ? '<br>' + esc(r.partner) : ''}</p>
    <div class="card list">${r.lines.map((l) => `<div class="bom-line"><span class="grow">${esc(nice(l.stock_name || l.name))}<br><span class="mono">${esc(l.stock_code)}</span></span>
      <span class="num"><b>${fmt(l.stock_qty)}</b> ${esc(l.stock_unit || '')}</span></div>`).join('')}</div>
    <p class="muted small" style="margin:0">${mirrorText}</p>
    ${skipped}
    ${r.remainder_id ? '<p class="muted small" style="margin:0">Phần giao thiếu đã để lại thành 1 phiếu giao nháp mới trên ERP.</p>' : ''}
    ${m.written ? pdfLine(r) : ''}
    <button class="btn btn-primary" data-act="close">Xong</button>`, { actions: { close: () => closeSheet() } });
  er.data = null;
  loadErp(true);
  loadAll({ quiet: true }).catch(() => {});
  refreshHistory();
}

function erQtyRow(key, l, val, info) {
  return `<div class="bom-line er-line" data-k="${esc(key)}">
    <span class="grow">${esc(nice(l.name))}<br><span class="mono">${esc(l.product_code)}</span><br><small>${info}</small></span>
    <span class="num"><label class="sr-only" for="er-q-${esc(key)}">Số thực tế</label>
      <input class="er-qty" id="er-q-${esc(key)}" data-q="${esc(key)}" inputmode="decimal" autocomplete="off" value="${esc(String(val))}"><br><small>${esc(l.unit)}</small></span>
  </div>`;
}

function erReadQty(list, keyOf, errId) {
  const out = [];
  for (const l of list) {
    const v = parseQty($('er-q-' + keyOf(l)).value);
    if (Number.isNaN(v) || v < 0) { showError(errId, `Số lượng của ${l.product_code} không hợp lệ.`); return null; }
    out.push({ l, qty: v });
  }
  return out;
}

function erDeliverSheet(x) {
  const whs = er.data.warehouses.filter((w) => w.allowed && w.sellable);
  if (!whs.length) { toast('Tài khoản của bạn không được xuất ở kho bán hàng.', true); return; }
  const s = { wh: whs.some((w) => w.id === x.warehouse_id) ? x.warehouse_id : whs[0].id, mirror: !x.shopee, clientId: uuid() };
  const info = (l) => {
    const conv = l.per !== 1 ? `= ${fmt(l.qty / l.per)} ${esc(l.stock_unit)} ${esc(l.stock_code)} · ` : '';
    const app = !l.inApp ? '<b>mã chưa có trong app</b>' : l.appStock == null ? '' : `app còn ${fmt(l.appStock)} ${esc(l.stock_unit)}`;
    return `Phiếu: <b>${fmt(l.qty)}</b> · ${conv}${app}`;
  };
  openSheet(`<div class="sx">
    <h2 id="sheet-title">${esc(erTitle(x))}</h2>
    <p class="dp-info">${esc(x.partner || 'Không ghi khách')} · lập ${esc(erDate(x.date))}${x.note ? '<br>' + esc(x.note) : ''}</p>
    <span class="label">Xuất từ kho</span>
    <div class="chips" id="er-wh" role="radiogroup">${erWhChips(whs, s.wh)}</div>
    <div class="row-between"><span class="label">Số thực giao</span><button class="link" data-act="full">Giao đủ cả phiếu</button></div>
    <p class="muted small" style="margin:0">Giao thiếu thì sửa số. Không giao dòng nào thì để 0.</p>
    <div class="card list" id="er-lines">${x.lines.map((l) => erQtyRow(l.line_no, l, l.qty, info(l))).join('')}</div>
    <label class="check"><input type="checkbox" id="er-mirror" ${s.mirror ? 'checked' : ''}> Trừ luôn tồn trong app kho</label>
    ${x.shopee ? '<p class="muted small" style="margin:0">Phiếu Shopee: nếu các đơn này đã trừ bằng "Xuất theo đơn Shopee" thì bỏ chọn ô trên để không trừ app 2 lần.</p>' : ''}
    <div class="field"><label for="er-note">Ghi chú</label><input id="er-note" placeholder="Không bắt buộc" autocomplete="off"></div>
    <p class="alert" id="er-err" role="alert" hidden></p>
    <button class="btn btn-primary btn-lg" data-act="go">Xác nhận đã xuất kho</button>
  </div>`, {
    actions: {
      wh: (btn) => { s.wh = Number(btn.dataset.wh); $('er-wh').innerHTML = erWhChips(whs, s.wh); },
      full: () => x.lines.forEach((l) => { $('er-q-' + l.line_no).value = String(l.qty); }),
      go: async (btn) => {
        const got = erReadQty(x.lines, (l) => l.line_no, 'er-err');
        if (!got) return;
        if (got.every((g) => g.qty === 0)) { showError('er-err', 'Chưa giao dòng nào.'); return; }
        const over = got.find((g) => g.qty > g.l.qty);
        if (over) { showError('er-err', `${over.l.product_code}: giao nhiều hơn phiếu (${fmt(over.l.qty)}). Muốn giao thêm phải sửa đơn trên ERP.`); return; }
        const short = got.filter((g) => g.qty < g.l.qty);
        if (short.length && !window.confirm(`Giao thiếu ${short.length} dòng so với phiếu. ${x.order_no ? 'Phần thiếu vẫn còn trên đơn bán.' : 'Phần thiếu sẽ để lại thành phiếu giao nháp mới.'}\n\nXác nhận?`)) return;
        btn.disabled = true;
        const r = await erSend('erpDeliver', { id: x.id, warehouse_id: s.wh, mirror: $('er-mirror').checked, note: $('er-note').value,
          clientId: s.clientId, lines: got.map((g) => ({ line_no: g.l.line_no, qty: g.qty })) }, 'er-err');
        if (r) erDone(r, 'Đã xác nhận xuất kho'); else if ($('er-err')) btn.disabled = false;
      },
    },
  });
}

function erReceiveSheet(x) {
  const whs = er.data.warehouses.filter((w) => w.allowed);
  if (!whs.length) { toast('Tài khoản của bạn chưa được làm ở kho nào.', true); return; }
  const last = Number(store.get('kho.last.erpin'));
  const s = { wh: whs.some((w) => w.id === last) ? last : (whs.find((w) => w.id === x.warehouse_id) || whs[0]).id, clientId: uuid() };
  const key = (l) => 'l' + l.line_no;
  const info = (l) => `Đặt <b>${fmt(l.ordered)}</b>${l.received ? ` · đã nhận ${fmt(l.received)}` : ''} · còn <b>${fmt(l.remaining)}</b>${l.inApp ? '' : ' · <b>mã chưa có trong app</b>'}`;
  openSheet(`<div class="sx">
    <h2 id="sheet-title">Nhận hàng đơn ${esc(x.no)}</h2>
    <p class="dp-info">${esc(x.partner || 'Không ghi nhà cung cấp')} · đặt ${esc(erDate(x.date))}${x.note ? '<br>' + esc(x.note) : ''}</p>
    <span class="label">Nhập vào kho</span>
    <div class="chips" id="er-wh" role="radiogroup">${erWhChips(whs, s.wh)}</div>
    <div class="row-between"><span class="label">Số thực nhận</span><button class="link" data-act="zero">Đặt tất cả về 0</button></div>
    <p class="muted small" style="margin:0">Đếm hàng thực tế rồi sửa số. Hàng chưa về để 0, lần sau nhận tiếp. Nhận dư tối đa 10%.</p>
    <div class="card list" id="er-lines">${x.lines.map((l) => erQtyRow(key(l), l, l.remaining, info(l))).join('')}</div>
    <label class="check"><input type="checkbox" id="er-mirror" checked> Cộng luôn tồn trong app kho</label>
    <div class="field"><label for="er-note">Ghi chú</label><input id="er-note" placeholder="Không bắt buộc, vd số phiếu giao của NCC" autocomplete="off"></div>
    <p class="alert" id="er-err" role="alert" hidden></p>
    <button class="btn btn-primary btn-lg" data-act="go">Xác nhận đã nhận hàng</button>
  </div>`, {
    actions: {
      wh: (btn) => { s.wh = Number(btn.dataset.wh); $('er-wh').innerHTML = erWhChips(whs, s.wh); },
      zero: () => x.lines.forEach((l) => { $('er-q-' + key(l)).value = '0'; }),
      go: async (btn) => {
        const got = erReadQty(x.lines, key, 'er-err');
        if (!got) return;
        const pos = got.filter((g) => g.qty > 0);
        if (!pos.length) { showError('er-err', 'Chưa nhập số lượng nhận.'); return; }
        const over = pos.find((g) => g.qty > g.l.remaining * 1.1 + 1e-9);
        if (over) { showError('er-err', `${over.l.product_code}: nhận ${fmt(over.qty)} vượt quá số còn lại ${fmt(over.l.remaining)} hơn 10%. Báo bộ phận mua sửa đơn.`); return; }
        const wh = whs.find((w) => w.id === s.wh);
        if (!window.confirm(`Nhập ${pos.length} mã vào ${wh.name}?`)) return;
        btn.disabled = true;
        // Cung 1 ma nhieu dong thi gop lai, ERP tu chia vao tung dong don
        const sum = new Map();
        pos.forEach((g) => sum.set(g.l.product_code, (sum.get(g.l.product_code) || 0) + g.qty));
        const r = await erSend('erpReceive', { poId: x.id, warehouse_id: s.wh, mirror: $('er-mirror').checked, note: $('er-note').value,
          clientId: s.clientId, lines: [...sum].map(([product_code, qty]) => ({ product_code, qty })) }, 'er-err');
        if (r) { store.set('kho.last.erpin', s.wh); erDone(r, 'Đã xác nhận nhận hàng'); } else if ($('er-err')) btn.disabled = false;
      },
    },
  });
}

$('er-tabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-t]');
  if (b) { er.tab = b.dataset.t; renderErp(); }
});
$('er-refresh').addEventListener('click', () => loadErp(true));
$('sheet').addEventListener('input', (e) => {
  if (e.target.classList.contains('er-qty') && $('er-err')) showError('er-err', '');
});
$('er-list').addEventListener('click', (e) => {
  if (!er.data) return;
  const o = e.target.closest('[data-out]');
  if (o) { const x = er.data.deliveries.find((d) => d.id === Number(o.dataset.out)); if (x) erDeliverSheet(x); return; }
  const i = e.target.closest('[data-in]');
  if (i) { const x = er.data.receipts.find((d) => d.id === Number(i.dataset.in)); if (x) erReceiveSheet(x); return; }
  const sx = e.target.closest('[data-sx]');
  if (sx) erProdRetry(sx);
});

async function erProdRetry(btn) {
  const so = btn.dataset.sx;
  const x = er.data.production.find((p) => p.so === so);
  btn.disabled = true;
  btn.textContent = 'Đang gửi…';
  try {
    const r = await api('erpProdRetry', { so });
    er.data.production = er.data.production.filter((p) => p.so !== so);
    renderErp();
    window.alert(`${so}: ${r.already ? 'đã có trên ERP từ trước' : 'đã lên ERP'} (${r.no}).`);
  } catch (err) {
    if (x) x.error = err.message.replace(/^ERP:\s*/, '');
    renderErp();
  }
}

// ───────────────────────── Sự kiện chung + khởi động ─────────────────────────

document.addEventListener('click', (e) => {
  const go = e.target.closest('[data-go]');
  if (go) { show(go.dataset.go); return; }
  const sc = e.target.closest('[data-scan]');
  if (sc) { startScan(sc.dataset.scan); return; }
  const bk = e.target.closest('[data-back]');
  if (bk) { goBack(); return; }
  const eye = e.target.closest('[data-eye]');
  if (eye) {
    const input = $(eye.dataset.eye);
    const showPw = input.type === 'password';
    input.type = showPw ? 'text' : 'password';
    eye.setAttribute('aria-label', showPw ? 'Ẩn mật khẩu' : 'Hiện mật khẩu');
  }
});

// ───────────────────────── Tìm mã (hiện mã vạch lớn trên màn hình để quét) ─────────────────────────
// Danh sách lấy từ tab Sản phẩm (tải lại mỗi lần mở màn này), nên mã mới thêm vào Sheet hiện ngay.

const tm = { code: '' };

function tmBarcode(code) {
  const bars = code128(code);
  if (!bars) return '<p class="alert">Mã có ký tự không vẽ được mã vạch (dấu tiếng Việt?).</p>';
  const mods = bars.reduce((a, b) => a + b, 0) + C128_QUIET * 2;
  let x = C128_QUIET;
  let rects = '';
  bars.forEach((b, i) => {
    if (i % 2 === 0) rects += `<rect x="${x}" y="0" width="${b}" height="1"/>`;
    x += b;
  });
  return `<svg class="tm-bar" viewBox="0 0 ${mods} 1" preserveAspectRatio="none" shape-rendering="crispEdges" role="img" aria-label="Mã vạch ${esc(code)}">${rects}</svg>`;
}

function drawTimma() {
  const q = $('tm-q').value;
  const p = tm.code ? state.byCode.get(tm.code.toLowerCase()) : null;
  $('tm-view').hidden = !p;
  if (p) {
    $('tm-view').innerHTML = `<strong class="tm-name">${esc(nice(p.name))}</strong>
      ${tmBarcode(p.code)}
      <span class="tm-code mono">${esc(p.code)}</span>
      <span class="small muted">${esc(p.unit)}</span>`;
  }
  const res = searchProducts(q);
  $('tm-count').textContent = q.trim() ? `${fmt(res.length)} mã` : `${fmt(state.products.length)} mã`;
  $('tm-list').innerHTML = !q.trim() ? (p ? '' : '<p class="more">Gõ tên hoặc mã để tìm.</p>')
    : res.length ? res.slice(0, 40).map((x) => `<button class="card product${x.code === tm.code ? ' on' : ''}" data-code="${esc(x.code)}">${productCard(x)}</button>`).join('')
      + (res.length > 40 ? `<p class="more">Còn ${fmt(res.length - 40)} mã nữa, gõ thêm để thu hẹp.</p>` : '')
      : '<p class="more">Không thấy mã nào.</p>';
}

function renderTimma() {
  drawTimma();
  // Tải lại danh sách để có mã vừa thêm vào Sheet (không chặn màn hình).
  api('products', {}, { quiet: true }).then((list) => {
    setProducts(list);
    if (state.current === 'timma') drawTimma();
  }).catch(() => {});
}

$('tm-q').addEventListener('input', () => { tm.code = ''; drawTimma(); });
$('tm-q').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  const res = searchProducts($('tm-q').value);
  if (res.length) { tm.code = res[0].code; drawTimma(); $('tm-q').blur(); window.scrollTo(0, 0); }
});
$('tm-list').addEventListener('click', (e) => {
  const b = e.target.closest('[data-code]');
  if (!b) return;
  tm.code = b.dataset.code;
  drawTimma();
  $('tm-q').blur();
  window.scrollTo(0, 0);
});

// Quay lại app (từ nền) khi đang ở màn quét: mở lại camera.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { stopCamera(); return; }
  if (state.current === 'scan' && $('sheet').hidden) startCamera();
  refreshLow();
});

// Quay lại app sau ít nhất 1 phút: tải lại tồn để báo mã người khác vừa làm xuống ngưỡng.
let lowCheckedAt = Date.now();
function refreshLow() {
  if (!state.token || !state.user || Date.now() - lowCheckedAt < 60000) return;
  lowCheckedAt = Date.now();
  api('products', {}, { quiet: true }).then((list) => {
    setProducts(list);
    if (state.current === 'home') renderHome();
  }).catch(() => {});
}

async function init() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  history.replaceState({ s: 'start' }, '');
  const s = store.load();
  if (!s || !s.token) {
    show('login', { push: false });
    prepLogin();
    return;
  }
  state.token = s.token;
  state.user = s.user;
  try {
    await afterLogin();
  } catch (err) {
    if (!state.token) return;
    show('home', { push: false });
    toast(err.message, true);
  }
}

init();
