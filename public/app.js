/* StoreKart front-end: setup wizard, storefront, checkout, order tracking and admin panel. */
(function () {
'use strict';

// ================= utilities =================
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ls = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} },
};
const rupee = n => { const v = Math.round(Number(n || 0) * 100) / 100; return (S.cfg && S.cfg.currency || '₹') + v.toLocaleString('en-IN', Number.isInteger(v) ? { maximumFractionDigits: 0 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
const uid = () => Math.random().toString(16).slice(2, 14).padEnd(12, '0');
function toast(msg, kind = '') {
  const t = document.createElement('div');
  t.className = 'toast ' + kind; t.textContent = msg;
  $('#toasts').appendChild(t);
  setTimeout(() => t.remove(), kind === 'bad' ? 4500 : 2600);
}
const timeAgo = iso => {
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + ' min ago';
  if (s < 86400) return Math.floor(s / 3600) + ' h ago';
  return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
};
const fmtTime = iso => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const imgOrEmoji = (p, fallback = '🛍️') => p.image ? `<img src="${esc(p.image)}" alt="" loading="lazy">` : esc(p.emoji || fallback);

// ================= pricing (shared with the server via core.js) =================
const Core = window.StoreCore;
const priceCart = (cfg, products, items, mode) => Core.priceCart(cfg, products, items, mode, false);
const lineFor = (item, products) => priceCart(S.cfg, products, [item], null).lines[0];
// Inside the StoreKart Android app, window.StoreKartApp gives access to the phone (background GPS, alerts, printing)
const Native = (window.StoreKartApp && typeof window.StoreKartApp.isApp === 'function') ? window.StoreKartApp : null;
// Which Android app we're in: 'customer' (the shop only) or 'staff' (staff screens); null in a browser
const AppMode = Native && typeof Native.appMode === 'function' ? Native.appMode() : null;
const FixedStore = Native && typeof Native.fixedStore === 'function' ? Native.fixedStore() : false;
const roleLabel = r => (Core.ROLES[r] || {}).label || r;
const can = perm => Core.can(S.me, perm);

// ================= API (real server, or the same store rules running in this browser) =================
const DEMO_KEY = 'sk_demo_v2';
const Demo = {
  // Used when no StoreKart server is reachable (e.g. the hosted preview). Everything lives in this browser.
  env: null, core: null,
  init() {
    const blank = { config: null, users: [], products: [], orders: [], orderSeq: 1000 };
    this.env = {
      db: ls.get(DEMO_KEY, null) || blank,
      save: () => ls.set(DEMO_KEY, this.env.db),
      // demo only — not a secure hash; the real server uses scrypt
      hash(pw, salt = Math.random().toString(36).slice(2, 10)) { let h = 5381; for (const ch of salt + pw) h = ((h << 5) + h + ch.charCodeAt(0)) >>> 0; return { salt, hash: h.toString(16) }; },
      id: uid,
      makeToken: u => 'demo.' + u.id + '.' + u.salt.slice(0, 8),
      makeCustToken: c => 'demoC.' + c.id + '.' + c.salt.slice(0, 8),
      saveUpload: dataUrl => dataUrl,
      emit: (ev, data) => setTimeout(() => onStaffEvent(ev, data), 50),
    };
    this.core = Core.createCore(this.env);
    window.addEventListener('storage', e => { if (e.key === DEMO_KEY) { this.env.db = ls.get(DEMO_KEY, this.env.db); onStaffEvent('sync', {}); } });
  },
  call(method, path, body) {
    const tok = ls.get('sk_token') || '';
    const [, uidPart, saltPart] = tok.split('.');
    const u = this.env.db.users.find(x => x.id === uidPart);
    const userId = u && u.salt.slice(0, 8) === saltPart ? u.id : null;
    const [, cid, csalt] = String(ls.get('sk_ctoken') || '').split('.');
    const cu = (this.env.db.customers || []).find(x => x.id === cid);
    const custId = cu && cu.salt.slice(0, 8) === csalt ? cu.id : null;
    try { return JSON.parse(JSON.stringify(this.core.handle({ method, path, body: body ? JSON.parse(JSON.stringify(body)) : {}, userId, custId }))); }
    catch (e) { const er = new Error(e.message); er.status = e.status || 500; throw er; }
  },
  // sample team so every role can be tried in the preview
  seedStaff() {
    const team = [['Meena (Owner)', 'owner', 'owner'], ['Rahul', 'rahul', 'manager'], ['Suresh', 'suresh', 'cashier'], ['Ramesh', 'ramesh', 'delivery'], ['Vijay', 'vijay', 'delivery']];
    for (const [name, username, role] of team) try { this.call('POST', '/api/users', { name, username, role, password: '1234', phone: '98' + Math.floor(10000000 + Math.random() * 89999999) }); } catch {}
  },
};

const Api = {
  demo: false,
  async detect() {
    try {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 2500);
      const r = await fetch('api/health', { signal: ctl.signal }); clearTimeout(t);
      const j = await r.json(); this.demo = !j.ok;
    } catch { this.demo = true; }
    if (this.demo) Demo.init();
  },
  async call(method, path, body) {
    if (this.demo) return Demo.call(method, path, body);
    const headers = { 'Content-Type': 'application/json' };
    const tok = ls.get('sk_token'); if (tok) headers.Authorization = 'Bearer ' + tok;
    const ctok = ls.get('sk_ctoken'); if (ctok) headers['X-Customer'] = ctok; // shopper signed in with phone + PIN
    const r = await fetch(path.slice(1), { method, headers, body: body ? JSON.stringify(body) : undefined });
    let j = {}; try { j = await r.json(); } catch {}
    if (!r.ok) { const e = new Error(j.error || 'Network error'); e.status = r.status; throw e; }
    return j;
  },
  get: p => Api.call('GET', p), post: (p, b) => Api.call('POST', p, b || {}), put: (p, b) => Api.call('PUT', p, b), patch: (p, b) => Api.call('PATCH', p, b), del: p => Api.call('DELETE', p),
};

// ================= state =================
const S = {
  cfg: null, products: [], cart: ls.get('sk_cart', []),
  cat: 'All', q: '', vegOnly: false,
  mode: null, wiz: null,
  orders: [], orderFilter: 'active', me: ls.get('sk_user', null), staff: [],
  // quick commerce
  cust: ls.get('sk_cust', null), custMe: null, loc: ls.get('sk_loc', null), svc: null, offers: [], coupon: '', useWallet: true, speed: 'express',
};
const saveCart = () => ls.set('sk_cart', S.cart);
const cartCount = () => S.cart.reduce((s, i) => s + i.qty, 0);
const L = k => (S.cfg && S.cfg.labels && S.cfg.labels[k]) || { variant: 'Option', option2: 'Colour', addons: 'Extras', product: 'item', products: 'Shop', pickup: 'Pickup', cta: 'Add' }[k];
const MODE_NAMES = () => ({ delivery: 'Delivery', pickup: L('pickup') || 'Pickup', dinein: 'Dine-in' });

function applyTheme(color) {
  document.documentElement.style.setProperty('--brand', color || '#e23744');
  const m = $('meta[name=theme-color]'); if (m) m.content = color || '#e23744';
}

async function loadStore() {
  S.cfg = await Api.get('/api/config');
  if (S.cfg.configured) {
    S.products = await Api.get('/api/products');
    applyTheme(S.cfg.color);
    document.title = S.cfg.name || 'Online Store';
    // drop cart items whose products were removed
    S.cart = S.cart.filter(i => S.products.some(p => p.id === i.productId)); saveCart();
    if (Core.quickOn(S.cfg)) { try { S.offers = await Api.get('/api/offers'); } catch { S.offers = []; } }
  }
}

// ================= router =================
const app = () => $('#app');
function route() {
  const h = location.hash.replace(/^#\/?/, '');
  const [a, b] = h.split('/');
  closeModal();
  window.scrollTo(0, 0);
  stopPolling();
  if (!S.cfg.configured) return renderWizard();
  if (AppMode === 'customer' && (a === 'admin' || a === 'kiosk')) return renderCustomerAppOnly();
  document.body.classList.toggle('kiosk-mode', a === 'kiosk');
  if (a === 'kiosk') return renderKiosk();
  document.body.classList.toggle('quick-mode', quick() && a !== 'admin');
  if (a === 'admin') return renderAdmin(b || 'orders', h.split('/').slice(2).join('/'));
  if (a === 'cart' || a === 'checkout') return quick() ? renderQuickCheckout() : a === 'cart' ? renderCart() : renderCheckout();
  if (a === 'c' && quick()) return renderQuickCategory(decodeURIComponent(b || ''));
  if (a.startsWith('account')) { const m = a.match(/ref=([A-Za-z0-9]+)/); if (m) { ls.set('sk_ref', m[1].toUpperCase()); S.accTab = 'join'; } return renderAccount(); }
  if (a === 'order' && b) return renderOrder(b);
  if (a === 'orders') return renderMyOrders();
  if (a === 'invoice' && b) return renderInvoice(b);
  return renderStore();
}
window.addEventListener('hashchange', route);
const go = h => { if (location.hash === h) route(); else location.hash = h; };

let pollTimer = null;
const stopPolling = () => { clearInterval(pollTimer); pollTimer = null; };

// ================= setup wizard =================
const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const GST_RATES = [0, 5, 12, 18, 28];
const COLORS = ['#e23744', '#f97316', '#c2410c', '#ca8a04', '#0c8a3e', '#0f766e', '#0891b2', '#1d4ed8', '#6c4ce0', '#c026d3', '#be185d', '#1b1d21'];

function renderWizard() {
  const w = S.wiz || (S.wiz = { step: 1, type: null, cfg: null, samples: true });
  const steps = `<div class="steps">${[1, 2, 3, 4].map(i => `<i class="${i <= w.step ? 'on' : ''}"></i>`).join('')}</div>`;
  let body = '';
  if (w.step === 1) {
    body = `
      <h2>What kind of shop is this?</h2>
      <p class="muted">This sets up the right menu style, wording and sample items. You can change everything later.</p>
      <div class="types">${Object.entries(PRESETS).map(([k, p]) => `
        <button class="type ${w.type === k ? 'on' : ''}" data-act="wizType" data-k="${k}" style="${w.type === k ? `--brand:${p.color}` : ''}">
          <div class="e">${p.emoji}</div><div class="n">${esc(p.label)}</div><div class="d">${esc(p.blurb)}</div>
        </button>`).join('')}</div>
      <div class="wiz-nav"><span class="spacer"></span><button class="btn primary lg" data-act="wizNext" ${w.type ? '' : 'disabled'}>Continue →</button></div>`;
  } else if (w.step === 2) {
    const c = w.cfg;
    body = `
      <h2>Your store details</h2>
      <p class="muted">Customers see these on your store page.</p>
      <div class="card stack">
        <label class="f"><span>Store name *</span><input type="text" id="w-name" value="${esc(c.name || '')}" placeholder="e.g. ${w.type === 'food' ? 'Burger Junction' : w.type === 'clothing' ? 'Style Street' : w.type === 'grocery' ? 'Sharma Kirana Store' : 'My Store'}"></label>
        <label class="f"><span>Tagline</span><input type="text" id="w-tag" value="${esc(c.tagline || '')}"></label>
        <div class="grid2">
          <label class="f"><span>WhatsApp / phone number *</span><input type="tel" id="w-phone" value="${esc(c.phone || '')}" placeholder="10-digit mobile number"></label>
          <label class="f"><span>Logo emoji</span><input type="text" id="w-emoji" value="${esc(c.logoEmoji || '')}" maxlength="4"></label>
        </div>
        <label class="f"><span>Shop address</span><textarea id="w-addr" placeholder="Shown to customers for pickup">${esc(c.address || '')}</textarea></label>
        ${['food', 'bakery', 'grocery'].includes(w.type) ? `<label class="f"><span>FSSAI licence number (printed on every bill)</span><input type="text" id="w-fssai" value="${esc(c.fssai || '')}" inputmode="numeric" maxlength="14" placeholder="14-digit number"></label>` : ''}
        <div><span class="small" style="font-weight:600">Brand colour</span>
          <div class="swatches" style="margin-top:8px">${COLORS.map(col => `<button class="swatch ${c.color === col ? 'on' : ''}" style="background:${col}" data-act="wizColor" data-c="${col}" aria-label="${col}"></button>`).join('')}
          <input type="color" id="w-color" value="${esc(c.color)}" style="width:40px;height:34px;border:0;background:none;padding:0"></div></div>
      </div>
      <div class="wiz-nav"><button class="btn lg" data-act="wizBack">← Back</button><span class="spacer"></span><button class="btn primary lg" data-act="wizNext">Continue →</button></div>`;
  } else if (w.step === 3) {
    const c = w.cfg, mn = MODE_NAMES();
    body = `
      <h2>How do customers order?</h2>
      <div class="card stack">
        <div><b>Order types</b><div class="row wrap" style="margin-top:8px">
          ${['delivery', 'pickup', 'dinein'].map(m => `<label class="check ${c.modes.includes(m) ? 'on' : ''}"><input type="checkbox" class="w-mode" value="${m}" ${c.modes.includes(m) ? 'checked' : ''}><span>${m === 'pickup' ? esc(c.labels.pickup) : mn[m]}</span></label>`).join('')}
        </div></div>
        <div class="grid3">
          <label class="f"><span>Delivery charge (₹)</span><input type="number" id="w-fee" value="${c.delivery.fee}" min="0"></label>
          <label class="f"><span>Free delivery above (₹)</span><input type="number" id="w-free" value="${c.delivery.freeAbove}" min="0"></label>
          <label class="f"><span>Minimum order (₹)</span><input type="number" id="w-min" value="${c.delivery.minOrder}" min="0"></label>
        </div>
        <label class="f"><span>Delivery time shown to customers</span><input type="text" id="w-eta" value="${esc(c.delivery.eta)}"></label>
        ${['grocery', 'general', 'bakery', 'food'].includes(w.type) ? `<label class="check ${c.quick && c.quick.enabled ? 'on' : ''}"><input type="checkbox" id="w-quick" ${c.quick && c.quick.enabled ? 'checked' : ''}><span><b>⚡ Quick delivery app (like Blinkit / Instamart)</b><br><span class="small muted">App-style shop with categories, “Delivery in 15 minutes”, delivery radius, coupons, wallet cashback and refer-a-friend. Set the shop's location later in Settings.</span></span></label>` : ''}
        <div><b>Payment</b><div class="stack" style="margin-top:8px">
          <label class="check ${c.payments.includes('cod') ? 'on' : ''}"><input type="checkbox" class="w-pay" value="cod" ${c.payments.includes('cod') ? 'checked' : ''}><span>Cash / pay on delivery or at counter</span></label>
          <label class="check ${c.payments.includes('upi') ? 'on' : ''}"><input type="checkbox" class="w-pay" value="upi" ${c.payments.includes('upi') ? 'checked' : ''}><span>UPI (GPay, PhonePe, Paytm) — customer pays straight to your UPI ID</span></label>
          <label class="f"><span>Your UPI ID</span><input type="text" id="w-upi" value="${esc(c.upiId)}" placeholder="yourname@okaxis"></label>
        </div></div>
        <div><b>Is GST applicable to your shop?</b><div class="row wrap" style="margin-top:8px">
          <label class="check ${c.tax.enabled ? 'on' : ''}"><input type="radio" name="w-gst" value="yes" ${c.tax.enabled ? 'checked' : ''}><span>Yes — I'm GST registered</span></label>
          <label class="check ${!c.tax.enabled ? 'on' : ''}"><input type="radio" name="w-gst" value="no" ${!c.tax.enabled ? 'checked' : ''}><span>No</span></label></div>
          <div id="w-gst-box" class="stack ${c.tax.enabled ? '' : 'hidden'}" style="margin-top:10px">
            <label class="f"><span>GSTIN *</span><input type="text" id="w-gstin" value="${esc(c.tax.gstin || '')}" maxlength="15" placeholder="e.g. 08ABCDE1234F1Z5" style="text-transform:uppercase"></label>
            <div class="grid2"><label class="f"><span>Usual GST rate</span><select id="w-rate">${[0, 5, 12, 18, 28].map(r => `<option value="${r}" ${+c.tax.rate === r ? 'selected' : ''}>${r}%</option>`).join('')}</select></label>
            <label class="f"><span>Your prices…</span><select id="w-incl"><option value="0" ${c.tax.inclusive === false ? 'selected' : ''}>Don't include GST — add it on the bill</option><option value="1" ${c.tax.inclusive !== false ? 'selected' : ''}>Already include GST</option></select></label></div>
            <div class="small muted">${w.type === 'food' ? 'Most restaurants and fast food outlets charge 5% GST (2.5% CGST + 2.5% SGST).' : 'You can set a different GST rate and HSN code for each item later.'}</div>
          </div></div>
      </div>
      <div class="wiz-nav"><button class="btn lg" data-act="wizBack">← Back</button><span class="spacer"></span><button class="btn primary lg" data-act="wizNext">Continue →</button></div>`;
  } else {
    const pr = PRESETS[w.type];
    body = `
      <h2>Almost done</h2>
      <div class="card stack">
        <label class="check ${w.samples ? 'on' : ''}"><input type="checkbox" id="w-samples" ${w.samples ? 'checked' : ''}><span><b>Add ${pr.products.length} sample ${esc(pr.labels.product)}s</b><br><span class="small muted">${esc(pr.products.slice(0, 4).map(p => p.name).join(', '))}… — edit prices and photos later, or delete them.</span></span></label>
        <div class="small muted">Categories: ${esc(w.cfg.categories.join(' · '))}</div>
        <div class="small" style="font-weight:700">Your admin login — you'll add manager, cashier and delivery boy logins after this.</div>
        <div class="grid2"><label class="f"><span>Your name *</span><input type="text" id="w-aname" value="${esc(w.aname || '')}" placeholder="e.g. Bharat"></label>
        <label class="f"><span>Login name *</span><input type="text" id="w-auser" value="${esc(w.auser || 'admin')}" autocapitalize="none"></label></div>
        <label class="f"><span>Password * (at least 6 characters)</span><input type="password" id="w-pw" autocomplete="new-password"></label>
        <label class="f"><span>Type it again</span><input type="password" id="w-pw2" autocomplete="new-password"></label>
      </div>
      <div class="wiz-nav"><button class="btn lg" data-act="wizBack">← Back</button><span class="spacer"></span><button class="btn primary lg" data-act="wizFinish">🚀 Launch my store</button></div>`;
  }
  app().innerHTML = `<div class="wizard"><div class="narrow" style="max-width:760px">
    <div class="wiz-head"><div class="mark">🛍️</div><h1>Set up your online store</h1>${steps}</div>${body}</div></div>`;
  if (w.step === 3) {
    $$('.w-mode, .w-pay, #w-quick').forEach(i => i.addEventListener('change', () => i.closest('.check').classList.toggle('on', i.checked)));
    $$('input[name=w-gst]').forEach(i => i.addEventListener('change', () => { $$('input[name=w-gst]').forEach(x => x.closest('.check').classList.toggle('on', x.checked)); $('#w-gst-box').classList.toggle('hidden', i.value !== 'yes' || !i.checked); }));
  }
  if (w.step === 4) $('#w-samples').addEventListener('change', e => { w.samples = e.target.checked; e.target.closest('.check').classList.toggle('on', w.samples); });
  if (w.step === 2) $('#w-color').addEventListener('input', e => { readWizStep(); w.cfg.color = e.target.value; applyTheme(w.cfg.color); $$('.swatch').forEach(s => s.classList.remove('on')); });
}
function readWizStep() {
  const w = S.wiz, c = w.cfg;
  if (w.step === 2) {
    c.name = $('#w-name').value.trim(); c.tagline = $('#w-tag').value.trim(); c.phone = $('#w-phone').value.trim();
    c.logoEmoji = $('#w-emoji').value.trim(); c.address = $('#w-addr').value.trim();
    if ($('#w-fssai')) c.fssai = $('#w-fssai').value.replace(/\s/g, '');
  }
  if (w.step === 3) {
    c.modes = $$('.w-mode:checked').map(i => i.value);
    c.payments = $$('.w-pay:checked').map(i => i.value);
    c.upiId = $('#w-upi').value.trim();
    c.tax = { enabled: ($('input[name=w-gst]:checked') || {}).value === 'yes', gstin: $('#w-gstin').value.trim().toUpperCase(), rate: +$('#w-rate').value, inclusive: $('#w-incl').value === '1' };
    if ($('#w-quick')) c.quick = Object.assign({}, c.quick, { enabled: $('#w-quick').checked });
    c.delivery = Object.assign({}, c.delivery, { fee: +$('#w-fee').value || 0, freeAbove: +$('#w-free').value || 0, minOrder: +$('#w-min').value || 0, eta: $('#w-eta').value.trim() });
  }
}
const wizActions = {
  wizType(el) { const k = el.dataset.k; S.wiz.type = k; S.wiz.cfg = presetConfig(k); applyTheme(PRESETS[k].color); renderWizard(); },
  wizColor(el) { readWizStep(); S.wiz.cfg.color = el.dataset.c; applyTheme(el.dataset.c); renderWizard(); },
  wizBack() { readWizStep(); S.wiz.step--; renderWizard(); },
  wizNext() {
    readWizStep();
    const w = S.wiz, c = w.cfg;
    if (w.step === 2) {
      if (!c.name) return toast('Please enter your store name', 'bad');
      if (c.fssai && !/^\d{14}$/.test(c.fssai)) return toast('FSSAI licence number has 14 digits (or leave it empty for now)', 'bad');
      if (c.phone.replace(/\D/g, '').length < 10) return toast('Please enter a 10-digit phone number', 'bad');
    }
    if (w.step === 3) {
      if (!c.modes.length) return toast('Pick at least one order type', 'bad');
      if (!c.payments.length) return toast('Pick at least one payment method', 'bad');
      if (c.payments.includes('upi') && !/^[\w.\-]+@[\w]+$/.test(c.upiId)) return toast('Enter a valid UPI ID like name@okaxis', 'bad');
      if (c.tax.enabled && !GSTIN_RE.test(c.tax.gstin)) return toast('Enter your 15-character GSTIN (e.g. 08ABCDE1234F1Z5)', 'bad');
    }
    w.step++; renderWizard(); window.scrollTo(0, 0);
  },
  async wizFinish(el) {
    const pw = $('#w-pw').value, pw2 = $('#w-pw2').value;
    if (pw.length < 6) return toast('Password must be at least 6 characters', 'bad');
    if (pw !== pw2) return toast('The two passwords don’t match', 'bad');
    const aname = $('#w-aname').value.trim(), auser = $('#w-auser').value.trim();
    if (!aname) return toast('Please enter your name', 'bad');
    el.disabled = true;
    try {
      const r = await Api.post('/api/setup', { password: pw, adminName: aname, username: auser || 'admin', config: S.wiz.cfg, products: S.wiz.samples ? presetProducts(S.wiz.type) : [], coupons: S.wiz.cfg.quick && S.wiz.cfg.quick.enabled ? (PRESETS[S.wiz.type].coupons || [{ code: 'WELCOME50', kind: 'flat', value: 50, minOrder: 299, firstOrder: true, perUser: 1 }]) : [] });
      ls.set('sk_token', r.token); ls.set('sk_user', r.user); S.me = r.user; ls.set('sk_last_user', r.user.username);
      if (Api.demo) Demo.seedStaff();
      S.wiz = null; S.cart = []; saveCart();
      await loadStore();
      toast('Your store is live! 🎉', 'ok');
      go(Api.demo ? '#/admin/orders' : '#/admin/staff');
    } catch (e) { toast(e.message, 'bad'); el.disabled = false; }
  },
};

// ================= storefront =================
function storeHeader(back) {
  const c = S.cfg, n = cartCount();
  return `<header class="topbar"><div class="wrap-page inner">
    ${back ? `<a class="icon-btn" href="${back}" aria-label="Back">←</a>` : ''}
    <a href="#/" class="row" style="text-decoration:none;gap:10px;min-width:0">
      <div class="logo">${c.logoImage ? `<img src="${esc(c.logoImage)}" alt="">` : esc(c.logoEmoji || '🛍️')}</div>
      <div style="min-width:0"><div class="store-name">${esc(c.name)}</div>
      <div class="small" style="color:${c.isOpen ? 'var(--ok)' : 'var(--bad)'};font-weight:600">${c.isOpen ? '● Open now' : '● Closed'}</div></div>
    </a>
    <span class="spacer"></span>
    <a class="icon-btn" href="#/orders" title="My orders">🧾</a>
    <a class="icon-btn cart-btn" href="#/cart" title="Cart">🛒${n ? `<span class="badge">${n}</span>` : ''}</a>
  </div></header>
  ${c.isOpen ? '' : `<div class="closed-bar"><div class="wrap-page">We're not taking orders right now${c.hours && c.hours.enabled ? ` — open ${esc(c.hours.open)} to ${esc(c.hours.close)}` : ''}. You can still browse.</div></div>`}`;
}

function qtyInCart(pid) { return S.cart.filter(i => i.productId === pid).reduce((s, i) => s + i.qty, 0); }
function hasChoices(p) { return (p.variants && p.variants.length > 1) || (p.options2 && p.options2.length) || (p.addons && p.addons.length); }
function fromPrice(p) {
  const inS = (p.variants || []).filter(v => v.inStock !== false);
  return inS.length ? Math.min(...inS.map(v => v.price)) : (p.variants && p.variants.length ? p.variants[0].price : p.price);
}
function pctOff(p) { const pr = p.variants && p.variants.length ? p.variants[0].price : p.price; return p.mrp && p.mrp > pr ? Math.round((1 - pr / p.mrp) * 100) : 0; }

function productCard(p) {
  const c = S.cfg, q = qtyInCart(p.id), off = pctOff(p);
  const unit = p.unit || (p.variants && p.variants.length === 1 ? p.variants[0].name : p.variants && p.variants.length ? `${p.variants.length} ${L('variant').toLowerCase()}s` : '');
  let ctl;
  if (!p.inStock) ctl = `<span class="small muted">Sold out</span>`;
  else if (q && !hasChoices(p)) ctl = `<div class="stepper" data-stop><button data-act="dec" data-id="${p.id}">−</button><span>${q}</span><button data-act="inc" data-id="${p.id}">+</button></div>`;
  else ctl = `<button class="add-btn" data-act="${hasChoices(p) ? 'open' : 'quickAdd'}" data-id="${p.id}">${q ? `${q} in cart +` : esc(L('cta') || 'Add')}</button>`;
  return `<div class="pcard" data-act="open" data-id="${p.id}">
    <div class="pimg">${imgOrEmoji(p)}${off && c.features && c.features.mrp !== false ? `<span class="off">${off}% OFF</span>` : ''}${p.inStock ? '' : '<div class="oos">Out of stock</div>'}</div>
    <div class="pbody">
      <div class="row" style="gap:6px;align-items:flex-start">${c.features && c.features.veg && p.veg != null ? `<span class="veg-dot ${p.veg ? '' : 'nv'}" style="margin-top:3px"></span>` : ''}<div class="pname">${esc(p.name)}</div></div>
      ${unit ? `<div class="punit">${esc(unit)}</div>` : ''}
      <div class="pfoot"><div><span class="price">${rupee(fromPrice(p))}</span>${p.mrp && p.mrp > fromPrice(p) ? `<span class="mrp">${rupee(p.mrp)}</span>` : ''}</div>${ctl}</div>
    </div></div>`;
}

function renderStore() {
  if (quick()) return renderQuickHome();
  const c = S.cfg;
  const cats = ['All', ...c.categories.filter(cat => S.products.some(p => p.category === cat))];
  if (S.products.some(p => !c.categories.includes(p.category))) cats.push('Other');
  if (!cats.includes(S.cat)) S.cat = 'All';
  const q = S.q.toLowerCase();
  let list = S.products.filter(p => (!q || (p.name + ' ' + (p.description || '') + ' ' + p.category).toLowerCase().includes(q)) && (!S.vegOnly || p.veg === true));
  const featured = !q && S.cat === 'All' ? list.filter(p => p.featured) : [];
  let sections;
  if (S.cat === 'All') {
    sections = cats.slice(1).map(cat => ({ cat, items: list.filter(p => cat === 'Other' ? !c.categories.includes(p.category) : p.category === cat) })).filter(s => s.items.length);
  } else {
    sections = [{ cat: S.cat, items: list.filter(p => S.cat === 'Other' ? !c.categories.includes(p.category) : p.category === S.cat) }];
  }
  const d = c.delivery || {};
  const meta = [
    c.modes.includes('delivery') && d.eta ? `🛵 ${esc(d.eta)}` : '',
    c.modes.includes('delivery') && d.freeAbove ? `Free delivery above ${rupee(d.freeAbove)}` : '',
    c.modes.includes('delivery') && d.minOrder ? `Min. order ${rupee(d.minOrder)}` : '',
    c.modes.includes('pickup') ? `🏬 ${esc(L('pickup'))}` : '',
    c.modes.includes('dinein') ? '🍽️ Dine-in' : '',
  ].filter(Boolean);
  const n = cartCount(), total = n ? priceCart(c, S.products, S.cart, null).subtotal : 0;
  app().innerHTML = `${storeHeader()}
    <section class="hero"><div class="wrap-page inner"><h1>${esc(c.name)}</h1><p>${esc(c.tagline || '')}</p>
      <div class="meta">${meta.map(m => `<span>${m}</span>`).join('')}</div></div></section>
    <div class="wrap-page page-pad">
      <div class="toolbar">
        <div class="search"><input type="search" id="q" placeholder="Search ${esc((L('products') || 'shop').toLowerCase() === 'menu' ? 'the menu' : 'products')}…" value="${esc(S.q)}"></div>
        <div class="chips">
          ${c.features && c.features.veg ? `<button class="chip veg ${S.vegOnly ? 'on' : ''}" data-act="vegOnly">🟢 Veg only</button>` : ''}
          ${cats.map(cat => `<button class="chip ${S.cat === cat ? 'on' : ''}" data-act="cat" data-c="${esc(cat)}">${esc(cat)}</button>`).join('')}
        </div>
      </div>
      ${featured.length ? `<div class="section-title">⭐ Bestsellers</div><div class="grid">${featured.map(productCard).join('')}</div>` : ''}
      ${sections.map(s => `<div class="section-title">${esc(s.cat)}</div><div class="grid">${s.items.map(productCard).join('')}</div>`).join('')}
      ${!sections.length ? `<div class="empty"><div class="big">🔎</div>${S.products.length ? 'Nothing matches your search.' : 'No products yet — check back soon!'}</div>` : ''}
    </div>
    ${storeFooter()}
    ${n ? `<a class="cart-bar" href="#/cart"><span>${n} item${n > 1 ? 's' : ''} · ${rupee(total)}</span><span>View cart →</span></a>` : ''}`;
  const qi = $('#q');
  qi.addEventListener('input', () => { S.q = qi.value; const pos = qi.selectionStart; renderStore(); const n2 = $('#q'); n2.focus(); n2.setSelectionRange(pos, pos); });
}
function storeFooter() {
  const c = S.cfg;
  return `<footer class="store-foot"><div class="wrap-page stack">
    <div class="row wrap" style="gap:24px;align-items:flex-start">
      <div style="flex:1;min-width:220px"><b style="color:var(--ink)">${esc(c.name)}</b>${c.address ? `<div>${esc(c.address)}</div>` : ''}
        ${c.hours && c.hours.enabled ? `<div>Open ${esc(c.hours.open)} – ${esc(c.hours.close)}</div>` : ''}
        ${c.tax && c.tax.enabled && c.tax.gstin ? `<div>GSTIN: ${esc(c.tax.gstin)}</div>` : ''}${c.fssai ? `<div>FSSAI Lic. No.: ${esc(c.fssai)}</div>` : ''}</div>
      <div style="flex:1;min-width:220px">${c.phone ? `<div>📞 <a href="tel:${esc(c.phone)}">${esc(c.phone)}</a></div><div>💬 <a href="${waLink(c.phone, 'Hi ' + c.name + '!')}" target="_blank" rel="noopener">Chat on WhatsApp</a></div>` : ''}
        ${c.policy ? `<div style="margin-top:6px">${esc(c.policy)}</div>` : ''}</div>
    </div>
    ${AppMode === 'customer' ? (FixedStore ? '' : `<div class="small"><a href="#" data-act="changeStore" style="color:var(--muted)">Change store</a></div>`)
      : `<div class="small"><a href="#/admin" style="color:var(--muted)">Staff login</a>${Native ? ` · <a href="#" data-act="openGpsTest" style="color:var(--muted)">App & GPS test</a>${FixedStore ? '' : ` · <a href="#" data-act="changeStore" style="color:var(--muted)">Change store</a>`}` : ''}</div>`}
  </div></footer>`;
}
function waLink(phone, text) {
  let d = String(phone || '').replace(/\D/g, '');
  if (d.length === 10) d = '91' + d;
  return `https://wa.me/${d}?text=${encodeURIComponent(text)}`;
}

// ================= quick commerce storefront (Blinkit / Instamart style) =================
// On when Settings → Quick commerce is switched on. Same products, cart and orders as the normal store.
function quick() { return !!(S.cfg && S.cfg.configured && Core.quickOn(S.cfg)); }
const QC = () => Core.quickCfg(S.cfg);
const CAT_ICONS = { 'Fruits & Vegetables': '🥦', 'Vegetables': '🥕', 'Fruits': '🍎', 'Dairy & Bakery': '🥛', 'Dairy': '🥛', 'Bakery': '🍞', 'Atta, Rice & Dal': '🌾', 'Oil & Masala': '🫙', 'Masala': '🌶️', 'Snacks': '🍿', 'Beverages': '🥤', 'Cold Drinks': '🥤', 'Household': '🧴', 'Cleaning': '🧹', 'Personal Care': '🧼', 'Baby Care': '🍼', 'Sweets': '🍬', 'Chocolates': '🍫', 'Frozen': '🧊', 'Ice Cream': '🍦', 'Meat & Fish': '🐟', 'Eggs': '🥚', 'Pet Care': '🐾', 'Stationery': '✏️', 'Pooja': '🪔', 'Pooja Needs': '🪔', 'Dry Fruits': '🥜', 'Tea & Coffee': '☕', 'Breakfast': '🥣', 'Instant Food': '🍜', 'Sauces & Spreads': '🍯', 'Biscuits': '🍪', 'Combos': '🎁' };
function catIcon(cat) {
  const v = QC().catIcons[cat];
  if (v) return /^(https?:|\/)/.test(v) ? `<img src="${esc(v)}" alt="">` : esc(v);
  if (CAT_ICONS[cat]) return CAT_ICONS[cat];
  const p = S.products.find(x => x.category === cat && (x.image || x.emoji));
  return p ? imgOrEmoji(p) : '🛍️';
}
function storeCats() {
  const c = S.cfg;
  const cats = c.categories.filter(cat => S.products.some(p => p.category === cat));
  if (S.products.some(p => !c.categories.includes(p.category))) cats.push('Other');
  return cats;
}
const inCat = cat => S.products.filter(p => cat === 'Other' ? !S.cfg.categories.includes(p.category) : p.category === cat);
const enc = encodeURIComponent;
const saveLoc = () => ls.set('sk_loc', S.loc);

async function checkService() {
  try { S.svc = await Api.post('/api/serviceable', { geo: S.loc && S.loc.lat != null ? { lat: S.loc.lat, lng: S.loc.lng } : null }); }
  catch { S.svc = null; }
  S.svcAt = Date.now();
  return S.svc;
}
function getGeo() {
  return new Promise((res, rej) => {
    if (Native) {
      window.__skGeo = (lat, lng, acc, err) => lat == null ? rej(new Error(err || 'Could not get your location')) : res({ lat, lng });
      return Native.getLocation('__skGeo');
    }
    if (!navigator.geolocation) return rej(new Error('Location is not available on this device'));
    navigator.geolocation.getCurrentPosition(p => res({ lat: p.coords.latitude, lng: p.coords.longitude }),
      e => rej(new Error(e.code === 1 ? 'Location permission was denied — allow it in your browser settings' : 'Could not get your location')),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
  });
}
const savedAddrs = () => (S.cust && S.custMe ? S.custMe.addresses : ls.get('sk_addrs', [])) || [];

function quickTop(opts = {}) {
  const c = S.cfg, s = S.svc;
  const eta = !c.isOpen ? 'Closed right now' : s && s.ok && s.etaMin ? `Delivery in ${s.etaMin} minutes` : s && s.needGeo ? 'Set your delivery location' : s && !s.ok ? 'Not delivering to this location' : esc(c.name);
  const where = S.loc ? [S.loc.label, S.loc.address].filter(Boolean).join(' · ') || 'Current location' : 'Tap to choose where to deliver';
  const pick = S.products.filter(p => p.inStock);
  const hint = pick.length ? pick[Math.floor(Math.random() * pick.length)].name : 'products';
  return `<header class="q-top"><div class="q-wrap">
    <div class="row" style="gap:8px;align-items:center">
      ${opts.back ? `<a class="icon-btn q-back" href="${opts.back}" aria-label="Back">←</a>` : ''}
      <button class="q-loc" data-act="qLocation">
        <div class="q-store">${c.logoImage ? `<img src="${esc(c.logoImage)}" alt="">` : esc(c.logoEmoji || '🛍️')} ${esc(c.name)}</div>
        <div class="q-eta">${eta}</div>
        <div class="q-where">${esc(where)} <span>▾</span></div>
      </button>
      <a class="q-acc" href="#/orders" title="My orders">🧾</a>
      <a class="q-acc" href="#/account" title="Account & wallet">${S.cust ? esc((S.cust.name || '?')[0].toUpperCase()) : '👤'}</a>
    </div>
    ${opts.noSearch ? '' : `<label class="q-search"><span>🔍</span><input type="search" id="q" placeholder="Search &quot;${esc(hint)}&quot;" value="${esc(S.q)}" autocomplete="off"></label>`}
  </div></header>
  ${c.isOpen ? '' : `<div class="closed-bar"><div class="q-wrap">We're closed right now${c.hours && c.hours.enabled ? ` — open ${esc(c.hours.open)} to ${esc(c.hours.close)}` : ''}. You can still browse.</div></div>`}`;
}
function bindQuickSearch() {
  const qi = $('#q'); if (!qi) return;
  qi.addEventListener('input', () => {
    S.q = qi.value; const pos = qi.selectionStart;
    if (location.hash.replace(/^#\/?/, '') !== '') { history.replaceState(null, '', '#/'); }
    renderQuickHome(true);
    const n2 = $('#q'); n2.focus(); try { n2.setSelectionRange(pos, pos); } catch {}
  });
}
function unitText(p) {
  if (p.combo && p.combo.length) return 'Combo: ' + Core.comboParts(p, S.products).map(c => (c.qty > 1 ? c.qty + '× ' : '') + c.p.name).join(' + ');
  return p.unit || (p.variants && p.variants.length === 1 ? p.variants[0].name : p.variants && p.variants.length ? p.variants[0].name : '');
}
function qctl(p) {
  const q = qtyInCart(p.id);
  if (!p.inStock) return `<span class="q-sold">Sold out</span>`;
  if (hasChoices(p)) return q ? `<button class="q-add on" data-act="open" data-id="${p.id}">${q} added</button>` : `<button class="q-add" data-act="open" data-id="${p.id}">ADD${p.variants.length > 1 ? `<small>${p.variants.length} options</small>` : ''}</button>`;
  if (q) return `<div class="q-step"><button data-act="dec" data-id="${p.id}" aria-label="Remove one">−</button><span>${q}</span><button data-act="inc" data-id="${p.id}" aria-label="Add one">+</button></div>`;
  return `<button class="q-add" data-act="quickAdd" data-id="${p.id}">ADD</button>`;
}
function qcard(p) {
  const off = S.cfg.features && S.cfg.features.mrp === false ? 0 : pctOff(p), price = fromPrice(p);
  const eta = S.svc && S.svc.ok && S.svc.etaMin ? `<span class="q-time">⏱ ${S.svc.etaMin} MINS</span>` : '';
  return `<div class="qcard ${p.inStock ? '' : 'out'}" data-act="open" data-id="${p.id}">
    <div class="q-img">${imgOrEmoji(p)}${off ? `<span class="q-off">${off}%<br>OFF</span>` : ''}${p.combo && p.combo.length ? '<span class="q-combo">COMBO</span>' : ''}</div>
    ${eta}<div class="q-name">${esc(p.name)}</div><div class="q-unit">${esc(unitText(p))}</div>
    <div class="q-foot"><div class="q-price"><b>${rupee(price)}</b>${p.mrp && p.mrp > price ? `<s>${rupee(p.mrp)}</s>` : ''}</div><div class="qctl" data-pid="${p.id}" data-stop>${qctl(p)}</div></div>
  </div>`;
}
const qrail = (title, items, more) => `<section class="q-sec"><div class="q-h"><span>${title}</span>${more ? `<a href="${more}">see all ›</a>` : ''}</div><div class="q-rail">${items.map(qcard).join('')}</div></section>`;
function quickCartBar() {
  const n = cartCount(); if (!n) return '';
  const total = priceCart(S.cfg, S.products, S.cart, null).subtotal;
  const thumbs = S.cart.slice(0, 3).map(i => { const p = S.products.find(x => x.id === i.productId); return p ? `<i>${imgOrEmoji(p)}</i>` : ''; }).join('');
  return `<a class="q-cartbar" href="#/cart"><span class="q-thumbs">${thumbs}</span><span><b>${n} item${n > 1 ? 's' : ''}</b><small>${rupee(total)}${S.svc && S.svc.ok && S.svc.etaMin ? ` · ⚡ ${S.svc.etaMin} min` : ''}</small></span><span class="spacer"></span><b>View cart ›</b></a>`;
}
function refreshQuickCart(pid) {
  const p = S.products.find(x => x.id === pid);
  if (p) $$(`.qctl[data-pid="${pid}"]`).forEach(el => { el.innerHTML = qctl(p); });
  const bar = $('.q-cartbar'), html = quickCartBar();
  if (bar) { if (html) bar.outerHTML = html; else bar.remove(); } else if (html) app().insertAdjacentHTML('beforeend', html);
}
function boughtIds() {
  const ids = ls.get('sk_bought', []).slice();
  if (S.custMe) for (const o of S.custMe.orders || []) for (const id of o.productIds || []) if (!ids.includes(id)) ids.push(id);
  return ids;
}
function matchQ(p, q) { return (p.name + ' ' + (p.description || '') + ' ' + p.category + ' ' + (p.unit || '')).toLowerCase().includes(q); }

function renderQuickHome(fromSearch) {
  const c = S.cfg, q = S.q.trim().toLowerCase(), cats = storeCats(), Q = QC();
  let body;
  if (q) {
    const list = S.products.filter(p => matchQ(p, q)).sort((a, b) => (b.inStock - a.inStock));
    const catHits = cats.filter(cat => cat.toLowerCase().includes(q));
    body = `<section class="q-sec">${catHits.length ? `<div class="q-chips">${catHits.map(cat => `<a class="chip" href="#/c/${enc(cat)}">${catIcon(cat)} ${esc(cat)}</a>`).join('')}</div>` : ''}
      <div class="q-h"><span>${list.length ? `Showing results for “${esc(S.q)}”` : ''}</span></div>
      ${list.length ? `<div class="q-grid">${list.map(qcard).join('')}</div>` : `<div class="empty"><div class="big">🔎</div>No match for “${esc(S.q)}”.<br><span class="small">Try another word, or <a href="${waLink(c.phone, `Hi ${c.name}, do you have ${S.q}?`)}" target="_blank" rel="noopener">ask the store on WhatsApp</a>.</span></div>`}</section>`;
  } else {
    const banners = (Q.banners || []).filter(b => b.title);
    const again = boughtIds().map(id => S.products.find(p => p.id === id)).filter(p => p && p.inStock).slice(0, 12);
    const best = S.products.filter(p => p.featured && p.inStock);
    const deals = S.products.filter(p => p.inStock && pctOff(p) >= 10 && !p.featured).sort((a, b) => pctOff(b) - pctOff(a)).slice(0, 12);
    const combos = S.products.filter(p => p.combo && p.combo.length && p.inStock);
    const offers = S.offers.filter(o => !o.auto || o.minOrder);
    body = `
      ${S.svc && !S.svc.ok && !S.svc.needGeo ? `<div class="q-warn">📍 ${esc(S.svc.reason)} <button class="btn sm" data-act="qLocation">Change</button></div>` : ''}
      ${banners.length ? `<div class="q-banners">${banners.map(bn => `<a class="q-banner" style="--bc:${esc(bn.color || c.color)}" href="${bn.cat ? '#/c/' + enc(bn.cat) : '#/'}"><div><b>${esc(bn.title)}</b><span>${esc(bn.sub || '')}</span>${bn.cat ? '<em>Shop now →</em>' : ''}</div><i>${/^(https?:|\/)/.test(bn.emoji || '') ? `<img src="${esc(bn.emoji)}" alt="">` : esc(bn.emoji || '🛒')}</i></a>`).join('')}</div>` : ''}
      ${offers.length ? `<div class="q-offers">${offers.map(o => `<button class="q-offer" data-act="qCopyCoupon" data-code="${esc(o.code)}"><b>🎟️ ${esc(o.code)}</b><span>${esc(o.title)}</span></button>`).join('')}</div>` : ''}
      ${again.length ? qrail('🔁 Buy again', again) : ''}
      <section class="q-sec"><div class="q-h"><span>Shop by category</span></div>
        <div class="q-cats">${cats.map(cat => `<a class="q-cat" href="#/c/${enc(cat)}"><div class="q-cat-ic">${catIcon(cat)}</div><span>${esc(cat)}</span></a>`).join('')}</div></section>
      ${best.length ? qrail('⭐ Bestsellers', best) : ''}
      ${combos.length ? qrail('🎁 Combo deals', combos) : ''}
      ${deals.length ? qrail('🔥 Top deals', deals) : ''}
      ${cats.map(cat => { const items = inCat(cat); return items.length ? qrail(esc(cat), items.slice(0, 12), '#/c/' + enc(cat)) : ''; }).join('')}
      ${!S.products.length ? `<div class="empty"><div class="big">🛒</div>No products yet — check back soon!</div>` : ''}`;
  }
  const y = window.scrollY;
  app().innerHTML = `${quickTop()}<main class="q-wrap q-main">${body}</main>${storeFooter()}${quickCartBar()}`;
  if (fromSearch) window.scrollTo(0, Math.min(y, 0));
  bindQuickSearch();
  if (!S.svcAt || Date.now() - S.svcAt > 60000) {
    const before = JSON.stringify(S.svc);
    checkService().then(() => { if (JSON.stringify(S.svc) !== before && location.hash.replace(/^#\/?/, '') === '' && !S.q) { const y2 = window.scrollY; renderQuickHome(); window.scrollTo(0, y2); } });
  }
}

function renderQuickCategory(cat) {
  const cats = storeCats();
  if (!cats.includes(cat)) cat = cats[0];
  if (!cat) return go('#/');
  const items = inCat(cat).sort((a, b) => (b.inStock - a.inStock) || (a.sort - b.sort));
  app().innerHTML = `${quickTop({ back: '#/' })}
    <div class="q-wrap q-catpage">
      <nav class="q-side">${cats.map(c2 => `<a href="#/c/${enc(c2)}" class="${c2 === cat ? 'on' : ''}"><div class="q-cat-ic sm">${catIcon(c2)}</div><span>${esc(c2)}</span></a>`).join('')}</nav>
      <main class="q-catmain"><div class="q-h"><span>${esc(cat)}</span><span class="small muted">${items.length} item${items.length === 1 ? '' : 's'}</span></div>
        <div class="q-grid">${items.map(qcard).join('')}</div></main>
    </div>${quickCartBar()}`;
  bindQuickSearch();
  const on = $('.q-side a.on'); if (on) on.scrollIntoView({ block: 'nearest', inline: 'center' });
}

// ---- delivery location ----
function openLocationSheet() {
  const saved = savedAddrs(), Q = QC(), s = S.svc;
  openModal(`<div class="sheet" data-stop><div class="sheet-body stack">
    <div class="row"><h2 style="flex:1;margin:0">Where should we deliver?</h2><button class="icon-btn" data-act="closeModal">✕</button></div>
    <button class="btn primary block lg" data-act="qUseGps">📍 Use my current location</button>
    ${S.loc ? `<div class="q-curloc"><b>Now:</b> ${esc([S.loc.label, S.loc.address].filter(Boolean).join(' · ') || 'Current location')}${s ? `<div class="small ${s.ok ? 'ok-t' : 'bad-t'}">${s.ok ? (s.etaMin ? `✓ We deliver here · about ${s.etaMin} min` : '✓ We deliver here') : esc(s.reason)}</div>` : ''}</div>` : ''}
    ${saved.length ? `<div><b>Saved addresses</b><div class="stack" style="margin-top:8px">${saved.map((a, i) => `<button class="q-addr" data-act="qPickAddr" data-i="${i}"><span class="q-addr-ic">${a.label === 'Work' ? '🏢' : a.label === 'Home' ? '🏠' : '📍'}</span><span style="flex:1;text-align:left"><b>${esc(a.label || 'Address')}</b><br><span class="small muted">${esc([a.address, a.landmark].filter(Boolean).join(', '))}</span></span>${a.geo ? '' : '<span class="small muted">no pin</span>'}</button>`).join('')}</div></div>` : ''}
    ${Q.storeGeo && Q.radiusKm ? `<div class="small muted">We deliver within ${Q.radiusKm} km of ${esc(S.cfg.name)}.${S.cfg.modes.includes('pickup') ? ' Farther away? Choose pickup at checkout.' : ''}</div>` : ''}
  </div></div>`);
}
async function useGpsLocation(el) {
  if (el) { el.disabled = true; el.textContent = 'Finding you…'; }
  try {
    const g = await getGeo();
    S.loc = Object.assign({}, S.loc && !S.loc.label ? S.loc : {}, { lat: g.lat, lng: g.lng, label: '' });
    saveLoc(); await checkService(); closeModal();
    toast(S.svc && S.svc.ok ? (S.svc.etaMin ? `We deliver here in about ${S.svc.etaMin} minutes 🎉` : 'We deliver here 🎉') : (S.svc ? S.svc.reason : 'Location saved'), S.svc && !S.svc.ok ? 'bad' : 'ok');
    route();
  } catch (e) { toast(e.message, 'bad'); if (el) { el.disabled = false; el.textContent = '📍 Use my current location'; } }
}

// ---- cart + checkout on one page (like Blinkit) ----
let quoteTimer = null, quoteSeq = 0;
function quoteBody() {
  const v = S.form || {};
  return { mode: S.mode, items: S.cart.map(i => ({ productId: i.productId, variant: i.variant, option2: i.option2, addons: i.addons, qty: i.qty })),
    coupon: S.coupon, useWallet: !!(S.cust && S.useWallet), geo: S.mode === 'delivery' && S.loc && S.loc.lat != null ? { lat: S.loc.lat, lng: S.loc.lng } : null, phone: v.phone || '' };
}
function refreshQuote() {
  clearTimeout(quoteTimer);
  quoteTimer = setTimeout(async () => {
    const my = ++quoteSeq;
    let r; try { r = await Api.post('/api/quote', quoteBody()); } catch (e) { return; }
    if (my !== quoteSeq) return;
    S.quote = r; fillQuote();
  }, 150);
}
function mrpSaving() {
  return S.cart.reduce((s, i) => { const p = S.products.find(x => x.id === i.productId); if (!p || !p.mrp) return s; const l = lineFor(i, S.products); return l && p.mrp > l.unitPrice ? s + (p.mrp - l.unitPrice) * i.qty : s; }, 0);
}
function quoteBillHtml(r) {
  const c = S.cfg, Q = QC(), save = mrpSaving() + (r.discount || 0) + (S.mode === 'delivery' && !r.deliveryFee && (c.delivery || {}).fee ? c.delivery.fee : 0);
  const smallLeft = r.smallCart && Q.smallCartBelow ? Q.smallCartBelow - r.subtotal : 0;
  return `<div class="bill">
    <div class="r"><span>Items total</span><span>${rupee(r.subtotal)}</span></div>
    ${r.coupon && r.coupon.off ? `<div class="r ok-t"><span>Coupon ${esc(r.coupon.code)}${r.coupon.auto ? ' (auto applied)' : ''}</span><span>−${rupee(r.coupon.off)}</span></div>` : ''}
    ${r.walletUse ? `<div class="r ok-t"><span>Wallet</span><span>−${rupee(r.walletUse)}</span></div>` : ''}
    ${S.mode === 'delivery' ? `<div class="r"><span>Delivery charge${chargeNote(r, 'delivery')}</span><span>${r.deliveryFee ? rupee(r.deliveryFee) : `${(c.delivery || {}).fee ? `<s class="muted">${rupee(c.delivery.fee)}</s> ` : ''}<b class="ok-t">FREE</b>`}</span></div>` : ''}
    ${r.smallCart ? `<div class="r"><span>Small cart fee${chargeNote(r, 'smallcart')}<br><span class="small muted">Add ${rupee(smallLeft)} more to remove it</span></span><span>${rupee(r.smallCart)}</span></div>` : ''}
    ${r.packing ? `<div class="r"><span>Packing${chargeNote(r, 'packing')}</span><span>${rupee(r.packing)}</span></div>` : ''}
    ${taxRowsHtml(r)}
    <div class="r total"><span>Grand total</span><span>${rupee(r.total)}</span></div>
  </div>
  ${save >= 1 ? `<div class="q-save">🎉 You are saving ${rupee(save)} on this order</div>` : ''}
  ${S.mode === 'delivery' && (c.delivery || {}).freeAbove && r.deliveryFee ? `<div class="small muted" style="margin-top:6px">Free delivery above ${rupee(c.delivery.freeAbove)} — add ${rupee(c.delivery.freeAbove - r.subtotal)} more.</div>` : ''}`;
}
function fillQuote() {
  const r = S.quote, c = S.cfg; if (!r || !$('#q-bill')) return;
  $('#q-bill').innerHTML = quoteBillHtml(r);
  const cm = $('#q-coupon-msg');
  if (cm) cm.innerHTML = r.couponMsg ? `<span class="bad-t">${esc(r.couponMsg)}</span>` : r.coupon ? `<span class="ok-t">✓ ${esc(r.coupon.code)} applied — ${esc(r.coupon.title)}${r.coupon.off ? ` · you save ${rupee(r.coupon.off)}` : ''}</span>` : '';
  const wb = $('#q-wallet-amt'); if (wb) wb.textContent = r.walletUse ? `−${rupee(r.walletUse)}` : '';
  const svc = $('#q-svc');
  if (svc) svc.innerHTML = r.service && !r.service.ok ? `<div class="q-warn">📍 ${esc(r.service.reason)} <button class="btn sm" data-act="qLocation">${r.service.needGeo ? 'Set location' : 'Change'}</button></div>` : '';
  const eta = $('#q-eta-line'); if (eta && r.service && r.service.ok && r.service.etaMin) eta.textContent = `Delivery in ${r.service.etaMin} minutes`;
  const d = c.delivery || {};
  const short = S.mode === 'delivery' && d.minOrder && r.subtotal < d.minOrder;
  const blocked = !c.isOpen || short || (S.mode === 'delivery' && r.service && !r.service.ok);
  const btn = $('#q-place');
  if (btn) { btn.disabled = blocked; btn.innerHTML = `<span><b>${rupee(r.total)}</b><small>TOTAL</small></span><span>${!c.isOpen ? 'Store is closed' : short ? `Min. order ${rupee(d.minOrder)}` : 'Place order ›'}</span>`; }
}

function renderQuickCheckout() {
  const c = S.cfg, Q = QC();
  if (!S.cart.length) {
    app().innerHTML = `${quickTop({ back: '#/', noSearch: true })}<div class="narrow"><div class="empty"><div class="big">🛒</div><h2>Your cart is empty</h2><p>Your daily needs are a few taps away.</p><a class="btn primary" href="#/">Start shopping</a></div></div>`;
    return;
  }
  const cust = ls.get('sk_customer', {});
  if (!S.mode || !c.modes.includes(S.mode)) S.mode = c.modes.includes('delivery') ? 'delivery' : c.modes[0];
  if (!Q.express) S.speed = 'scheduled';
  if (!Q.scheduled || !(c.slots || []).length) S.speed = 'express';
  S.form = null;
  const draw = () => {
    const v = S.form || (S.form = { name: (S.cust && S.cust.name) || cust.name || '', phone: (S.cust && S.cust.phone) || cust.phone || '', address: (S.loc && S.loc.address) || cust.address || '', landmark: (S.loc && S.loc.landmark) || cust.landmark || '', pincode: (S.loc && S.loc.pincode) || cust.pincode || '', slot: '', note: '' });
    [['name', '#c-name'], ['phone', '#c-phone'], ['address', '#c-addr'], ['landmark', '#c-land'], ['pincode', '#c-pin'], ['slot', '#c-slot'], ['note', '#c-note']].forEach(([k, id]) => { if ($(id)) v[k] = $(id).value; });
    if ($('#q-coupon')) S.couponDraft = $('#q-coupon').value;
    if (!S.cart.length) return renderQuickCheckout();
    const pr = priceCart(c, S.products, S.cart, S.mode);
    const pay = c.payments || ['cod'];
    const payNow = S.pay && pay.includes(S.pay) ? S.pay : pay[0];
    const s = S.svc, mn = MODE_NAMES();
    const n = cartCount();
    const wallet = Q.wallet.enabled;
    const y = window.scrollY;
    app().innerHTML = `${quickTop({ back: '#/', noSearch: true })}<div class="q-wrap q-co">
      <div id="q-svc"></div>
      ${c.modes.length > 1 ? `<div class="seg">${c.modes.map(m => `<button class="${S.mode === m ? 'on' : ''}" data-act="mode" data-m="${m}">${m === 'delivery' ? '🛵' : m === 'pickup' ? '🏬' : '🍽️'} ${esc(mn[m])}</button>`).join('')}</div>` : ''}
      <div class="card q-ship">
        <div class="row"><div class="q-ship-ic">${S.mode === 'delivery' ? '⚡' : '🏬'}</div><div style="flex:1"><b id="q-eta-line">${S.mode === 'delivery' ? (S.speed === 'scheduled' ? 'Scheduled delivery' : s && s.ok && s.etaMin ? `Delivery in ${s.etaMin} minutes` : 'Quick delivery') : esc(mn[S.mode])}</b><div class="small muted">Shipment of ${n} item${n > 1 ? 's' : ''}</div></div></div>
        ${pr.lines.map((l, i) => { const p = S.products.find(x => x.id === l.productId) || {}; return `<div class="q-line"><div class="thumb">${imgOrEmoji(l)}</div>
          <div style="flex:1;min-width:0"><div class="q-ln">${esc(l.name)}</div><div class="small muted">${esc([l.variant || p.unit, l.option2, ...l.addons.map(a => '+ ' + a.name)].filter(Boolean).join(' · '))}</div>
            <div><b>${rupee(l.total)}</b>${p.mrp && p.mrp > l.unitPrice ? ` <s class="muted small">${rupee(p.mrp * l.qty)}</s>` : ''}</div></div>
          <div class="q-step"><button data-act="cartQty" data-i="${i}" data-d="-1">−</button><span>${l.qty}</span><button data-act="cartQty" data-i="${i}" data-d="1">+</button></div></div>`; }).join('')}
        <a class="q-more" href="#/">+ Missed something? Add more items</a>
      </div>
      ${S.mode === 'delivery' && Q.express && Q.scheduled && (c.slots || []).length ? `<div class="card stack"><b>When should we deliver?</b>
        <div class="seg q-speed"><button class="${S.speed === 'express' ? 'on' : ''}" data-act="qSpeed" data-v="express">⚡ Now${s && s.ok && s.etaMin ? ` · ${s.etaMin} min` : ''}</button><button class="${S.speed === 'scheduled' ? 'on' : ''}" data-act="qSpeed" data-v="scheduled">🗓️ Schedule</button></div>
        ${S.speed === 'scheduled' ? `<select id="c-slot">${c.slots.map(x => `<option ${v.slot === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>` : ''}</div>`
        : S.mode === 'delivery' && S.speed === 'scheduled' ? `<div class="card stack"><b>Delivery time</b><select id="c-slot">${(c.slots || []).map(x => `<option ${v.slot === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></div>` : ''}
      <div class="card stack"><b>🎟️ Offers & coupons</b>
        <div class="row"><input type="text" id="q-coupon" placeholder="Enter coupon code" value="${esc(S.coupon || S.couponDraft || '')}" style="text-transform:uppercase" autocomplete="off">${S.coupon ? `<button class="btn" data-act="qCouponRemove">Remove</button>` : `<button class="btn primary" data-act="qCouponApply">Apply</button>`}</div>
        <div id="q-coupon-msg" class="small"></div>
        ${S.offers.filter(o => !o.auto).length ? `<div class="q-offer-list">${S.offers.filter(o => !o.auto).map(o => `<button class="q-offer sm ${S.coupon === o.code ? 'on' : ''}" data-act="qCouponPick" data-code="${esc(o.code)}"><b>${esc(o.code)}</b><span>${esc(o.title)}</span></button>`).join('')}</div>` : ''}
        ${S.offers.some(o => o.auto) ? `<div class="small muted">Automatic offers are added for you: ${esc(S.offers.filter(o => o.auto).map(o => o.title).join(' · '))}</div>` : ''}
      </div>
      ${wallet ? (S.cust ? `<label class="card q-wallet"><span class="switch"><input type="checkbox" id="q-usewallet" ${S.useWallet ? 'checked' : ''}><i></i></span><span style="flex:1"><b>👛 Use wallet balance</b><br><span class="small muted">You have ${rupee(S.custMe ? S.custMe.wallet : S.cust.wallet || 0)} · up to ${Q.wallet.maxUsePct}% of the order</span></span><b class="ok-t" id="q-wallet-amt"></b></label>`
        : `<a class="card q-wallet" href="#/account"><span style="font-size:22px">👛</span><span style="flex:1"><b>Log in to use your wallet</b><br><span class="small muted">${Q.wallet.cashbackPct ? `Get ${Q.wallet.cashbackPct}% cashback on every order` : 'Save addresses and reorder in one tap'}${Q.referral.enabled && Q.referral.friendReward ? ` · ₹${Q.referral.friendReward} with a friend's code` : ''}</span></span><b>›</b></a>`) : ''}
      <div class="card stack"><b>${S.mode === 'delivery' ? '📍 Delivery address' : '🙋 Your details'}</b>
        ${S.mode === 'delivery' ? `<button class="q-addr" data-act="qLocation"><span class="q-addr-ic">${S.loc && S.loc.lat != null ? '📍' : '❗'}</span><span style="flex:1;text-align:left">${S.loc && S.loc.lat != null ? `<b>Location pinned ✓</b><br><span class="small muted">${esc([S.loc.label, S.loc.address].filter(Boolean).join(' · ') || 'Your current location')}</span>` : `<b>Set your location</b><br><span class="small muted">So the delivery boy can find you${Q.storeGeo ? ' (needed to check delivery)' : ''}</span>`}</span><b>Change</b></button>` : ''}
        <div class="grid2"><label class="f"><span>Name *</span><input type="text" id="c-name" value="${esc(v.name)}" autocomplete="name"></label>
          <label class="f"><span>Mobile number *</span><input type="tel" id="c-phone" value="${esc(v.phone)}" autocomplete="tel" inputmode="tel"></label></div>
        ${S.mode === 'delivery' ? `<label class="f"><span>House / flat no., street, area *</span><textarea id="c-addr" autocomplete="street-address" style="min-height:60px">${esc(v.address)}</textarea></label>
          <div class="grid2"><label class="f"><span>Landmark</span><input type="text" id="c-land" value="${esc(v.landmark)}"></label><label class="f"><span>Pincode</span><input type="text" id="c-pin" value="${esc(v.pincode)}" inputmode="numeric" maxlength="6"></label></div>` : ''}
        ${S.mode === 'pickup' && c.address ? `<div class="pill">📍 Pick up from: ${esc(c.address)}</div>` : ''}
        <label class="f"><span>Note for the store / delivery boy</span><input type="text" id="c-note" value="${esc(v.note)}" placeholder="e.g. ring the bell, call on arrival"></label>
      </div>
      <div class="card stack"><b>💳 Pay with</b>
        ${pay.map(p => `<label class="opt ${payNow === p ? 'on' : ''}"><input type="radio" name="pay" value="${p}" ${payNow === p ? 'checked' : ''}><span style="flex:1">${p === 'upi' ? '📲 UPI — GPay / PhonePe / Paytm (QR after ordering)' : S.mode === 'delivery' ? '💵 Cash on delivery' : '💵 Pay at the counter'}</span></label>`).join('')}
      </div>
      <div class="card"><b>🧾 Bill details</b><div id="q-bill" style="margin-top:8px">${quoteBillHtml(Object.assign({}, pr, S.quote && S.quote.subtotal === pr.subtotal ? { discount: S.quote.discount, coupon: S.quote.coupon, walletUse: S.quote.walletUse, total: S.quote.total } : {}))}</div></div>
      <p class="small muted" style="text-align:center">Cancellation: you can cancel by calling the store before the order is packed.</p>
    </div>
    <div class="q-paybar"><button class="q-place" id="q-place" data-act="qPlace"><span><b>${rupee(pr.total)}</b><small>TOTAL</small></span><span>Place order ›</span></button></div>`;
    window.scrollTo(0, y);
    $$('input[name=pay]').forEach(i => i.onchange = () => { S.pay = i.value; draw(); });
    const uw = $('#q-usewallet'); if (uw) uw.onchange = () => { S.useWallet = uw.checked; refreshQuote(); };
    const cp = $('#q-coupon'); if (cp) cp.onkeydown = e => { if (e.key === 'Enter') actions.qCouponApply(); };
    const ph = $('#c-phone'); if (ph) ph.onchange = () => { S.form.phone = ph.value; refreshQuote(); };
    refreshQuote();
  };
  S.drawCheckout = draw;
  draw();
  if (S.cust && !S.custMe) loadCustMe().then(() => location.hash.startsWith('#/cart') && draw());
  if (!S.svcAt || Date.now() - S.svcAt > 60000) checkService().then(() => location.hash.startsWith('#/cart') && draw());
}

async function placeQuickOrder(btn) {
  const val = id => ($(id) ? $(id).value.trim() : '');
  const c = S.cfg, Q = QC();
  const customer = { name: val('#c-name'), phone: val('#c-phone'), address: val('#c-addr'), landmark: val('#c-land'), pincode: val('#c-pin'),
    geo: S.mode === 'delivery' && S.loc && S.loc.lat != null ? { lat: S.loc.lat, lng: S.loc.lng } : null };
  if (!customer.name) return toast('Please enter your name', 'bad');
  if (customer.phone.replace(/\D/g, '').length < 10) return toast('Please enter a valid mobile number', 'bad');
  if (S.mode === 'delivery' && !customer.address) { $('#c-addr').focus(); return toast('Please enter your house / street address', 'bad'); }
  if (S.mode === 'delivery' && Q.storeGeo && !customer.geo) { openLocationSheet(); return toast('Please set your location first', 'bad'); }
  if (S.coupon && S.quote && S.quote.couponMsg) return toast(S.quote.couponMsg, 'bad');
  btn.disabled = true;
  try {
    const speed = S.mode === 'delivery' ? S.speed : null;
    const r = await Api.post('/api/orders', {
      customer, mode: S.mode, speed, slot: speed === 'scheduled' ? val('#c-slot') : '', note: val('#c-note'),
      coupon: S.coupon, useWallet: !!(S.cust && S.useWallet),
      payment: ($('input[name=pay]:checked') || {}).value || 'cod',
      items: S.cart.map(i => ({ productId: i.productId, variant: i.variant, option2: i.option2, addons: i.addons, qty: i.qty, note: i.note })),
    });
    const { geo, ...keep } = customer; ls.set('sk_customer', Object.assign(ls.get('sk_customer', {}), keep));
    if (S.mode === 'delivery') { S.loc = Object.assign({}, S.loc, { address: customer.address, landmark: customer.landmark, pincode: customer.pincode }); saveLoc(); rememberAddress(customer); }
    const mine = ls.get('sk_my_orders', []); mine.unshift({ id: r.id, number: r.number, total: r.total, at: new Date().toISOString() }); ls.set('sk_my_orders', mine.slice(0, 30));
    const bought = [...new Set(S.cart.map(i => i.productId).concat(ls.get('sk_bought', [])))].slice(0, 40); ls.set('sk_bought', bought);
    S.cart = []; saveCart(); S.coupon = ''; S.couponDraft = ''; S.quote = null;
    S.products = await Api.get('/api/products');
    if (S.cust) loadCustMe();
    go('#/order/' + r.id + '/new');
  } catch (e) {
    toast(e.message, 'bad'); btn.disabled = false;
    if (e.status === 409) { S.products = await Api.get('/api/products'); S.cfg = await Api.get('/api/config'); S.drawCheckout(); }
  }
}
function rememberAddress(cu) {
  const list = savedAddrs().slice();
  const same = list.find(a => a.address.trim().toLowerCase() === cu.address.trim().toLowerCase());
  if (same) { if (cu.geo) same.geo = cu.geo; same.landmark = cu.landmark; same.pincode = cu.pincode; }
  else list.unshift({ id: uid(), label: list.length ? 'Other' : 'Home', address: cu.address, landmark: cu.landmark, pincode: cu.pincode, geo: cu.geo });
  const keep = list.slice(0, 8);
  if (S.cust && S.custMe) { S.custMe.addresses = keep; Api.put('/api/customer/me', { addresses: keep }).catch(() => {}); }
  else ls.set('sk_addrs', keep);
}

// ---- shopper account: phone + PIN, wallet, refer & earn, reorder ----
async function loadCustMe() {
  if (!S.cust) return null;
  try { S.custMe = await Api.get('/api/customer/me'); S.cust = { id: S.custMe.id, name: S.custMe.name, phone: S.custMe.phone, wallet: S.custMe.wallet }; ls.set('sk_cust', S.cust); }
  catch (e) { if (e.status === 401) custLogout(); }
  return S.custMe;
}
function custLogout() { ls.del('sk_ctoken'); ls.del('sk_cust'); S.cust = null; S.custMe = null; }
function custSignedIn(r) {
  ls.set('sk_ctoken', r.token); S.cust = { id: r.customer.id, name: r.customer.name, phone: r.customer.phone, wallet: r.customer.wallet }; ls.set('sk_cust', S.cust);
  // bring addresses saved on this phone into the account
  const local = ls.get('sk_addrs', []);
  if (local.length && !(r.customer.addresses || []).length) Api.put('/api/customer/me', { addresses: local }).catch(() => {});
}
async function renderAccount() {
  const c = S.cfg, Q = QC();
  const head = quick() ? quickTop({ back: '#/', noSearch: true }) : storeHeader('#/');
  if (!S.cust) {
    const tab = S.accTab || 'login';
    app().innerHTML = `${head}<div class="narrow page-pad"><div class="card stack" style="margin-top:18px">
      <div style="text-align:center"><div style="font-size:40px">👋</div><h2 style="margin:4px 0">${tab === 'login' ? 'Welcome back' : 'Create your account'}</h2>
        <div class="muted small">${Q.wallet.enabled && Q.wallet.cashbackPct ? `Earn ${Q.wallet.cashbackPct}% cashback in your wallet on every order. ` : ''}Saved addresses, order history and one-tap reorder.</div></div>
      <div class="seg"><button class="${tab === 'login' ? 'on' : ''}" data-act="accTab" data-t="login">Log in</button><button class="${tab === 'join' ? 'on' : ''}" data-act="accTab" data-t="join">Sign up</button></div>
      ${tab === 'join' ? `<label class="f"><span>Your name *</span><input type="text" id="a-name" autocomplete="name"></label>` : ''}
      <label class="f"><span>Mobile number *</span><input type="tel" id="a-phone" inputmode="tel" autocomplete="tel" value="${esc(ls.get('sk_customer', {}).phone || '')}"></label>
      <label class="f"><span>${tab === 'join' ? 'Choose a 4–6 digit PIN *' : 'PIN *'}</span><input type="password" id="a-pin" inputmode="numeric" maxlength="6" autocomplete="${tab === 'join' ? 'new-password' : 'current-password'}"></label>
      ${tab === 'join' && Q.referral.enabled ? `<label class="f"><span>Friend's referral code (optional)${Q.referral.friendReward ? ` — get ₹${Q.referral.friendReward} after your first order` : ''}</span><input type="text" id="a-ref" style="text-transform:uppercase" value="${esc(ls.get('sk_ref', ''))}"></label>` : ''}
      <button class="btn primary block lg" data-act="${tab === 'join' ? 'custJoin' : 'custLogin'}">${tab === 'join' ? 'Create account' : 'Log in'}</button>
      ${tab === 'login' ? `<div class="small muted" style="text-align:center">Forgot your PIN? Ask ${esc(c.name)}${c.phone ? ` on <a href="${waLink(c.phone, 'Hi, I forgot my PIN for the online store.')}" target="_blank" rel="noopener">WhatsApp</a>` : ''}.</div>` : ''}
    </div></div>`;
    const pin = $('#a-pin'); if (pin) pin.onkeydown = e => { if (e.key === 'Enter') actions[tab === 'join' ? 'custJoin' : 'custLogin'](); };
    return;
  }
  app().innerHTML = `${head}<div class="narrow"><div class="empty">Loading…</div></div>`;
  const me = await loadCustMe();
  if (!me) return renderAccount();
  const shareText = `Order groceries from ${c.name} and get them delivered in minutes! Use my code ${me.refCode} when you sign up${Q.referral.friendReward ? ` and get ₹${Q.referral.friendReward} in your wallet` : ''}: ${location.href.split('#')[0]}#/account?ref=${me.refCode}`;
  const st = s => ({ new: 'Placed', accepted: 'Confirmed', preparing: 'Packing', ready: 'Packed', out: 'On the way', delivered: 'Delivered', cancelled: 'Cancelled' }[s] || s);
  app().innerHTML = `${head}<div class="narrow page-pad">
    <div class="card row" style="margin-top:18px"><div class="avatar">${esc(me.name[0].toUpperCase())}</div><div style="flex:1"><h2 style="margin:0">${esc(me.name)}</h2><div class="muted small">${esc(me.phone)}</div></div><button class="btn sm ghost" data-act="custLogout">Log out</button></div>
    ${Q.wallet.enabled ? `<div class="card q-walletcard" style="margin-top:12px"><div class="row"><div><div class="small">👛 Wallet balance</div><div class="q-bal">${rupee(me.wallet)}</div></div><span class="spacer"></span>${Q.wallet.cashbackPct ? `<span class="pill ok">${Q.wallet.cashbackPct}% cashback on every order</span>` : ''}</div>
      <div class="small muted">Use up to ${Q.wallet.maxUsePct}% of an order's value from your wallet at checkout.</div>
      ${me.ledger.length ? `<details style="margin-top:8px"><summary class="small" style="cursor:pointer;font-weight:600">Wallet history</summary>${me.ledger.map(l => `<div class="q-led"><span>${esc(l.text)}<br><span class="small muted">${fmtTime(l.at)}</span></span><b class="${l.amount > 0 ? 'ok-t' : ''}">${l.amount > 0 ? '+' : '−'}${rupee(Math.abs(l.amount))}</b></div>`).join('')}</details>` : ''}</div>` : ''}
    ${Q.referral.enabled ? `<div class="card stack q-refer" style="margin-top:12px"><b>🎁 Refer & earn</b>
      <div class="small">Share your code. When a friend signs up with it and gets their first order, you get <b>₹${Q.referral.reward}</b>${Q.referral.friendReward ? ` and they get <b>₹${Q.referral.friendReward}</b>` : ''} in the wallet.</div>
      <div class="row"><div class="q-code">${esc(me.refCode)}</div><span class="spacer"></span><a class="btn primary" href="${waLink('', shareText)}" target="_blank" rel="noopener">💬 Share on WhatsApp</a></div></div>` : ''}
    <div class="card" style="margin-top:12px"><h3>My orders</h3>${me.orders.length ? me.orders.map(o => `<div class="line"><div class="thumb">${o.status === 'delivered' ? '✅' : o.status === 'cancelled' ? '✖️' : '🛵'}</div><a href="#/order/${o.id}" style="flex:1;text-decoration:none"><b>#${o.number} · ${st(o.status)}</b><div class="small muted">${fmtTime(o.createdAt)} · ${o.count} item${o.count > 1 ? 's' : ''} · ${rupee(o.total)}</div></a><button class="btn sm" data-act="reorder" data-id="${o.id}">Reorder</button></div>`).join('') : '<div class="muted small">No orders yet.</div>'}</div>
    <div class="card stack" style="margin-top:12px"><h3>Saved addresses</h3>${me.addresses.length ? me.addresses.map((a, i) => `<div class="row"><span style="flex:1"><b>${esc(a.label)}</b> ${a.geo ? '<span class="pill ok">📍 pinned</span>' : ''}<br><span class="small muted">${esc([a.address, a.landmark, a.pincode].filter(Boolean).join(', '))}</span></span>
        <select data-act2="addrLabel" data-i="${i}" style="width:auto">${['Home', 'Work', 'Other'].map(l => `<option ${a.label === l ? 'selected' : ''}>${l}</option>`).join('')}</select><button class="icon-btn" data-act="addrDel" data-i="${i}" title="Remove">🗑️</button></div>`).join('') : '<div class="muted small">Addresses you order to are saved here.</div>'}</div>
    <div class="card stack" style="margin-top:12px"><h3>Change PIN</h3><div class="grid2"><input type="password" id="pin-cur" placeholder="Current PIN" inputmode="numeric" maxlength="6"><input type="password" id="pin-new" placeholder="New PIN" inputmode="numeric" maxlength="6"></div><button class="btn" data-act="custPin">Change PIN</button></div>
    <a class="btn ghost block" href="#/" style="margin-top:8px">← Back to shopping</a>
  </div>`;
  $$('select[data-act2=addrLabel]').forEach(sel => sel.onchange = async () => { const list = me.addresses.slice(); list[+sel.dataset.i].label = sel.value; try { S.custMe = Object.assign(me, await Api.put('/api/customer/me', { addresses: list })); toast('Saved', 'ok'); } catch (e) { toast(e.message, 'bad'); } });
}

// time left for an express order, for the tracking page
function quickEtaCard(o) {
  if (!o.speed || o.status === 'cancelled') return '';
  if (o.status === 'delivered') return `<div class="card q-etacard done"><div class="q-eta-big">✅</div><div><b>${o.tookMin && o.mode === 'delivery' ? `Delivered in ${o.tookMin} minutes` : 'Delivered'}</b><div class="small">Thank you for ordering from ${esc(S.cfg.name)}!${o.cashback ? ` ₹${o.cashback} cashback added to your wallet.` : ''}</div></div></div>`;
  const line = { new: 'Order placed — waiting for the store', accepted: 'Order confirmed — packing starts now', preparing: 'Packing your order', ready: 'Packed — the delivery boy is picking it up', out: 'On the way to you' }[o.status] || '';
  if (o.speed === 'scheduled') return `<div class="card q-etacard"><div class="q-eta-big">🗓️</div><div><b>Arriving ${esc(o.slot || 'at your chosen time')}</b><div class="small">${line}</div></div></div>`;
  const left = o.promiseAt ? Math.ceil((Date.parse(o.promiseAt) - Date.now()) / 60000) : null;
  return `<div class="card q-etacard"><div class="q-eta-big">${left != null && left > 0 ? `${left}<small>min</small>` : '⚡'}</div><div><b>${left != null && left > 0 ? `Arriving in ${left} minute${left > 1 ? 's' : ''}` : 'Arriving any minute now'}</b><div class="small">${line}</div></div></div>`;
}
const shopHeader = back => quick() ? quickTop({ back, noSearch: true }) : storeHeader(back);

// ---- product sheet ----
function openModal(html) { $('#modal-root').innerHTML = `<div class="overlay" data-act="closeModal">${html}</div>`; document.body.style.overflow = 'hidden'; }
function closeModal() { $('#modal-root').innerHTML = ''; document.body.style.overflow = ''; }

function openProduct(id, opts = {}) {
  const p = S.products.find(x => x.id === id); if (!p) return;
  const c = S.cfg;
  const st = { variant: (p.variants.find(v => v.inStock !== false) || p.variants[0] || {}).name, option2: p.options2[0], addons: [], qty: 1, note: '' };
  const isSize = p.variants.length && p.variants.every(v => v.price === p.variants[0].price);
  const draw = () => {
    const ln = lineFor(Object.assign({ productId: p.id }, st), S.products);
    openModal(`<div class="sheet" data-stop>
      <div class="sheet-img">${imgOrEmoji(p)}</div>
      <div class="sheet-body">
        <div class="row" style="align-items:flex-start">${c.features && c.features.veg && p.veg != null ? `<span class="veg-dot ${p.veg ? '' : 'nv'}" style="margin-top:6px"></span>` : ''}<h2 style="flex:1">${esc(p.name)}</h2><button class="icon-btn" data-act="closeModal">✕</button></div>
        <div><span class="price" style="font-size:18px">${rupee(ln.unitPrice)}</span>${p.mrp && p.mrp > ln.unitPrice ? `<span class="mrp">${rupee(p.mrp)}</span> <span class="pill ok">${Math.round((1 - ln.unitPrice / p.mrp) * 100)}% off</span>` : ''} ${p.unit ? `<span class="muted small">· ${esc(p.unit)}</span>` : ''}</div>
        ${p.description ? `<p class="muted">${esc(p.description)}</p>` : ''}
        ${p.stock != null && p.stock <= 5 && p.stock > 0 ? `<div class="pill warn">Only ${p.stock} left</div>` : ''}
        ${p.variants.length > 1 ? `<div class="opt-group"><h4>${esc(L('variant'))}</h4>${isSize
          ? `<div class="size-list">${p.variants.map(v => `<button class="size ${st.variant === v.name ? 'on' : ''} ${v.inStock === false ? 'disabled' : ''}" data-v="${esc(v.name)}">${esc(v.name)}</button>`).join('')}</div>`
          : `<div class="opt-list">${p.variants.map(v => `<label class="opt ${st.variant === v.name ? 'on' : ''} ${v.inStock === false ? 'disabled' : ''}"><input type="radio" name="v" value="${esc(v.name)}" ${st.variant === v.name ? 'checked' : ''}><span style="flex:1">${esc(v.name)}${v.inStock === false ? ' (sold out)' : ''}</span><b>${rupee(v.price)}</b></label>`).join('')}</div>`}</div>` : ''}
        ${p.options2.length ? `<div class="opt-group"><h4>${esc(L('option2') || 'Colour')}</h4><div class="size-list">${p.options2.map(o => `<button class="size ${st.option2 === o ? 'on' : ''}" data-o2="${esc(o)}">${esc(o)}</button>`).join('')}</div></div>` : ''}
        ${p.addons.length ? `<div class="opt-group"><h4>${esc(L('addons') || 'Extras')} <span class="muted small">(optional)</span></h4><div class="opt-list">${p.addons.map(a => `<label class="opt ${st.addons.includes(a.name) ? 'on' : ''}"><input type="checkbox" value="${esc(a.name)}" ${st.addons.includes(a.name) ? 'checked' : ''}><span style="flex:1">${esc(a.name)}</span><b>+${rupee(a.price)}</b></label>`).join('')}</div></div>` : ''}
        <div class="opt-group"><h4>Special instructions <span class="muted small">(optional)</span></h4><input type="text" id="p-note" value="${esc(st.note)}" placeholder="${c.businessType === 'bakery' ? 'Message on cake, e.g. Happy Birthday Riya' : c.businessType === 'food' ? 'e.g. less spicy, no onion' : 'Anything we should know?'}"></div>
      </div>
      <div class="sheet-foot">
        <div class="stepper"><button data-q="-1">−</button><span>${st.qty}</span><button data-q="1">+</button></div>
        <button class="btn primary lg" style="flex:1" id="p-add" ${p.inStock ? '' : 'disabled'}>${p.inStock ? `Add · ${rupee(ln.unitPrice * st.qty)}` : 'Out of stock'}</button>
      </div></div>`);
    const sh = $('.sheet');
    $$('[data-v]', sh).forEach(b => b.onclick = () => { st.variant = b.dataset.v; keepNote(); draw(); });
    $$('input[name=v]', sh).forEach(i => i.onchange = () => { st.variant = i.value; keepNote(); draw(); });
    $$('[data-o2]', sh).forEach(b => b.onclick = () => { st.option2 = b.dataset.o2; keepNote(); draw(); });
    $$('.opt input[type=checkbox]', sh).forEach(i => i.onchange = () => { st.addons = $$('.opt input[type=checkbox]:checked', sh).map(x => x.value); keepNote(); draw(); });
    $$('[data-q]', sh).forEach(b => b.onclick = () => { st.qty = Math.max(1, Math.min(99, st.qty + +b.dataset.q)); keepNote(); draw(); });
    $('#p-add').onclick = () => { keepNote(); if (opts.onAdd) opts.onAdd(st); else { addToCart(p.id, st); refreshAfterCart(p.id); } closeModal(); toast(`Added ${p.name}`, 'ok'); };
    function keepNote() { st.note = $('#p-note').value; }
  };
  draw();
}

function addItem(list, pid, st) {
  const key = [pid, st.variant || '', st.option2 || '', (st.addons || []).slice().sort().join('+'), st.note || ''].join('|');
  const ex = list.find(i => i.key === key);
  if (ex) ex.qty += st.qty || 1;
  else list.push({ key, productId: pid, variant: st.variant || null, option2: st.option2 || null, addons: st.addons || [], note: st.note || '', qty: st.qty || 1 });
}
function addToCart(pid, st) { addItem(S.cart, pid, st); saveCart(); }
function refreshAfterCart(pid) {
  const h = location.hash.replace(/^#\/?/, '');
  if (quick()) {
    if (h === '' || h.startsWith('c/')) return refreshQuickCart(pid);
    if (h === 'cart' || h === 'checkout') return S.drawCheckout && S.drawCheckout();
  }
  if (h === '' ) { const y = window.scrollY; renderStore(); window.scrollTo(0, y); }
  else if (h === 'cart') renderCart();
}

// ---- cart ----
function renderCart() {
  const c = S.cfg;
  if (!S.cart.length) {
    app().innerHTML = `${storeHeader('#/')}<div class="narrow"><div class="empty"><div class="big">🛒</div><h2>Your cart is empty</h2><p>Add something tasty… or stylish… or useful!</p><a class="btn primary" href="#/">Browse ${esc(L('products'))}</a></div></div>`;
    return;
  }
  const pr = priceCart(c, S.products, S.cart, (c.modes || [])[0]);
  app().innerHTML = `${storeHeader('#/')}<div class="narrow page-pad">
    <h2 style="margin-top:18px">Your cart</h2>
    <div class="card">${pr.lines.map((l, i) => `<div class="line">
      <div class="thumb">${imgOrEmoji(l)}</div>
      <div style="flex:1;min-width:0"><b>${esc(l.name)}</b>
        <div class="small muted">${[l.variant, l.option2, ...l.addons.map(a => '+ ' + a.name)].filter(Boolean).map(esc).join(' · ')}${l.note ? `<br>“${esc(l.note)}”` : ''}</div>${gstNote(l)}
        <div class="row" style="margin-top:6px"><div class="stepper"><button data-act="cartQty" data-i="${i}" data-d="-1">−</button><span>${l.qty}</span><button data-act="cartQty" data-i="${i}" data-d="1">+</button></div><span class="spacer"></span><b>${rupee(l.total)}</b></div>
      </div></div>`).join('')}</div>
    <div class="card" style="margin-top:12px"><div class="bill">
      <div class="r"><span>Item total</span><span>${rupee(pr.subtotal)}</span></div>
      ${pr.packing ? `<div class="r"><span>Packing charge${chargeNote(pr, 'packing')}</span><span>${rupee(pr.packing)}</span></div>` : ''}
      ${taxRowsHtml(pr)}
      ${c.modes.includes('delivery') ? `<div class="r muted small"><span>Delivery charge is added at checkout${c.delivery.freeAbove ? ` (free above ${rupee(c.delivery.freeAbove)})` : ''}</span></div>` : ''}
    </div></div>
    ${c.modes.includes('delivery') && c.delivery.freeAbove && pr.subtotal < c.delivery.freeAbove ? `<p class="pill brand" style="margin-top:12px">Add ${rupee(c.delivery.freeAbove - pr.subtotal)} more for free delivery</p>` : ''}
    <div style="margin-top:16px" class="row"><a class="btn" href="#/">+ Add more</a><span class="spacer"></span><button class="btn primary lg" data-act="toCheckout" ${c.isOpen ? '' : 'disabled'}>${c.isOpen ? 'Checkout →' : 'Store is closed'}</button></div>
  </div>`;
}

// ---- checkout ----
function renderCheckout() {
  const c = S.cfg;
  if (!S.cart.length) return go('#/cart');
  const cust = ls.get('sk_customer', {});
  S.form = null;
  if (!S.mode || !c.modes.includes(S.mode)) S.mode = c.modes[0];
  const draw = () => {
    const pr = priceCart(c, S.products, S.cart, S.mode);
    const mn = MODE_NAMES();
    const d = c.delivery || {};
    const short = S.mode === 'delivery' && d.minOrder && pr.subtotal < d.minOrder;
    const pay = c.payments || ['cod'];
    const payNow = $('input[name=pay]:checked') ? $('input[name=pay]:checked').value : pay[0];
    // remember what was typed, even for fields hidden by the current order type
    const v = S.form || (S.form = { name: cust.name || '', phone: cust.phone || '', address: cust.address || '', landmark: cust.landmark || '', pincode: cust.pincode || '', table: '', slot: '', note: '' });
    [['name', '#c-name'], ['phone', '#c-phone'], ['address', '#c-addr'], ['landmark', '#c-land'], ['pincode', '#c-pin'], ['table', '#c-table'], ['slot', '#c-slot'], ['note', '#c-note']].forEach(([k, id]) => { if ($(id)) v[k] = $(id).value; });
    app().innerHTML = `${storeHeader('#/cart')}<div class="narrow page-pad">
      <h2 style="margin-top:18px">Checkout</h2>
      ${c.modes.length > 1 ? `<div class="seg">${c.modes.map(m => `<button class="${S.mode === m ? 'on' : ''}" data-act="mode" data-m="${m}">${m === 'delivery' ? '🛵' : m === 'pickup' ? '🏬' : '🍽️'} ${esc(mn[m])}</button>`).join('')}</div>` : ''}
      <div class="card stack" style="margin-top:12px">
        <div class="grid2">
          <label class="f"><span>Your name *</span><input type="text" id="c-name" value="${esc(v.name)}" autocomplete="name"></label>
          <label class="f"><span>Mobile number *</span><input type="tel" id="c-phone" value="${esc(v.phone)}" autocomplete="tel" inputmode="tel"></label>
        </div>
        ${S.mode === 'delivery' ? `
          <label class="f"><span>Delivery address *</span><textarea id="c-addr" autocomplete="street-address" placeholder="House / flat no., street, area">${esc(v.address)}</textarea></label>
          <div class="grid2"><label class="f"><span>Landmark</span><input type="text" id="c-land" value="${esc(v.landmark)}"></label>
          <label class="f"><span>Pincode</span><input type="text" id="c-pin" value="${esc(v.pincode)}" inputmode="numeric" maxlength="6"></label></div>` : ''}
        ${S.mode === 'delivery' ? (v.geo ? `<div class="row geo-ok"><span>📍 Exact location added</span><span class="spacer"></span><button class="btn sm ghost" data-act="clearGeo">Remove</button></div>` : `<button class="btn block" data-act="useMyLocation">📍 Use my current location <span class="small muted">(helps the delivery boy find you)</span></button>`) : ''}
        ${S.mode === 'pickup' && c.address ? `<div class="pill">📍 Pick up from: ${esc(c.address)}</div>` : ''}
        ${S.mode === 'dinein' ? `<label class="f"><span>Table number *</span><input type="text" id="c-table" value="${esc(v.table)}" inputmode="numeric"></label>` : ''}
        ${c.features && c.features.slots && c.slots && c.slots.length && S.mode !== 'dinein' ? `<label class="f"><span>${S.mode === 'delivery' ? 'Delivery' : 'Pickup'} time</span><select id="c-slot">${['As soon as possible', ...c.slots].map(s => `<option ${v.slot === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></label>` : ''}
        <label class="f"><span>Note for the store</span><input type="text" id="c-note" value="${esc(v.note)}" placeholder="Optional"></label>
      </div>
      <div class="card stack" style="margin-top:12px"><b>Payment</b>
        ${pay.map(p => `<label class="opt ${payNow === p ? 'on' : ''}"><input type="radio" name="pay" value="${p}" ${payNow === p ? 'checked' : ''}><span style="flex:1">${p === 'upi' ? '📲 UPI — GPay / PhonePe / Paytm' : S.mode === 'delivery' ? '💵 Cash on delivery' : '💵 Pay at counter'}</span></label>`).join('')}
      </div>
      <div class="card" style="margin-top:12px"><div class="bill">
        ${pr.lines.map(l => `<div class="r"><span>${l.qty} × ${esc(l.name)}${l.variant ? ` (${esc(l.variant)})` : ''}${gstNote(l)}</span><span>${rupee(l.total)}</span></div>`).join('')}
        <div class="r" style="border-top:1px solid var(--line);padding-top:6px"><span>Item total</span><span>${rupee(pr.subtotal)}</span></div>
        ${S.mode === 'delivery' ? `<div class="r"><span>Delivery${chargeNote(pr, 'delivery')}</span><span>${pr.deliveryFee ? rupee(pr.deliveryFee) : '<b style="color:var(--ok)">FREE</b>'}</span></div>` : ''}
        ${pr.packing ? `<div class="r"><span>Packing${chargeNote(pr, 'packing')}</span><span>${rupee(pr.packing)}</span></div>` : ''}
        ${taxRowsHtml(pr)}
        <div class="r total"><span>To pay</span><span>${rupee(pr.total)}</span></div>
      </div></div>
      ${short ? `<p class="pill warn" style="margin-top:12px">Minimum order for delivery is ${rupee(d.minOrder)} — add ${rupee(d.minOrder - pr.subtotal)} more.</p>` : ''}
      <button class="btn primary lg block" style="margin-top:16px" data-act="placeOrder" ${short || !c.isOpen ? 'disabled' : ''}>Place order · ${rupee(pr.total)}</button>
    </div>`;
    $$('input[name=pay]').forEach(i => i.onchange = draw);
  };
  S.drawCheckout = draw;
  draw();
}

async function placeOrder(btn) {
  const val = id => ($(id) ? $(id).value.trim() : '');
  const customer = { name: val('#c-name'), phone: val('#c-phone'), address: val('#c-addr'), landmark: val('#c-land'), pincode: val('#c-pin'), geo: S.mode === 'delivery' && S.form && S.form.geo ? S.form.geo : null };
  if (!customer.name) return toast('Please enter your name', 'bad');
  if (customer.phone.replace(/\D/g, '').length < 10) return toast('Please enter a valid mobile number', 'bad');
  if (S.mode === 'delivery' && !customer.address) return toast('Please enter your delivery address', 'bad');
  if (S.mode === 'dinein' && !val('#c-table')) return toast('Please enter your table number', 'bad');
  btn.disabled = true; btn.textContent = 'Placing order…';
  try {
    const r = await Api.post('/api/orders', {
      customer, mode: S.mode, table: val('#c-table'), slot: val('#c-slot'), note: val('#c-note'),
      payment: ($('input[name=pay]:checked') || {}).value || 'cod',
      items: S.cart.map(i => ({ productId: i.productId, variant: i.variant, option2: i.option2, addons: i.addons, qty: i.qty, note: i.note })),
    });
    const { geo, ...keep } = customer; ls.set('sk_customer', Object.assign(ls.get('sk_customer', {}), keep));
    const mine = ls.get('sk_my_orders', []); mine.unshift({ id: r.id, number: r.number, total: r.total, at: new Date().toISOString() }); ls.set('sk_my_orders', mine.slice(0, 30));
    S.cart = []; saveCart();
    S.products = await Api.get('/api/products');
    go('#/order/' + r.id + '/new');
  } catch (e) {
    toast(e.message, 'bad'); btn.disabled = false; btn.textContent = 'Place order';
    if (e.status === 409) { S.products = await Api.get('/api/products'); S.cfg = await Api.get('/api/config'); }
  }
}

// ---- GST rows on bills: CGST + SGST for GST added on top, a note for GST already inside prices ----
// small grey line under an item: how much GST it carries
function gstNote(l) {
  if (l.gstRate == null) return '';
  return `<div class="small muted gst-note">GST ${l.gstRate}% ${l.taxIncl ? 'included' : 'extra'}: ${rupee(l.gst)}</div>`;
}
function chargeNote(pr, kind) {
  const c = (pr.charges || []).find(x => x.kind === kind);
  return c ? ` <span class="small muted">(incl. GST ${c.gstRate}%: ${rupee(c.gst)})</span>` : '';
}
const lineCgst = l => l.cgst != null ? l.cgst : Math.round((l.gst || 0) / 2 * 100) / 100;
const lineSgst = l => l.sgst != null ? l.sgst : Math.round(((l.gst || 0) - lineCgst(l)) * 100) / 100;
function gstSplit(pr) {
  const added = {};
  for (const l of (pr.lines || []).concat(pr.charges || [])) if (l.gst && !l.taxIncl) {
    const r = added[l.gstRate] || (added[l.gstRate] = { rate: l.gstRate, cgst: 0, sgst: 0 });
    r.cgst += lineCgst(l); r.sgst += lineSgst(l);
  }
  return Object.values(added).sort((a, b) => a.rate - b.rate).map(r => ({ rate: r.rate, cgst: Math.round(r.cgst * 100) / 100, sgst: Math.round(r.sgst * 100) / 100 }));
}
function taxRowsHtml(pr) {
  const split = gstSplit(pr);
  let h = '';
  if (split.length) h += split.map(r => `<div class="r"><span>CGST ${r.rate / 2}%</span><span>${rupee(r.cgst)}</span></div><div class="r"><span>SGST ${r.rate / 2}%</span><span>${rupee(r.sgst)}</span></div>`).join('');
  else if (pr.tax) h += `<div class="r"><span>GST</span><span>${rupee(pr.tax)}</span></div>`; // older orders
  if (pr.taxIncluded) h += `<div class="r small muted"><span>Prices include GST of ${rupee(pr.taxIncluded)}</span></div>`;
  return h;
}
const fmt2 = n => Number(n || 0).toFixed(2);
// coupon and wallet lines on the customer's bill
function discountRowsHtml(o) {
  if (!o.discount) return '';
  const cp = o.coupon && o.coupon.off ? o.coupon.off : 0, wl = o.walletUsed || 0, other = Math.max(0, Math.round((o.discount - cp - wl) * 100) / 100);
  return (cp ? `<div class="r ok-t"><span>Coupon ${esc(o.coupon.code)}</span><span>−${rupee(Math.min(cp, o.discount))}</span></div>` : '')
    + (wl ? `<div class="r ok-t"><span>Wallet</span><span>−${rupee(wl)}</span></div>` : '')
    + (!cp && !wl || other > 0.5 ? `<div class="r ok-t"><span>Discount</span><span>−${rupee(cp || wl ? other : o.discount)}</span></div>` : '');
}

// GST summary table for customers: how much GST they paid at each rate
function gstSummaryHtml(o) {
  const br = o.taxBreakup || [];
  if (!br.length) return '';
  const total = br.reduce((s, r) => s + r.gst, 0);
  return `<div class="gst-sum"><div class="row"><b>GST on this order</b><span class="spacer"></span><b>${rupee(total)}</b></div>
    <table><tr><th>GST</th><th>Value</th><th>CGST</th><th>SGST</th></tr>${br.map(r => `<tr><td>${r.rate}%</td><td>${rupee(r.taxable)}</td><td>${rupee(r.cgst)}</td><td>${rupee(r.sgst)}</td></tr>`).join('')}</table>
    ${o.taxIncluded ? `<div class="small muted">${rupee(o.taxIncluded)} of this is already included in prices${(o.charges || []).length ? ' and delivery/packing charges' : ''}.</div>` : ''}</div>`;
}
// invoice number with financial year, e.g. 26-27/1001 (Indian FY runs April–March)
function invoiceNo(o) {
  const d = new Date(o.createdAt), y = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
  return `${String(y).slice(2)}-${String(y + 1).slice(2)}/${o.number}`;
}
function amountInWords(n) {
  const a = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const b = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  const two = x => x < 20 ? a[x] : b[Math.floor(x / 10)] + (x % 10 ? ' ' + a[x % 10] : '');
  const three = x => (x >= 100 ? a[Math.floor(x / 100)] + ' Hundred' + (x % 100 ? ' ' : '') : '') + (x % 100 ? two(x % 100) : '');
  const words = x => {
    if (!x) return 'Zero';
    const out = [], cr = Math.floor(x / 1e7); x %= 1e7; const lk = Math.floor(x / 1e5); x %= 1e5; const th = Math.floor(x / 1000); x %= 1000;
    if (cr) out.push(words(cr) + ' Crore'); if (lk) out.push(two(lk) + ' Lakh'); if (th) out.push(two(th) + ' Thousand'); if (x) out.push(three(x));
    return out.join(' ');
  };
  const r = Math.floor(n + 1e-9), p = Math.round((n - r) * 100);
  return 'Rupees ' + words(r) + (p ? ' and ' + two(p) + ' Paise' : '') + ' Only';
}
function invoiceDoc(o) {
  const c = S.cfg, gst = !!(c.tax && c.tax.enabled), cu = o.customer || {};
  const lines = o.lines || [], charges = o.charges || [];
  const walkIn = ['Guest', 'Counter customer'].includes(cu.name);
  const rows = gst
    ? lines.map((l, i) => {
        const cg = lineCgst(l), sg = lineSgst(l);
        const net = l.net != null ? l.net : l.total;
        const amount = l.taxIncl ? net : net + (l.gst || 0);
        return `<tr><td>${i + 1}</td><td>${esc(l.name)}${l.variant ? ` (${esc(l.variant)})` : ''}${l.addons && l.addons.length ? `<div class="sm">+ ${esc(l.addons.map(x => x.name).join(', '))}</div>` : ''}${l.disc ? `<div class="sm">Less discount ${fmt2(l.disc)}</div>` : ''}</td><td>${esc(l.hsn || '')}</td><td class="n">${l.qty}</td><td class="n">${fmt2(l.unitPrice)}</td><td class="n">${fmt2(l.taxable)}</td><td class="n">${l.gstRate ?? ''}%</td><td class="n">${fmt2(cg)}</td><td class="n">${fmt2(sg)}</td><td class="n">${fmt2(amount)}</td></tr>`;
      }).concat(charges.map((x, i) => {
        const cg = lineCgst(x), sg = lineSgst(x);
        return `<tr><td>${lines.length + i + 1}</td><td>${esc(x.name)}</td><td>${esc(x.sac || '')}</td><td class="n">1</td><td class="n">${fmt2(x.amount)}</td><td class="n">${fmt2(x.taxable)}</td><td class="n">${x.gstRate}%</td><td class="n">${fmt2(cg)}</td><td class="n">${fmt2(sg)}</td><td class="n">${fmt2(x.amount)}</td></tr>`;
      })).join('')
    : lines.map((l, i) => `<tr><td>${i + 1}</td><td>${esc(l.name)}${l.variant ? ` (${esc(l.variant)})` : ''}</td><td class="n">${l.qty}</td><td class="n">${fmt2(l.unitPrice)}</td><td class="n">${fmt2(l.total)}</td></tr>`).join('')
      + (o.deliveryFee ? `<tr><td>${lines.length + 1}</td><td>Delivery charge</td><td class="n">1</td><td class="n">${fmt2(o.deliveryFee)}</td><td class="n">${fmt2(o.deliveryFee)}</td></tr>` : '')
      + (o.packing ? `<tr><td>${lines.length + 2}</td><td>Packing charge</td><td class="n">1</td><td class="n">${fmt2(o.packing)}</td><td class="n">${fmt2(o.packing)}</td></tr>` : '')
      + (o.smallCart ? `<tr><td>${lines.length + 3}</td><td>Small cart fee</td><td class="n">1</td><td class="n">${fmt2(o.smallCart)}</td><td class="n">${fmt2(o.smallCart)}</td></tr>` : '');
  const br = o.taxBreakup || [];
  const tot = k => br.reduce((s, r) => s + r[k], 0);
  return `<div class="invoice">
    <div class="inv-head">
      <div class="inv-from"><div class="inv-logo">${c.logoImage ? `<img src="${esc(c.logoImage)}" alt="">` : esc(c.logoEmoji || '🛍️')}</div>
        <div><h2>${esc(c.name)}</h2><div>${esc(c.address || '')}</div>${c.phone ? `<div>Phone: ${esc(c.phone)}</div>` : ''}
        ${gst && c.tax.gstin ? `<div><b>GSTIN:</b> ${esc(c.tax.gstin)}</div>` : ''}${c.fssai ? `<div><b>FSSAI Lic. No.:</b> ${esc(c.fssai)}</div>` : ''}</div></div>
      <div class="inv-meta"><div class="inv-title">${gst ? 'TAX INVOICE' : 'INVOICE'}</div>
        <table><tr><td>Invoice No.</td><td><b>${esc(invoiceNo(o))}</b></td></tr><tr><td>Date</td><td>${new Date(o.createdAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}</td></tr>
        <tr><td>Order No.</td><td>#${o.number}</td></tr><tr><td>Payment</td><td>${o.payment === 'upi' ? 'UPI' : 'Cash'} · ${o.paid ? 'Paid' : 'Due'}</td></tr></table></div>
    </div>
    <div class="inv-to"><div class="sm">Billed to</div><b>${esc(walkIn ? 'Walk-in customer' : cu.name)}</b>${cu.phone ? ` · ${esc(cu.phone)}` : ''}
      ${o.mode === 'delivery' ? `<div>${esc([cu.address, cu.landmark, cu.pincode].filter(Boolean).join(', '))}</div>` : `<div>${esc(MODE_NAMES()[o.mode])}${o.table ? ' · Table ' + esc(o.table) : ''}</div>`}
      ${gst && c.tax.gstin ? `<div class="sm">Place of supply: state code ${esc(c.tax.gstin.slice(0, 2))}</div>` : ''}</div>
    <table class="inv-items">${gst
      ? '<thead><tr><th>#</th><th>Item</th><th>HSN/SAC</th><th class="n">Qty</th><th class="n">Rate</th><th class="n">Taxable</th><th class="n">GST</th><th class="n">CGST</th><th class="n">SGST</th><th class="n">Amount</th></tr></thead>'
      : '<thead><tr><th>#</th><th>Item</th><th class="n">Qty</th><th class="n">Rate</th><th class="n">Amount</th></tr></thead>'}<tbody>${rows}</tbody></table>
    <div class="inv-bottom">
      <div class="inv-words"><div class="sm">Amount in words</div><b>${amountInWords(o.total)}</b>
        ${gst && br.length ? `<table class="inv-gst"><thead><tr><th>GST rate</th><th class="n">Taxable value</th><th class="n">CGST</th><th class="n">SGST</th><th class="n">Total GST</th></tr></thead><tbody>
          ${br.map(r => `<tr><td>${r.rate}% (${r.rate / 2}% + ${r.rate / 2}%)</td><td class="n">${fmt2(r.taxable)}</td><td class="n">${fmt2(r.cgst)}</td><td class="n">${fmt2(r.sgst)}</td><td class="n">${fmt2(r.gst)}</td></tr>`).join('')}
          <tr class="t"><td>Total</td><td class="n">${fmt2(tot('taxable'))}</td><td class="n">${fmt2(tot('cgst'))}</td><td class="n">${fmt2(tot('sgst'))}</td><td class="n">${fmt2(tot('gst'))}</td></tr></tbody></table>` : ''}</div>
      <table class="inv-totals">
        ${gst ? `<tr><td>Taxable value</td><td class="n">${fmt2(tot('taxable'))}</td></tr><tr><td>CGST</td><td class="n">${fmt2(tot('cgst'))}</td></tr><tr><td>SGST</td><td class="n">${fmt2(tot('sgst'))}</td></tr>`
          : `<tr><td>Item total</td><td class="n">${fmt2(o.subtotal)}</td></tr>${o.discount ? `<tr><td>Discount${o.coupon ? ' (' + esc(o.coupon.code) + ')' : ''}${o.walletUsed ? ' incl. wallet' : ''}</td><td class="n">−${fmt2(o.discount)}</td></tr>` : ''}${o.deliveryFee ? `<tr><td>Delivery</td><td class="n">${fmt2(o.deliveryFee)}</td></tr>` : ''}${o.packing ? `<tr><td>Packing</td><td class="n">${fmt2(o.packing)}</td></tr>` : ''}`}
        <tr class="grand"><td>Total</td><td class="n">₹${fmt2(o.total)}</td></tr></table>
    </div>
    <div class="inv-foot">${o.paid ? `<span class="inv-paid">PAID</span> ` : ''}Thank you for ordering from ${esc(c.name)}! · This is a computer-generated invoice and needs no signature.</div>
  </div>`;
}
async function renderInvoice(id) {
  let o;
  try { o = await Api.get('/api/orders/' + id); } catch { app().innerHTML = `${shopHeader('#/')}<div class="narrow"><div class="empty"><div class="big">🤷</div>Invoice not found.</div></div>`; return; }
  if (!o.paid || o.status === 'cancelled') {
    app().innerHTML = `${shopHeader('#/order/' + id)}<div class="narrow"><div class="empty"><div class="big">🧾</div>Your invoice will be ready here as soon as payment is received.<br><br><a class="btn" href="#/order/${id}">← Back to order</a></div></div>`;
    return;
  }
  S.invoiceOrder = o;
  app().innerHTML = `${shopHeader('#/order/' + id)}<div class="inv-page">
    <div class="inv-tools"><a class="btn" href="#/order/${id}">← Order</a><span class="spacer"></span>
      <button class="btn primary" data-act="downloadInvoice">⬇️ Download PDF</button>
      <a class="btn" href="${waLink('', `My invoice from ${S.cfg.name}: ${location.href.split('#')[0]}#/invoice/${id}`)}" target="_blank" rel="noopener">💬 Share</a></div>
    <div class="small muted inv-hint">Tip: in the print window, choose <b>Save as PDF</b>.</div>
    <div class="inv-scroll">${invoiceDoc(o)}</div></div>`;
}

// ---- order tracking ----
const statusName = (s, mode) => Core.statusName(s, mode, S.cfg && S.cfg.businessType);
const flowFor = Core.flowFor;
function upiString(amount, note) {
  const c = S.cfg;
  return `upi://pay?pa=${String(c.upiId).trim()}&pn=${encodeURIComponent(c.name)}&am=${Number(amount).toFixed(2)}&cu=INR&tn=${encodeURIComponent(note)}`;
}
const upiLink = o => upiString(o.total, 'Order #' + o.number);
// Scan-to-pay QR (works with GPay, PhonePe, Paytm, BHIM and every bank app)
function upiQr(amount, note, big) {
  let svg = ''; try { svg = QR.svg(upiString(amount, note)); } catch { return ''; }
  return `<div class="qr-box ${big ? 'big' : ''}"><div class="qr">${svg}</div>
    <div class="qr-cap"><b>${rupee(amount)}</b> · Scan with any UPI app<br><span class="small muted">to ${esc(S.cfg.upiId)}</span></div></div>`;
}
function orderSummaryText(o) {
  const mn = MODE_NAMES();
  return [`🛍️ *New order #${o.number}* — ${S.cfg.name}`, '',
    ...o.lines.map(l => `• ${l.qty} × ${l.name}${l.variant ? ` (${l.variant})` : ''}${l.option2 ? ` [${l.option2}]` : ''}${l.addons && l.addons.length ? ` + ${l.addons.map(a => a.name).join(', ')}` : ''} — ₹${l.total}`),
    '', `*Total: ₹${o.total}* (${o.payment === 'upi' ? 'UPI' : 'Cash'})`, `${mn[o.mode]}${o.table ? ' · Table ' + o.table : ''}${o.slot ? ' · ' + o.slot : ''}`,
    `${o.customer.name}, ${o.customer.phone}`, o.mode === 'delivery' ? `📍 ${o.customer.address}${o.customer.landmark ? ', ' + o.customer.landmark : ''}${o.customer.pincode ? ' - ' + o.customer.pincode : ''}` : '',
    o.customer.geo ? `Map: https://www.google.com/maps?q=${o.customer.geo.lat},${o.customer.geo.lng}` : '',
    o.note ? `Note: ${o.note}` : '', '', `Track: ${location.href.split('#')[0]}#/order/${o.id}`].filter(x => x !== '').join('\n');
}

// ---- Google Maps helpers ----
const ll = p => `${(+p.lat).toFixed(6)},${(+p.lng).toFixed(6)}`;
function destOf(o) {
  const c = o.customer;
  return c.geo ? ll(c.geo) : [c.address, c.landmark, c.pincode].filter(Boolean).join(', ');
}
const navLink = o => `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destOf(o))}&travelmode=driving&dir_action=navigate`;
const routeLink = o => o.rider ? `https://www.google.com/maps/dir/?api=1&origin=${ll(o.rider)}&destination=${encodeURIComponent(destOf(o))}&travelmode=driving` : navLink(o);
function mapEmbedSrc(o) {
  const key = S.cfg.mapsKey, d = destOf(o), r = o.rider;
  if (key) return r ? `https://www.google.com/maps/embed/v1/directions?key=${encodeURIComponent(key)}&origin=${ll(r)}&destination=${encodeURIComponent(d)}&mode=driving` : `https://www.google.com/maps/embed/v1/place?key=${encodeURIComponent(key)}&q=${encodeURIComponent(d)}`;
  return r ? `https://maps.google.com/maps?saddr=${ll(r)}&daddr=${encodeURIComponent(d)}&output=embed` : `https://maps.google.com/maps?q=${encodeURIComponent(d)}&z=15&output=embed`;
}
const ago = iso => { const s = Math.max(0, Math.round((Date.now() - new Date(iso)) / 1000)); return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)} min ago` : timeAgo(iso); };
const fmtDist = m => m == null ? '' : m < 1000 ? `${m} m` : `${(m / 1000).toFixed(1)} km`;
function riderDistance(o) { return o.rider && o.customer.geo ? Math.round(Core.distanceM(o.rider, o.customer.geo)) : null; }

function mapBox(o, height = 300) {
  if (Api.demo) {
    const d = riderDistance(o);
    return `<div class="map-ph" style="height:${height}px"><div style="font-size:40px">🗺️</div><b>Live Google Map shows here</b>
      <div class="small muted">${o.rider ? `Delivery boy at ${ll(o.rider)}${d != null ? ` · ${fmtDist(d)} away` : ''}` : 'Waiting for location…'}</div>
      <div class="small muted">(Preview pages can't load Google Maps — it works on your own server.)</div></div>`;
  }
  return `<iframe class="map" id="map-frame" style="height:${height}px" loading="lazy" referrerpolicy="no-referrer-when-downgrade" src="${esc(mapEmbedSrc(o))}"></iframe>`;
}

function activityHtml(o) {
  return `<div class="activity">${o.history.slice().reverse().map(h => `<div class="act"><span class="act-ic">${h.status ? ({ new: '📝', accepted: '👍', preparing: '📦', ready: '✅', out: '🛵', delivered: '🎉', cancelled: '✖️' }[h.status] || '•') : /payment/i.test(h.text) ? '💰' : /location/i.test(h.text) ? '📍' : /deliver|assigned/i.test(h.text) ? '🧑‍✈️' : '•'}</span><div><div>${esc(h.text)}</div><div class="small muted">${fmtTime(h.at)}</div></div></div>`).join('')}</div>`;
}

function trackDynamic(o) {
  const flow = flowFor(o.mode);
  const idx = o.status === 'cancelled' ? -1 : flow.indexOf(o.status);
  const when = s => (o.history.find(h => h.status === s) || {}).at;
  const d = riderDistance(o);
  return `
    ${quickEtaCard(o)}
    ${o.refundDue ? `<div class="pill warn" style="margin-top:12px">₹${o.refundDue} will be refunded to you by the store</div>` : ''}
    ${o.payment === 'upi' && !o.paid && o.status !== 'cancelled' && S.cfg.upiId ? `<div class="card stack" style="margin-top:12px"><b>Pay ${rupee(o.total)} by UPI</b>
      ${upiQr(o.total, 'Order #' + o.number)}
      <a class="btn primary lg block" href="${upiLink(o)}">📲 Pay with UPI app on this phone</a>
      <div class="small muted">Or pay to UPI ID <b>${esc(S.cfg.upiId)}</b> and mention order #${o.number}. The store confirms your payment.</div></div>` : ''}
    ${o.paid ? `<div class="pill ok" style="margin-top:12px">✓ Payment received</div>` : ''}
    ${o.assignedTo && o.status !== 'cancelled' ? `<div class="card rider-card" style="margin-top:12px">
      <div class="row"><div class="avatar">🛵</div><div style="flex:1"><b>${esc(o.assignedTo.name)}</b><div class="small muted">${o.status === 'out' ? (o.rider ? `On the way${d != null ? ` · ${fmtDist(d)} away` : ''} · updated ${ago(o.rider.at)}` : 'On the way — live location starting…') : o.status === 'delivered' ? 'Delivered your order' : 'Your delivery partner'}</div></div>
      ${o.assignedTo.phone && o.status !== 'delivered' ? `<a class="btn sm" href="tel:${esc(o.assignedTo.phone)}">📞 Call</a>` : ''}</div>
      ${o.status === 'out' && o.rider ? `<a class="btn block" style="margin-top:10px" href="${routeLink(o)}" target="_blank" rel="noopener">🗺️ Open route in Google Maps</a>` : ''}</div>` : ''}
    <div class="card" style="margin-top:12px">
      ${o.status === 'cancelled' ? `<div class="pill bad">This order was cancelled</div>` : `<div class="timeline">${flow.map((s, i) => `<div class="tl ${i <= idx ? 'done' : ''} ${i === idx ? 'cur' : ''}"><div class="dot">${i <= idx ? '✓' : ''}</div><div><div class="t">${esc(statusName(s, o.mode))}</div>${when(s) ? `<div class="small muted">${fmtTime(when(s))}</div>` : ''}</div></div>`).join('')}</div>`}
    </div>
    ${o.paid && o.status !== 'cancelled' ? `<div class="card inv-ready" style="margin-top:12px"><div class="row"><div class="avatar">🧾</div><div style="flex:1"><b>Your ${S.cfg.tax && S.cfg.tax.enabled ? 'tax invoice' : 'bill'} is ready</b><div class="small muted">Invoice ${esc(invoiceNo(o))} · ${rupee(o.total)} paid</div></div></div>
      <a class="btn primary block" style="margin-top:10px" href="#/invoice/${o.id}">View & download invoice</a></div>` : ''}
    <div class="card" style="margin-top:12px"><h3>Order activity</h3>${activityHtml(o)}</div>`;
}

async function renderOrder(id) {
  const fresh = location.hash.endsWith('/new');
  let o;
  try { o = await Api.get('/api/orders/' + id); } catch (e) { app().innerHTML = `${shopHeader('#/')}<div class="narrow"><div class="empty"><div class="big">🤷</div>Order not found.</div></div>`; return; }
  const showMap = o2 => o2.mode === 'delivery' && o2.status === 'out';
  app().innerHTML = `${shopHeader('#/')}<div class="narrow page-pad">
    ${fresh ? `<div class="card" style="margin-top:18px;text-align:center;background:var(--brand-soft);border-color:transparent"><div style="font-size:44px">🎉</div><h2>Order placed!</h2><p class="muted" style="margin:0">Order #${o.number} · ${rupee(o.total)}</p></div>` : `<h2 style="margin-top:18px">Order #${o.number}</h2>`}
    <div id="map-wrap" style="margin-top:12px">${showMap(o) ? mapBox(o) : ''}</div>
    <div id="track-dyn">${trackDynamic(o)}</div>
    <div class="card" style="margin-top:12px"><div class="bill">
      ${o.lines.map(l => `<div class="r"><span>${l.qty} × ${esc(l.name)}${l.variant ? ` (${esc(l.variant)})` : ''}${l.option2 ? ` · ${esc(l.option2)}` : ''}${l.addons && l.addons.length ? `<br><span class="small muted">+ ${esc(l.addons.map(a => a.name).join(', '))}</span>` : ''}${gstNote(l)}</span><span>${rupee(l.total)}</span></div>`).join('')}
      ${discountRowsHtml(o)}
      ${o.deliveryFee ? `<div class="r"><span>Delivery${chargeNote(o, 'delivery')}</span><span>${rupee(o.deliveryFee)}</span></div>` : ''}
      ${o.smallCart ? `<div class="r"><span>Small cart fee${chargeNote(o, 'smallcart')}</span><span>${rupee(o.smallCart)}</span></div>` : ''}
      ${o.packing ? `<div class="r"><span>Packing${chargeNote(o, 'packing')}</span><span>${rupee(o.packing)}</span></div>` : ''}
      ${taxRowsHtml(o)}
      <div class="r total"><span>Total</span><span>${rupee(o.total)}</span></div>
    </div>
    ${gstSummaryHtml(o)}
    ${S.cfg.fssai || (S.cfg.tax && S.cfg.tax.enabled && S.cfg.tax.gstin) ? `<p class="small muted" style="margin:8px 0 0">${S.cfg.tax && S.cfg.tax.enabled && S.cfg.tax.gstin ? `GSTIN ${esc(S.cfg.tax.gstin)}` : ''}${S.cfg.fssai && S.cfg.tax && S.cfg.tax.enabled && S.cfg.tax.gstin ? ' · ' : ''}${S.cfg.fssai ? `FSSAI Lic. No. ${esc(S.cfg.fssai)}` : ''}</p>` : ''}
    <p class="small muted" style="margin-bottom:0">${esc(MODE_NAMES()[o.mode])}${o.table ? ` · Table ${esc(o.table)}` : ''}${o.slot ? ` · ${esc(o.slot)}` : ''} · ${o.payment === 'upi' ? 'UPI' : 'Cash'} · ${fmtTime(o.createdAt)}</p></div>
    <div class="row wrap" style="margin-top:14px">
      ${S.cfg.phone ? `<a class="btn" style="flex:1" href="${waLink(S.cfg.phone, orderSummaryText(o))}" target="_blank" rel="noopener">💬 Send order on WhatsApp</a><a class="btn" href="tel:${esc(S.cfg.phone)}">📞 Call store</a>` : ''}
    </div>
    <a class="btn ghost block" href="#/" style="margin-top:8px">← Back to store</a>
  </div>`;
  let mapAt = o.rider ? { lat: o.rider.lat, lng: o.rider.lng } : null;
  if (['delivered', 'cancelled'].includes(o.status)) return;
  pollTimer = setInterval(async () => {
    let n; try { n = await Api.get('/api/orders/' + id); } catch { return; }
    $('#track-dyn') && ($('#track-dyn').innerHTML = trackDynamic(n));
    const wrap = $('#map-wrap'); if (!wrap) return;
    if (showMap(n)) {
      // only reload the map when the delivery boy has moved a bit, so it doesn't flicker
      const moved = n.rider && (!mapAt || Core.distanceM(mapAt, n.rider) > 40);
      if (!wrap.innerHTML || moved || Api.demo) { wrap.innerHTML = mapBox(n); if (n.rider) mapAt = { lat: n.rider.lat, lng: n.rider.lng }; }
    } else wrap.innerHTML = '';
    if (['delivered', 'cancelled'].includes(n.status)) stopPolling();
  }, o.mode === 'delivery' ? 8000 : 15000);
}

function renderMyOrders() {
  const mine = ls.get('sk_my_orders', []);
  if (S.cust && quick()) return go('#/account');
  app().innerHTML = `${shopHeader('#/')}<div class="narrow page-pad"><h2 style="margin-top:18px">My orders</h2>
    ${mine.length ? `<div class="card">${mine.map(o => `<a class="line" href="#/order/${o.id}" style="text-decoration:none"><div class="thumb">🧾</div><div style="flex:1"><b>Order #${o.number}</b><div class="small muted">${fmtTime(o.at)}</div></div><b>${rupee(o.total)}</b></a>`).join('')}</div>`
    : `<div class="empty"><div class="big">🧾</div>No orders on this phone yet.</div>`}</div>`;
}

function renderCustomerAppOnly() {
  app().innerHTML = `${storeHeader('#/')}<div class="narrow"><div class="empty"><div class="big">🛍️</div>This app is for shopping.<br>Staff use the <b>${esc(S.cfg.name)} Staff</b> app.<br><br><a class="btn primary" href="#/">Back to the shop</a></div></div>`;
}

// ================= staff area (admin / owner / manager / cashier / delivery) =================
let events = null;
function staffTabs() {
  const t = [];
  if (can('viewOrders')) t.push(['orders', 'Orders']);
  if (can('pack')) t.push(['counter', 'Counter']);
  if (S.me && S.me.role === 'delivery') t.push(['deliveries', 'My deliveries']);
  if (can('products')) t.push(['products', L('products') === 'Menu' ? 'Menu' : 'Products']);
  if (can('offers') && quick()) t.push(['offers', 'Offers']);
  t.push(['cash', 'Cash']);
  if (can('staff')) t.push(['staff', 'Staff']);
  if (can('settings')) t.push(['settings', 'Settings']);
  t.push(['me', '👤']);
  return t;
}
const homeTab = () => S.me && S.me.role === 'delivery' ? 'deliveries' : 'orders';
function adminShell(tab, inner) {
  const c = S.cfg;
  return `<div class="admin"><header class="admin-top"><div class="wrap-page inner">
      <div class="logo" style="width:34px;height:34px;font-size:18px">${c.logoImage ? `<img src="${esc(c.logoImage)}" alt="">` : esc(c.logoEmoji || '🛍️')}</div>
      <nav class="tabs">${staffTabs().map(([k, t]) => `<a href="#/admin/${k}" class="${tab === k || (tab === 'product' && k === 'products') || (tab === 'pick' && k === 'orders') ? 'on' : ''}" ${k === 'me' ? `title="My account"` : ''}>${esc(t)}</a>`).join('')}</nav>
      <span class="spacer"></span>
      <span class="who small"><b>${esc(S.me.name)}</b><br>${esc(roleLabel(S.me.role))}</span>
      ${S.me.role !== 'delivery' ? `<a href="#/" class="btn sm" style="background:transparent;color:#fff;border-color:#3a3e46" target="_blank"><span class="store-link-txt">Store </span>↗</a>` : ''}
    </div></header>${Tracker.bar()}<div class="wrap-page" style="padding-bottom:60px">${inner}</div></div>`;
}

function renderLogin() {
  const demoTeam = Api.demo ? Demo.env.db.users.filter(u => u.active !== false) : [];
  app().innerHTML = `<div class="narrow"><div class="card login-box stack">
    <div style="text-align:center"><div class="logo" style="margin:0 auto 10px">${esc(S.cfg.logoEmoji || '🛍️')}</div><h2>${esc(S.cfg.name)}</h2><div class="muted">Staff login</div></div>
    <label class="f"><span>Login name</span><input type="text" id="l-user" autocomplete="username" autocapitalize="none" value="${esc(ls.get('sk_last_user', ''))}"></label>
    <label class="f"><span>Password / PIN</span><input type="password" id="l-pw" autocomplete="current-password"></label>
    <button class="btn primary block lg" data-act="login">Log in</button>
    ${demoTeam.length ? `<div class="small muted" style="text-align:center">Demo — tap to log in as:</div><div class="row wrap" style="justify-content:center">${demoTeam.map(u => `<button class="btn sm" data-act="demoLogin" data-u="${esc(u.username)}">${Core.ROLES[u.role].emoji} ${esc(u.name.replace(/ \(.*/, ''))} · ${esc(roleLabel(u.role))}</button>`).join('')}</div><div class="small muted" style="text-align:center">Staff PIN is 1234; admin uses the password from setup.</div>` : ''}
    <a href="#/" class="btn ghost block">← Back to store</a></div></div>`;
  const u = $('#l-user'), p = $('#l-pw'); (u.value ? p : u).focus();
  p.onkeydown = e => { if (e.key === 'Enter') actions.login(); };
}

async function renderAdmin(tab, rest) {
  if (!ls.get('sk_token') || !S.me) return renderLogin();
  try {
    S.me = await Api.get('/api/me'); ls.set('sk_user', S.me);
    const allowed = staffTabs().map(t => t[0]).concat(can('products') ? ['product'] : [], can('pack') ? ['pick'] : [], can('offers') ? ['offers'] : []);
    if (!allowed.includes(tab)) return go('#/admin/' + homeTab());
    if (tab === 'orders') await renderAdminOrders();
    else if (tab === 'deliveries') await renderDeliveries();
    else if (tab === 'products') await renderAdminProducts();
    else if (tab === 'product') renderProductForm(rest);
    else if (tab === 'staff') await renderStaff();
    else if (tab === 'settings') renderSettings();
    else if (tab === 'me') renderMe();
    else if (tab === 'counter') renderCounter();
    else if (tab === 'cash') await renderCash();
    else if (tab === 'offers') await renderOffers();
    else if (tab === 'pick') await renderPick(rest);
    connectEvents();
    Tracker.sync();
  } catch (e) {
    if (e.status === 401) { logout(); renderLogin(); } else toast(e.message, 'bad');
  }
}
function logout() { ls.del('sk_token'); ls.del('sk_user'); S.me = null; S.ordersInit = false; S.orders = []; Tracker.stop(); if (events) { events.close(); events = null; } }

function connectEvents() {
  if (Api.demo || events) return;
  events = new EventSource('api/events?token=' + encodeURIComponent(ls.get('sk_token')));
  for (const ev of ['order', 'update', 'assigned', 'cash']) events.addEventListener(ev, e => onStaffEvent(ev, JSON.parse(e.data)));
  events.onerror = () => { events.close(); events = null; setTimeout(() => location.hash.startsWith('#/admin') && S.me && connectEvents(), 8000); };
}
function beep(times = 3) {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    for (let i = 0; i < times; i++) { const t = i * .25, o = ctx.createOscillator(), g = ctx.createGain(); o.frequency.value = 880; o.connect(g); g.connect(ctx.destination); g.gain.setValueAtTime(.25, ctx.currentTime + t); g.gain.exponentialRampToValueAtTime(.001, ctx.currentTime + t + .2); o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + .22); }
  } catch {}
  try { navigator.vibrate && navigator.vibrate([200, 100, 200]); } catch {}
}
function alertStaff(title, body) {
  beep(); toast(`🔔 ${title}`, 'ok');
  if (Native) { try { Native.notify(title, body || S.cfg.name); } catch {} return; }
  try { if (Notification.permission === 'granted') new Notification(title, { body }); } catch {}
}
// live events: new order, status change, assignment
function onStaffEvent(ev, d) {
  if (!S.me || !location.hash.startsWith('#/admin')) return;
  const r = S.me.role;
  if (ev === 'cash') {
    if (d.toId !== S.me.id) return;
    if (d.kind === 'new') alertStaff(`${d.from} handed you ${rupee(d.amount)} cash — please confirm`, 'Open the Cash tab');
    else if (d.kind === 'accepted') toast(`✓ ${d.from} confirmed ${rupee(d.amount)}${d.short ? ` (₹${d.short} short)` : ''}`, d.short ? 'bad' : 'ok');
    else if (d.kind === 'rejected') alertStaff(`${d.from} says the cash was NOT received`, 'Open the Cash tab');
    if (location.hash.startsWith('#/admin/cash')) renderCash().catch(() => {});
    return;
  }
  const where = d.channel === 'kiosk' ? ' (in-store screen)' : '';
  if (ev === 'order' && d.channel !== 'counter' && ['admin', 'owner', 'manager'].includes(r)) alertStaff(`New order #${d.number}${where} — ${rupee(d.total)}`, d.name || '');
  if (ev === 'order' && d.channel === 'kiosk' && d.status === 'accepted' && r === 'cashier') alertStaff(`New order #${d.number}${where} — please pack it`, d.name || '');
  if (ev === 'update' && r === 'cashier' && d.status === 'accepted') alertStaff('Order accepted — please pack it', '');
  if (ev === 'order' && d.channel === 'online' && d.status === 'accepted' && r === 'cashier') alertStaff(`New order #${d.number} — please pack it`, d.name || '');
  if (ev === 'update' && ['admin', 'owner', 'manager'].includes(r) && d.status === 'ready') toast('📦 An order is packed and ready');
  if (ev === 'assigned' && r === 'delivery' && d.riderId === S.me.id) alertStaff(`New delivery #${d.number}`, 'Open My deliveries');
  if (Api.demo && ev === 'sync' && r === 'delivery') { /* other tab changed something */ }
  const h = location.hash;
  if (h.startsWith('#/admin/orders')) renderAdminOrders().catch(() => {});
  if (h.startsWith('#/admin/deliveries')) renderDeliveries().catch(() => {});
  if (h.startsWith('#/admin/pick/') && S.pickOrder && d.id === S.pickOrder.id && ev === 'update') Api.get('/api/orders/' + d.id).then(o => { S.pickOrder = o; drawPick(); }).catch(() => {});
}

// ---------- orders (manager / cashier / owner / admin) ----------
const ORDER_FILTERS = [['active', 'Active'], ['new', 'New'], ['topack', 'To pack'], ['ready', 'Ready'], ['out', 'On the way'], ['done', 'Completed'], ['cancelled', 'Cancelled'], ['all', 'All']];
async function renderAdminOrders() {
  const [orders, staff] = await Promise.all([Api.get('/api/orders'), can('assign') ? Api.get('/api/users') : Promise.resolve([])]);
  S.orders = orders; S.staff = staff;
  if (!S.ordersInit) { S.ordersInit = true; S.orderFilter = S.me.role === 'cashier' ? 'topack' : 'active'; }
  const today = new Date().toDateString();
  const todays = S.orders.filter(o => new Date(o.createdAt).toDateString() === today && o.status !== 'cancelled');
  const active = S.orders.filter(o => !['delivered', 'cancelled'].includes(o.status));
  const f = S.orderFilter;
  const match = o => f === 'all' || (f === 'active' ? !['delivered', 'cancelled'].includes(o.status) : f === 'topack' ? ['accepted', 'preparing'].includes(o.status) : f === 'done' ? o.status === 'delivered' : o.status === f);
  const list = S.orders.filter(match).slice(0, 200);
  const count = k => S.orders.filter(o => k === 'topack' ? ['accepted', 'preparing'].includes(o.status) : o.status === k).length;
  const c = S.cfg;
  const y = window.scrollY;
  app().innerHTML = adminShell('orders', `
    <div class="stats">
      ${can('reports') ? `<div class="stat"><div class="k">Today's orders</div><div class="v">${todays.length}</div></div>
      <div class="stat"><div class="k">Today's sales</div><div class="v">${rupee(todays.reduce((s, o) => s + o.total, 0))}</div></div>` : `<div class="stat"><div class="k">New</div><div class="v">${count('new')}</div></div><div class="stat"><div class="k">To pack</div><div class="v">${count('topack')}</div></div>`}
      <div class="stat"><div class="k">Active orders</div><div class="v">${active.length}</div></div>
      <div class="stat"><div class="k">Store</div><div class="v" style="font-size:16px;padding-top:4px">${can('accept') ? `<label class="row" style="cursor:pointer"><span class="switch"><input type="checkbox" id="accepting" ${c.acceptingOrders ? 'checked' : ''}><i></i></span>${c.acceptingOrders ? 'Taking orders' : 'Paused'}</label>` : (c.acceptingOrders ? 'Taking orders' : 'Paused')}</div></div>
    </div>
    <div class="row wrap" style="margin-bottom:12px">
      <div class="chips" style="padding:0">${ORDER_FILTERS.map(([k, t]) => { const n = ['new', 'topack', 'ready', 'out'].includes(k) ? count(k) : 0; return `<button class="chip ${f === k ? 'on' : ''}" data-act="ofilter" data-f="${k}">${t}${n ? ` · ${n}` : ''}</button>`; }).join('')}</div>
      <span class="spacer"></span>
      ${!Native && 'Notification' in window && Notification.permission === 'default' ? `<button class="btn sm" data-act="askNotify">🔔 Enable alerts</button>` : ''}
      <button class="btn sm" data-act="refreshOrders">↻</button>
    </div>
    ${list.length ? `<div class="olist">${list.map(orderCard).join('')}</div>` : `<div class="empty"><div class="big">📭</div>${f === 'active' || f === 'topack' ? 'Nothing waiting right now. New orders will ring here.' : 'No orders here.'}</div>`}
  `);
  window.scrollTo(0, y);
  const acc = $('#accepting');
  if (acc) acc.onchange = async e => { await Api.post('/api/accepting', { on: e.target.checked }); S.cfg = await Api.get('/api/config'); renderAdminOrders(); toast(e.target.checked ? 'Store is taking orders' : 'Orders paused'); };
  if (!pollTimer) pollTimer = setInterval(() => { if (location.hash.startsWith('#/admin/orders')) renderAdminOrders().catch(() => {}); }, Api.demo ? 4000 : 60000);
}

function orderButtons(o) {
  const b = [], final = ['delivered', 'cancelled'].includes(o.status), bt = S.cfg.businessType;
  const btn = (s, label, cls = 'primary') => `<button class="btn ${cls} sm" style="flex:1" data-act="setStatus" data-id="${o.id}" data-s="${s}">${label}</button>`;
  if (o.status === 'new' && can('accept')) b.push(btn('accepted', '✓ Accept order'));
  if (o.status === 'new' && !can('accept')) b.push(`<span class="small muted">Waiting for the manager to accept</span>`);
  const pickList = quick() && can('pack') && ['accepted', 'preparing'].includes(o.status);
  if (pickList) b.push(`<a class="btn primary sm" style="flex:1" href="#/admin/pick/${o.id}">📦 ${o.status === 'accepted' ? 'Start packing' : 'Continue packing'} (${(o.picked || []).reduce((s2, n) => s2 + n, 0)}/${o.lines.reduce((s2, l) => s2 + l.qty, 0)})</a>`);
  if (o.status === 'accepted' && can('pack') && !pickList) b.push(btn('preparing', bt === 'food' || bt === 'bakery' ? '👨‍🍳 Start preparing' : '📦 Start packing'));
  if (o.status === 'preparing' && can('pack') && !pickList) b.push(btn('ready', o.mode === 'delivery' ? '✅ Packed — ready for delivery' : '✅ Mark ready'));
  if (o.status === 'ready' && o.mode !== 'delivery' && can('pack')) b.push(btn('delivered', o.mode === 'dinein' ? '🍽️ Served' : '🤝 Handed over'));
  if (o.status === 'ready' && o.mode === 'delivery') b.push(`<span class="small muted">${o.assignedTo ? `Waiting for ${esc(o.assignedTo.name)} to pick up` : 'Assign a delivery boy ↓'}</span>`);
  if (o.status === 'out' && can('accept')) b.push(btn('delivered', 'Mark delivered', ''));
  b.push(`<button class="btn sm" data-act="printBill" data-id="${o.id}">🖨️</button>`);
  if (!final && can('accept')) b.push(`<button class="btn sm danger" data-act="cancelOrder" data-id="${o.id}">Cancel</button>`);
  return b.join('');
}

function orderCard(o) {
  const pill = { new: 'brand', accepted: 'warn', preparing: 'warn', ready: 'ok', out: 'ok', delivered: '', cancelled: 'bad' }[o.status];
  const cu = o.customer, final = ['delivered', 'cancelled'].includes(o.status);
  const riders = S.staff.filter(u => u.role === 'delivery' && u.active);
  const busy = id => S.orders.filter(x => x.status === 'out' && x.assignedTo && x.assignedTo.id === id).length;
  const last = o.history[o.history.length - 1];
  return `<div class="ocard ${o.status === 'new' ? 'new' : ''}">
    <div class="row wrap"><b style="font-size:17px">#${o.number}</b><span class="pill ${pill}">${esc(statusName(o.status, o.mode))}</span>${o.speed === 'express' ? dueBadge(o) : o.speed === 'scheduled' ? `<span class="pill">🗓️ ${esc(o.slot)}</span>` : ''}<span class="spacer"></span><span class="small muted">${timeAgo(o.createdAt)}</span></div>
    <div class="small" style="margin-top:6px">${o.channel === 'kiosk' ? '<span class="pill brand">🖥️ In-store screen</span> ' : o.channel === 'counter' ? '<span class="pill">🧾 Counter</span> ' : ''}<b>${esc(cu.name)}</b>${cu.phone ? ` · <a href="tel:${esc(cu.phone)}">${esc(cu.phone)}</a> · <a href="${waLink(cu.phone, `Hi ${cu.name}, about your order #${o.number} from ${S.cfg.name}: `)}" target="_blank" rel="noopener">WhatsApp</a>` : ''}</div>
    <div class="small muted">${o.mode === 'delivery' ? '🛵 ' + esc(cu.address + (cu.landmark ? ', ' + cu.landmark : '') + (cu.pincode ? ' - ' + cu.pincode : '')) + (cu.geo ? ` · <a href="https://www.google.com/maps?q=${ll(cu.geo)}" target="_blank" rel="noopener">📍 pin</a>` : '') : o.mode === 'dinein' ? '🍽️ Table ' + esc(o.table) : '🏬 ' + esc(MODE_NAMES().pickup)}${o.slot ? ' · ⏰ ' + esc(o.slot) : ''}</div>
    <div class="oitems">${o.lines.map(l => `<div><span>${l.qty} × ${esc(l.name)}${l.variant ? ` <b>(${esc(l.variant)})</b>` : ''}${l.option2 ? ` · ${esc(l.option2)}` : ''}${l.addons && l.addons.length ? `<br><span class="muted small">+ ${esc(l.addons.map(a => a.name).join(', '))}</span>` : ''}${l.note ? `<br><span class="small" style="color:var(--warn)">“${esc(l.note)}”</span>` : ''}</span><span>${rupee(l.total)}</span></div>`).join('')}
      ${o.note ? `<div class="small" style="color:var(--warn);margin-top:6px">Note: ${esc(o.note)}</div>` : ''}</div>
    ${o.coupon || o.walletUsed || o.distanceKm != null ? `<div class="small muted" style="margin-bottom:4px">${[o.coupon ? `🎟️ ${esc(o.coupon.code)} −₹${o.coupon.off || 0}${o.coupon.freeDelivery ? ' (free delivery)' : ''}` : '', o.walletUsed ? `👛 wallet −₹${o.walletUsed}` : '', o.distanceKm != null ? `📍 ${o.distanceKm} km` : ''].filter(Boolean).join(' · ')}</div>` : ''}
    ${o.refundDue ? `<div class="row" style="margin-bottom:6px"><span class="pill warn">Refund ₹${o.refundDue} to customer</span>${can('payment') ? `<button class="btn sm" data-act="markRefunded" data-id="${o.id}">Mark refunded</button>` : ''}</div>` : ''}
    <div class="row"><b>${rupee(o.total)}</b><span class="pill ${o.paid ? 'ok' : ''}">${o.payment === 'upi' ? 'UPI' : 'Cash'} · ${o.paid ? 'Paid' : 'Unpaid'}</span><span class="spacer"></span>
      ${can('payment') && !(o.status === 'cancelled') ? `<button class="btn sm ghost" data-act="togglePaid" data-id="${o.id}">${o.paid ? 'Mark unpaid' : 'Mark paid'}</button>` : ''}</div>
    ${o.mode === 'delivery' && !final && can('assign') ? `<div class="row assign" style="margin-top:8px"><span class="small" style="font-weight:600">🛵 Delivery boy</span>
      <select data-assign="${o.id}" ${o.status === 'out' ? 'disabled' : ''}><option value="">— choose —</option>${riders.map(r => `<option value="${r.id}" ${o.assignedTo && o.assignedTo.id === r.id ? 'selected' : ''}>${esc(r.name)}${busy(r.id) ? ` (on ${busy(r.id)} delivery)` : r.onDuty === false ? ' (off duty)' : ' (free)'}</option>`).join('')}</select></div>
      ${!riders.length ? `<div class="small muted">No delivery boys yet — ${can('staff') ? '<a href="#/admin/staff">add one in Staff</a>' : 'ask the owner to add one'}.</div>` : ''}` : ''}
    ${o.mode === 'delivery' && o.assignedTo && (!can('assign') || final) ? `<div class="small" style="margin-top:8px">🛵 ${esc(o.assignedTo.name)}</div>` : ''}
    ${o.status === 'out' ? `<div class="small" style="margin-top:6px">${o.rider ? `📍 Live · ${fmtDist(riderDistance(o)) || 'location'} ${riderDistance(o) != null ? 'from customer' : ''} · ${ago(o.rider.at)} · <a href="${routeLink(o)}" target="_blank" rel="noopener">see on map</a>` : '⏳ Waiting for live location'}</div>` : ''}
    <div class="small muted" style="margin-top:6px">Last: ${esc(last.text)}</div>
    <div class="row wrap" style="margin-top:10px">${orderButtons(o)}</div>
    <div class="row" style="margin-top:6px"><a class="small" href="#/order/${o.id}" target="_blank">Customer tracking page ↗</a><span class="spacer"></span><button class="btn sm ghost" data-act="showLog" data-id="${o.id}">Activity log</button></div>
  </div>`;
}

// ---------- delivery boy ----------
// Shares the phone's GPS for every order that's out for delivery, while this page is open.
const Tracker = {
  watch: null, last: 0, pos: null, status: 'off', err: '', sim: null, wake: null, out: [],
  bar() {
    if (!S.me || S.me.role !== 'delivery' || !this.out.length) return '';
    const cls = this.status === 'on' ? 'ok' : this.status === 'error' ? 'bad' : 'warn';
    return `<div class="track-bar ${cls}"><div class="wrap-page row"><span class="live-dot"></span><span style="flex:1">${this.status === 'on' ? `Sharing live location with ${this.out.length} customer${this.out.length > 1 ? 's' : ''}${this.pos ? ` · ±${Math.round(this.pos.acc)} m` : ''}${Native ? ' · works with screen off' : ''}` : this.status === 'error' ? esc(this.err) : 'Getting your location…'}</span>${Native && this.status === 'error' ? `<button class="btn sm" data-act="openGpsTest">Fix</button>` : ''}${Api.demo ? `<button class="btn sm" data-act="simDrive">${this.sim ? '⏸ Stop' : '▶️ Simulate drive'}</button>` : ''}</div></div>`;
  },
  refreshBar() { const old = $('.track-bar'); const html = this.bar(); if (old) old.outerHTML = html || ''; else if (html) $('.admin-top') && $('.admin-top').insertAdjacentHTML('afterend', html); },
  async sync() {
    if (!S.me || S.me.role !== 'delivery') return this.stop();
    try { this.out = (await Api.get('/api/orders')).filter(o => o.status === 'out'); } catch { return; }
    if (this.out.length) this.start(); else this.stop();
    this.refreshBar();
  },
  start() {
    if (Native) return this.startNative();
    if (this.watch != null || this.sim) return;
    if (!('geolocation' in navigator)) return this.setErr('This phone/browser has no GPS access.');
    if (!window.isSecureContext) return this.setErr('Live location needs the store opened over https:// (your Cloudflare domain).');
    this.status = 'wait';
    this.watch = navigator.geolocation.watchPosition(p => this.onPos({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy, speed: p.coords.speed }),
      e => this.setErr(e.code === 1 ? 'Location permission denied — allow location for this site in Chrome settings.' : 'Could not get GPS — ' + e.message),
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 });
    this.keepAwake();
    clearInterval(this.beat);
    this.beat = setInterval(() => { if (this.pos && Date.now() - this.last > 30000) this.onPos(this.pos, true); }, 10000);
  },
  // App: the phone's own GPS service keeps sharing even with the screen off or Google Maps open
  startNative() {
    const base = location.href.split('#')[0].replace(/index\.html$/, '');
    const r = Native.startTracking(JSON.stringify({ base, token: ls.get('sk_token'), orders: this.out.map(o => ({ id: o.id, number: o.number })) }));
    if (r === 'asking-permission') this.status = 'wait';
    if (!this.nativePoll) this.nativePoll = setInterval(() => this.readNative(), 3000);
    this.readNative();
  },
  readNative() {
    let st = {}; try { st = JSON.parse(Native.trackingStatus()); } catch {}
    this.native = st;
    if (st.running && !st.test) { this.status = 'on'; if (st.fixAt) this.pos = { lat: st.lat, lng: st.lng, acc: st.acc }; }
    else if (/permission/i.test(st.lastResult || '')) this.setErr('Allow location for StoreKart (Precise) to share your live location.');
    this.refreshBar();
  },
  stop() {
    if (Native) { try { Native.stopTracking(); } catch {} clearInterval(this.nativePoll); this.nativePoll = null; }
    if (this.watch != null) navigator.geolocation.clearWatch(this.watch);
    this.watch = null; clearInterval(this.sim); this.sim = null; clearInterval(this.beat); clearTimeout(this.pending); this.status = 'off'; this.out = [];
    try { this.wake && this.wake.release(); } catch {} this.wake = null;
  },
  setErr(msg) { this.status = 'error'; this.err = msg; this.refreshBar(); },
  async keepAwake() { try { if ('wakeLock' in navigator) this.wake = await navigator.wakeLock.request('screen'); } catch {} },
  async onPos(pos, force) {
    this.pos = pos; this.status = 'on';
    const wait = 8000 - (Date.now() - this.last);
    if (!force && wait > 0) {
      // too soon — send this newest position as soon as the gap is over
      clearTimeout(this.pending); this.pending = setTimeout(() => this.onPos(this.pos, true), wait);
      return this.refreshBar();
    }
    clearTimeout(this.pending);
    this.last = Date.now();
    for (const o of this.out) { try { await Api.post(`/api/orders/${o.id}/location`, pos); } catch (e) { if (e.status === 409 || e.status === 403) this.sync(); } }
    this.refreshBar();
    if (location.hash.startsWith('#/admin/deliveries')) renderDeliveries(true).catch(() => {});
  },
  // preview only: pretend to ride towards the customer
  toggleSim() {
    if (this.sim) { clearInterval(this.sim); this.sim = null; return this.refreshBar(); }
    const o = this.out[0]; if (!o) return;
    const dest = o.customer.geo || { lat: 26.9124, lng: 75.7873 };
    let p = this.pos || { lat: dest.lat + 0.018, lng: dest.lng + 0.022 };
    this.sim = setInterval(() => {
      p = { lat: p.lat + (dest.lat - p.lat) * 0.15, lng: p.lng + (dest.lng - p.lng) * 0.15, acc: 8 + Math.random() * 6, speed: 7 };
      this.onPos(p, true);
    }, 2500);
    this.refreshBar();
  },
};
window.__skAppResumed = () => { if (S.me && S.me.role === 'delivery') Tracker.sync(); };
window.__skTrackingDenied = () => Tracker.setErr('Location permission denied — tap Fix to allow it.');
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && Tracker.watch != null) Tracker.keepAwake(); });

async function renderDeliveries(quiet) {
  const list = await Api.get('/api/orders');
  const mine = list.filter(o => !['delivered', 'cancelled'].includes(o.status));
  const done = list.filter(o => o.status === 'delivered');
  Tracker.out = list.filter(o => o.status === 'out');
  const cash = done.filter(o => o.payment === 'cod' && o.paid).reduce((s, o) => s + o.total, 0);
  const html = adminShell('deliveries', `
    <div class="row" style="margin:16px 0 8px"><h2 style="margin:0">Hi ${esc(S.me.name)} 👋</h2><span class="spacer"></span><button class="btn sm" data-act="refreshDeliveries">↻</button></div>
    <label class="duty ${S.me.onDuty !== false ? 'on' : 'off'}" style="margin-bottom:12px;cursor:pointer"><span class="switch"><input type="checkbox" data-act="dutyToggle" ${S.me.onDuty !== false ? 'checked' : ''}><i></i></span><span style="flex:1">${S.me.onDuty !== false ? 'On duty — new orders can come to you' : 'Off duty — you won’t get new orders'}</span></label>
    <div class="stats" style="grid-template-columns:repeat(3,1fr)"><div class="stat"><div class="k">To deliver</div><div class="v">${mine.length}</div></div><div class="stat"><div class="k">Delivered today</div><div class="v">${done.length}</div></div><div class="stat"><div class="k">Cash collected</div><div class="v">${rupee(cash)}</div><a class="small" href="#/admin/cash">Hand over cash →</a></div></div>
    ${mine.length ? `<div class="olist">${mine.map(deliveryCard).join('')}</div>` : `<div class="empty"><div class="big">🛵</div>No deliveries assigned right now.<br>You'll hear a beep when the manager gives you one.</div>`}
    ${done.length ? `<h3 style="margin-top:24px">Done today</h3><div class="card">${done.map(o => `<div class="line"><div class="thumb">✅</div><div style="flex:1"><b>#${o.number} · ${esc(o.customer.name)}</b><div class="small muted">${esc(o.customer.address)}</div></div><div style="text-align:right"><b>${rupee(o.total)}</b><div class="small muted">${o.payment === 'cod' ? 'Cash' : 'UPI'}</div></div></div>`).join('')}</div>` : ''}
    <p class="small muted" style="margin-top:20px">${Native ? 'The StoreKart app keeps sharing your location even with the screen off or while you use Google Maps. Come back here to mark the order delivered.' : 'Keep this page open while delivering — your phone shares its location only while the page is on screen. Tip: install the StoreKart Android app so tracking also works with the screen off.'}</p>`);
  if (quiet && $('.olist') && document.activeElement && document.activeElement.type === 'checkbox') return; // don't wipe a ticked box
  app().innerHTML = html;
  if (!pollTimer) pollTimer = setInterval(() => { if (location.hash.startsWith('#/admin/deliveries')) { renderDeliveries(true).catch(() => {}); Tracker.sync(); } }, Api.demo ? 4000 : 30000);
  Tracker.sync();
}
function deliveryCard(o) {
  const cu = o.customer, cod = o.payment === 'cod' && !o.paid, d = riderDistance(o);
  return `<div class="ocard ${o.status === 'out' ? 'new' : ''}">
    <div class="row"><b style="font-size:17px">#${o.number}</b><span class="pill ${o.status === 'out' ? 'ok' : o.status === 'ready' ? 'brand' : 'warn'}">${o.status === 'out' ? 'On the way' : o.status === 'ready' ? 'Ready to pick up' : 'Being packed…'}</span><span class="spacer"></span>${cod ? `<span class="pill warn">Collect ${rupee(o.total)}</span>` : `<span class="pill ok">Paid</span>`}</div>
    <div style="margin-top:8px"><b>${esc(cu.name)}</b></div>
    <div>${esc(cu.address)}${cu.landmark ? `<br><span class="muted">Near ${esc(cu.landmark)}</span>` : ''}${cu.pincode ? ` · ${esc(cu.pincode)}` : ''}</div>
    ${o.status === 'out' && d != null ? `<div class="small muted">${fmtDist(d)} to go</div>` : ''}
    <div class="small muted" style="margin-top:4px">${o.lines.reduce((s, l) => s + l.qty, 0)} items · ${o.lines.map(l => esc(l.name)).slice(0, 3).join(', ')}${o.lines.length > 3 ? '…' : ''}</div>
    ${o.note ? `<div class="small" style="color:var(--warn)">Note: ${esc(o.note)}</div>` : ''}
    <div class="row wrap" style="margin-top:10px"><a class="btn sm" style="flex:1" href="tel:${esc(cu.phone)}">📞 Call</a><a class="btn sm" style="flex:1" href="${waLink(cu.phone, `Hi ${cu.name}, I'm ${S.me.name} from ${S.cfg.name} with your order #${o.number}.`)}" target="_blank" rel="noopener">💬 WhatsApp</a><a class="btn sm" style="flex:1" href="${navLink(o)}" target="_blank" rel="noopener">🧭 Navigate</a></div>
    ${o.status === 'out' ? `
      ${cod ? `<label class="check" style="margin-top:10px"><input type="checkbox" id="cash-${o.id}"><span>I collected <b>${rupee(o.total)}</b> cash</span></label>` : ''}
      <button class="btn primary lg block" style="margin-top:10px" data-act="riderDelivered" data-id="${o.id}" data-cod="${cod ? 1 : 0}">✓ Delivered</button>`
    : `<button class="btn primary lg block" style="margin-top:10px" data-act="riderStart" data-id="${o.id}" ${o.status === 'ready' ? '' : 'disabled'}>${o.status === 'ready' ? '🛵 Picked up — start delivery' : 'Wait — order is being packed'}</button>`}
  </div>`;
}

// ---------- staff management (owner / admin) ----------
async function renderStaff() {
  S.staff = await Api.get('/api/users');
  if (!S.orders.length) S.orders = await Api.get('/api/orders');
  const today = new Date().toDateString();
  const did = (u, test) => S.orders.reduce((n, o) => n + o.history.filter(h => h.by && h.by.id === u.id && new Date(h.at).toDateString() === today && test(h)).length, 0);
  const order = ['admin', 'owner', 'manager', 'cashier', 'delivery'];
  const list = S.staff.slice().sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role) || a.name.localeCompare(b.name));
  app().innerHTML = adminShell('staff', `
    <div class="row wrap" style="margin:16px 0"><h2 style="margin:0">Staff <span class="muted" style="font-weight:500">(${S.staff.length})</span></h2><span class="spacer"></span><button class="btn primary" data-act="editStaff" data-id="">+ Add staff</button></div>
    <div class="roles-help">${Object.entries(Core.ROLES).map(([k, r]) => `<div><b>${r.emoji} ${esc(r.label)}</b><span class="small muted">${esc(r.about)}</span></div>`).join('')}</div>
    <div style="overflow-x:auto;margin-top:14px"><table class="ptable"><thead><tr><th>Name</th><th>Role</th><th>Login</th><th>Today</th><th>Active</th><th></th></tr></thead><tbody>
    ${list.map(u => {
      const stats = u.role === 'delivery' ? `${did(u, h => h.status === 'delivered')} delivered` : u.role === 'cashier' ? `${did(u, h => h.status === 'ready')} packed` : `${did(u, h => h.status === 'accepted')} accepted`;
      const locked = u.role === 'admin' && S.me.role !== 'admin';
      return `<tr><td><b>${esc(u.name)}</b>${u.id === S.me.id ? ' <span class="pill">you</span>' : ''}${u.fromDukaan ? ' <span class="pill brand" title="Signs in with their Dukaan name and PIN">🔗 Dukaan login</span>' : ''}<div class="small muted">${esc(u.phone || '')}</div></td>
        <td><span class="pill">${Core.ROLES[u.role].emoji} ${esc(roleLabel(u.role))}</span></td><td class="small">${esc(u.username)}</td><td class="small">${stats}</td>
        <td>${locked || u.id === S.me.id ? (u.active ? 'Yes' : 'No') : `<label class="switch"><input type="checkbox" data-act="staffActive" data-id="${u.id}" ${u.active ? 'checked' : ''}><i></i></label>`}</td>
        <td>${locked ? '' : `<button class="btn sm" data-act="editStaff" data-id="${u.id}">Edit</button>`}</td></tr>`;
    }).join('')}</tbody></table></div>
    <p class="small muted">Each person logs in at <b>${esc(location.origin + location.pathname)}#/admin</b> with their own login name and PIN, and sees only what their role allows. On Android they can tap “Add to Home screen” to keep it like an app.</p>`);
}
function staffForm(u) {
  const isNew = !u; u = u || { name: '', username: '', phone: '', role: 'delivery', active: true };
  const roles = Object.keys(Core.ROLES).filter(r => r !== 'admin' || S.me.role === 'admin');
  openModal(`<div class="sheet" data-stop><div class="sheet-body stack">
    <div class="row"><h2 style="flex:1;margin:0">${isNew ? 'Add staff' : 'Edit ' + esc(u.name)}</h2><button class="icon-btn" data-act="closeModal">✕</button></div>
    <label class="f"><span>Name *</span><input type="text" id="u-name" value="${esc(u.name)}"></label>
    <div class="grid2"><label class="f"><span>Login name *</span><input type="text" id="u-user" value="${esc(u.username)}" autocapitalize="none" placeholder="e.g. ramesh"></label>
    <label class="f"><span>Mobile (customers see it for delivery)</span><input type="tel" id="u-phone" value="${esc(u.phone)}"></label></div>
    <div><span class="small" style="font-weight:600">Role *</span><div class="opt-list" style="margin-top:6px">${roles.map(r => `<label class="opt ${u.role === r ? 'on' : ''}"><input type="radio" name="u-role" value="${r}" ${u.role === r ? 'checked' : ''} ${u.id === S.me.id ? 'disabled' : ''}><span style="flex:1"><b>${Core.ROLES[r].emoji} ${esc(Core.ROLES[r].label)}</b><br><span class="small muted">${esc(Core.ROLES[r].about)}</span></span></label>`).join('')}</div></div>
    <label class="f"><span>${isNew ? 'Password / PIN * (4+ characters)' : 'New password / PIN (leave empty to keep)'}</span><input type="text" id="u-pw" autocomplete="off" placeholder="${isNew ? 'e.g. 4-digit PIN' : ''}"></label>
    <div class="row">${!isNew && u.id !== S.me.id ? `<button class="btn danger" data-act="delStaff" data-id="${u.id}">Remove</button>` : ''}<span class="spacer"></span><button class="btn primary lg" data-act="saveStaff" data-id="${isNew ? '' : u.id}">Save</button></div>
  </div></div>`);
  $$('input[name=u-role]').forEach(i => i.onchange = () => $$('.opt').forEach(o => o.classList.toggle('on', $('input', o).checked)));
}

// ---------- my account (everyone) ----------
function renderMe() {
  app().innerHTML = adminShell('me', `<div class="narrow" style="max-width:520px;padding:16px 0">
    <div class="card stack"><div class="row"><div class="avatar">${Core.ROLES[S.me.role].emoji}</div><div><h2 style="margin:0">${esc(S.me.name)}</h2><div class="muted">${esc(roleLabel(S.me.role))} · login: ${esc(S.me.username)}</div></div></div>
      <div class="small muted">${esc(Core.ROLES[S.me.role].about)}</div></div>
    <div class="card stack" style="margin-top:12px"><h3>Change my password / PIN</h3>
      <label class="f"><span>Current</span><input type="password" id="pw-cur" autocomplete="current-password"></label>
      <label class="f"><span>New</span><input type="password" id="pw-new" autocomplete="new-password"></label>
      <button class="btn" data-act="changePw">Change password</button></div>
    ${Native ? `<div class="card stack" style="margin-top:12px"><h3>📱 This phone</h3><div class="small muted">StoreKart app ${esc(Native.version())}</div>
      <button class="btn block" data-act="openGpsTest">📍 GPS & phone test</button>${FixedStore ? '' : '<button class="btn block" data-act="changeStore">🔗 Change store address</button>'}</div>`
      : ('Notification' in window && Notification.permission !== 'granted' ? `<button class="btn block" style="margin-top:12px" data-act="askNotify">🔔 Turn on order alerts</button>` : '')}
    <button class="btn block lg" style="margin-top:12px" data-act="logout">Log out</button>
  </div>`);
}

function printBill(o) {
  const c = S.cfg, gstOn = !!(c.tax && c.tax.enabled);
  const lines = o.lines || [];
  const hasHsn = gstOn && lines.some(l => l.hsn);
  const breakup = o.taxBreakup && o.taxBreakup.length ? o.taxBreakup : [];
  const r = (label, val, bold) => `<tr><td>${bold ? '<b>' : ''}${label}${bold ? '</b>' : ''}</td><td class="n">${bold ? '<b>' : ''}${val}${bold ? '</b>' : ''}</td></tr>`;
  $('#print-area').className = '';
  $('#print-area').innerHTML = `<h2>${esc(c.name)}</h2><div class="c">${esc(c.address || '')}${c.phone ? '<br>Ph: ' + esc(c.phone) : ''}
      ${gstOn && c.tax.gstin ? `<br>GSTIN: ${esc(c.tax.gstin)}` : ''}${c.fssai ? `<br>FSSAI Lic. No.: ${esc(c.fssai)}` : ''}</div>
    <div class="c inv-title">${gstOn ? 'TAX INVOICE' : 'BILL'}</div><hr>
    <div>Bill No: ${o.number}<br>Date: ${fmtTime(o.createdAt)}<br>${esc(MODE_NAMES()[o.mode])}${o.table ? ' · Table ' + esc(o.table) : ''}
      ${o.customer.name && !['Guest', 'Counter customer'].includes(o.customer.name) ? `<br>Customer: ${esc(o.customer.name)}` : ''}${o.customer.phone ? ' ' + esc(o.customer.phone) : ''}${o.mode === 'delivery' ? '<br>' + esc(o.customer.address) : ''}</div><hr>
    <table><tr><td><b>Item</b></td>${hasHsn ? '<td><b>HSN</b></td>' : ''}<td class="n"><b>Qty</b></td><td class="n"><b>Amt</b></td></tr>
    ${lines.map(l => `<tr><td>${esc(l.name)}${l.variant ? ` (${esc(l.variant)})` : ''}${l.option2 ? ` ${esc(l.option2)}` : ''}${l.addons && l.addons.length ? `<br>&nbsp;+ ${esc(l.addons.map(a => a.name).join(', '))}` : ''}${gstOn && l.gstRate != null ? `<br>&nbsp;@ ${fmt2(l.unitPrice)} · GST ${l.gstRate}%${l.taxIncl ? ' incl.' : ''}` : ''}</td>${hasHsn ? `<td>${esc(l.hsn || '')}</td>` : ''}<td class="n">${l.qty}</td><td class="n">${fmt2(l.total)}</td></tr>`).join('')}</table><hr>
    <table>${r('Item total', fmt2(o.subtotal))}${o.discount ? r(`Discount${o.coupon ? ' ' + esc(o.coupon.code) : ''}${o.walletUsed ? ' + wallet' : ''}`, '−' + fmt2(o.discount)) : ''}${o.smallCart ? r('Small cart fee', fmt2(o.smallCart)) : ''}
    ${o.deliveryFee ? r('Delivery' + ((o.charges || []).find(x => x.kind === 'delivery') ? ` (incl. GST ${(o.charges.find(x => x.kind === 'delivery')).gstRate}%)` : ''), fmt2(o.deliveryFee)) : ''}${o.packing ? r('Packing' + ((o.charges || []).find(x => x.kind === 'packing') ? ` (incl. GST ${(o.charges.find(x => x.kind === 'packing')).gstRate}%)` : ''), fmt2(o.packing)) : ''}
    ${gstSplit(o).map(x => r(`CGST @ ${x.rate / 2}%`, fmt2(x.cgst)) + r(`SGST @ ${x.rate / 2}%`, fmt2(x.sgst))).join('') || (o.tax ? r('GST', fmt2(o.tax)) : '')}
    ${r('TOTAL', '₹' + fmt2(o.total), true)}</table>
    ${gstOn && breakup.length ? `<hr><table class="gst-t"><tr><td><b>GST%</b></td><td class="n"><b>Taxable</b></td><td class="n"><b>CGST</b></td><td class="n"><b>SGST</b></td></tr>
      ${breakup.map(x => `<tr><td>${x.rate}%</td><td class="n">${fmt2(x.taxable)}</td><td class="n">${fmt2(x.cgst)}</td><td class="n">${fmt2(x.sgst)}</td></tr>`).join('')}</table>
      ${o.taxIncluded ? `<div class="c">(Includes GST of ₹${fmt2(o.taxIncluded)} inside prices/charges)</div>` : ''}` : ''}<hr>
    <div class="c">${o.payment === 'upi' ? 'UPI' : 'Cash'} · ${o.paid ? 'PAID' : 'UNPAID'}<br>Thank you! Visit again 🙏</div>`;
  if (Native) Native.printPage(); else window.print();
}

// ---- products admin ----
async function renderAdminProducts() {
  S.products = await Api.get('/api/products');
  const c = S.cfg;
  const q = (S.adminQ || '').toLowerCase();
  const list = S.products.filter(p => !q || (p.name + ' ' + p.category).toLowerCase().includes(q));
  app().innerHTML = adminShell('products', `
    <div class="row wrap" style="margin:16px 0">
      <h2 style="margin:0">${esc(L('products') === 'Menu' ? 'Menu' : 'Products')} <span class="muted" style="font-weight:500">(${S.products.length})</span></h2><span class="spacer"></span>
      <input type="search" id="aq" placeholder="Search…" value="${esc(S.adminQ || '')}" style="max-width:220px">
      <a class="btn primary" href="#/admin/product/new">+ Add ${esc(L('product'))}</a>
    </div>
    ${list.length ? `<div style="overflow-x:auto"><table class="ptable"><thead><tr><th></th><th>Name</th><th>Category</th><th>Price</th><th>In stock</th><th></th></tr></thead><tbody>
    ${list.map(p => `<tr>
      <td style="width:56px"><div class="thumb" style="width:44px;height:44px;font-size:22px">${imgOrEmoji(p)}</div></td>
      <td><b>${esc(p.name)}</b>${p.featured ? ' <span class="pill brand">⭐</span>' : ''}${c.features && c.features.veg && p.veg != null ? ` <span class="veg-dot ${p.veg ? '' : 'nv'}"></span>` : ''}<div class="small muted">${p.variants && p.variants.length ? esc(p.variants.map(v => v.name).join(', ')) : esc(p.unit || '')}${p.stock != null ? ` · ${p.stock} left` : ''}${p.link && p.link.item ? ` · <span class="pill brand">🔗 Dukaan${p.dkStock != null ? ': ' + p.dkStock : ''}</span>` : (p.variants || []).some(v => v.link && v.link.item) ? ' · <span class="pill brand">🔗 Dukaan</span>' : ''}</div></td>
      <td class="small">${esc(p.category)}</td>
      <td>${rupee(fromPrice(p))}${p.mrp ? `<div class="mrp" style="margin:0">${rupee(p.mrp)}</div>` : ''}</td>
      <td><label class="switch"><input type="checkbox" data-act="stockToggle" data-id="${p.id}" ${p.inStock ? 'checked' : ''}><i></i></label></td>
      <td style="white-space:nowrap"><a class="btn sm" href="#/admin/product/${p.id}">Edit</a></td></tr>`).join('')}
    </tbody></table></div>` : `<div class="empty"><div class="big">📦</div>No ${esc(L('product'))}s yet.<br><br><a class="btn primary" href="#/admin/product/new">+ Add your first ${esc(L('product'))}</a></div>`}
  `);
  const aq = $('#aq'); aq.oninput = () => { S.adminQ = aq.value; const pos = aq.selectionStart; renderAdminProducts().then(() => { const n = $('#aq'); n.focus(); n.setSelectionRange(pos, pos); }); };
}

function rowsEditor(id, rows, withPrice, withStock) {
  return `<div class="rows-edit" id="${id}">${rows.map(r => rowHtml(r, withPrice, withStock)).join('')}</div>
    <button class="btn sm" style="margin-top:8px" data-act="addRow" data-t="${id}" data-p="${withPrice ? 1 : 0}" data-s="${withStock ? 1 : 0}">+ Add</button>`;
}
function rowHtml(r, withPrice, withStock) {
  return `<div class="r ${withStock ? '' : 'two'}"><input type="text" class="rn" value="${esc(r.name || '')}" placeholder="Name">${withPrice ? `<input type="number" class="rp" value="${r.price ?? ''}" placeholder="₹ Price" min="0" step="0.01">` : ''}${withStock ? `<label class="row small" title="In stock"><span class="switch"><input type="checkbox" class="rs" ${r.inStock !== false ? 'checked' : ''}><i></i></span></label>` : ''}<button class="icon-btn" data-act="delRow" title="Remove">🗑️</button></div>`;
}
const readRows = id => $$(`#${id} .r`).map(r => ({ name: $('.rn', r).value.trim(), price: $('.rp', r) ? +$('.rp', r).value || 0 : undefined, inStock: $('.rs', r) ? $('.rs', r).checked : undefined })).filter(r => r.name);

function renderProductForm(pid) {
  const c = S.cfg;
  const isNew = pid === 'new';
  const p = isNew ? { name: '', category: c.categories[0] || '', price: '', mrp: '', unit: '', description: '', inStock: true, stock: null, featured: false, veg: c.features && c.features.veg ? true : null, variants: [], options2: [], addons: [], emoji: c.logoEmoji || '🛍️', image: '' } : S.products.find(x => x.id === pid);
  if (!p) return go('#/admin/products');
  S.editImage = p.image || '';
  app().innerHTML = adminShell('product', `<div class="narrow" style="max-width:760px;padding:0">
    <a class="back" href="#/admin/products">← All ${esc(L('product'))}s</a>
    <h2>${isNew ? 'Add ' + esc(L('product')) : 'Edit ' + esc(p.name)}</h2>
    <div class="card stack">
      <div class="row" style="align-items:flex-start;gap:16px">
        <div><div class="img-pick" id="img-pick" title="Upload photo">${S.editImage ? `<img src="${esc(S.editImage)}">` : esc(p.emoji || '📷')}</div>
          <input type="file" id="img-file" accept="image/*" class="hidden">
          <div class="row" style="justify-content:center;margin-top:6px">${S.editImage ? `<button class="btn sm ghost danger" data-act="rmImage">Remove photo</button>` : `<span class="small muted">Tap to add photo</span>`}</div></div>
        <div style="flex:1" class="stack">
          <label class="f"><span>Name *</span><input type="text" id="p-name" value="${esc(p.name)}"></label>
          <div class="grid2">
            <label class="f"><span>Category</span><select id="p-cat">${[...new Set([...c.categories, p.category].filter(Boolean))].map(cat => `<option ${cat === p.category ? 'selected' : ''}>${esc(cat)}</option>`).join('')}</select></label>
            <label class="f"><span>Emoji (if no photo)</span><input type="text" id="p-emoji" value="${esc(p.emoji || '')}" maxlength="4"></label>
          </div>
        </div>
      </div>
      <div class="grid3">
        <label class="f"><span>Selling price (₹) *</span><input type="number" id="p-price" value="${p.price}" min="0" step="0.01"></label>
        <label class="f"><span>MRP (₹) — shows discount</span><input type="number" id="p-mrp" value="${p.mrp || ''}" min="0" step="0.01"></label>
        <label class="f"><span>Unit / pack</span><input type="text" id="p-unit" value="${esc(p.unit || '')}" placeholder="e.g. 1 kg, 500 ml, 2 pcs"></label>
      </div>
      <label class="f"><span>Description</span><textarea id="p-desc">${esc(p.description || '')}</textarea></label>
      <div class="row wrap" style="gap:18px">
        <label class="row" style="cursor:pointer"><span class="switch"><input type="checkbox" id="p-instock" ${p.inStock ? 'checked' : ''}><i></i></span>In stock</label>
        <label class="row" style="cursor:pointer"><span class="switch"><input type="checkbox" id="p-feat" ${p.featured ? 'checked' : ''}><i></i></span>Bestseller ⭐</label>
        ${c.features && c.features.veg ? `<label class="row">Type <select id="p-veg" style="width:auto"><option value="veg" ${p.veg === true ? 'selected' : ''}>🟢 Veg</option><option value="nonveg" ${p.veg === false ? 'selected' : ''}>🔴 Non-veg</option><option value="" ${p.veg == null ? 'selected' : ''}>Not shown</option></select></label>` : ''}
        <label class="row">Stock qty <input type="number" id="p-stock" value="${p.stock ?? ''}" min="0" placeholder="Unlimited" style="width:110px"></label>
      </div>
      <label class="f"><span>Barcode (for scanning while packing)</span><input type="text" id="p-barcode" value="${esc(p.barcode || '')}" inputmode="numeric" placeholder="e.g. 8901234567890 — scan or type"></label>
    </div>
    <div class="card" style="margin-top:12px"><h3>🎁 Combo pack</h3><p class="small muted" style="margin-top:0">Make this item a combo of other items (e.g. Breakfast combo = 1 Milk + 1 Bread + 6 Eggs). Stock comes off each item inside. Leave empty for a normal item.</p>
      <div id="combo-rows" class="stack">${(p.combo || []).map(comboRow).join('')}</div>
      <button class="btn sm" style="margin-top:8px" data-act="comboAdd">+ Add item to combo</button></div>
    <div class="card hidden" id="dk-card" style="margin-top:12px"><h3>🔗 Dukaan item</h3>
      <p class="small muted" style="margin-top:0">Which Dukaan item this is. Its stock comes from Dukaan, and online sales come off it. “Counts as” is how many Dukaan units one of these is (e.g. a 2 kg pack of a per-kg item = 2).</p>
      <datalist id="dk-items"></datalist>
      ${(p.variants && p.variants.length > 1 ? p.variants : [null]).map(v => { const l = (v ? v.link : p.link) || {}; return `<div class="dk-row">${v ? `<b>${esc(v.name)}</b>` : ''}
        <input type="text" class="dk-item" data-v="${v ? esc(v.name) : ''}" list="dk-items" value="${esc(l.item || '')}" placeholder="Type to search Dukaan items — empty = not linked">
        <label class="small">Counts as <input type="number" class="dk-factor" value="${l.factor || 1}" min="0.001" step="0.001" style="width:80px"></label></div>`; }).join('')}
      <div class="small muted" id="dk-note"></div></div>
    <div class="card" style="margin-top:12px"><h3>🧾 GST</h3>
      ${c.tax && c.tax.enabled ? '' : `<p class="small" style="margin-top:0;color:var(--warn)">GST is switched off for the store (Settings → Payments & GST). These are saved and used once you switch it on.</p>`}
      <div class="grid3">
        <label class="f"><span>GST rate</span><select id="p-gst"><option value="" ${p.gstRate == null ? 'selected' : ''}>Store default (${c.tax ? c.tax.rate : 5}%)</option>${GST_RATES.map(r => `<option value="${r}" ${p.gstRate === r ? 'selected' : ''}>${r}%</option>`).join('')}</select></label>
        <label class="f"><span>HSN / SAC code</span><input type="text" id="p-hsn" value="${esc(p.hsn || '')}" inputmode="numeric" maxlength="8" placeholder="${c.businessType === 'food' ? 'e.g. 996331' : 'e.g. 1006'}"></label>
        <label class="f"><span>Price includes GST?</span><select id="p-incl"><option value="" ${p.taxInclusive == null ? 'selected' : ''}>Store default (${c.tax && c.tax.inclusive === false ? 'no' : 'yes'})</option><option value="yes" ${p.taxInclusive === true ? 'selected' : ''}>Yes — price includes GST</option><option value="no" ${p.taxInclusive === false ? 'selected' : ''}>No — add GST on bill</option></select></label>
      </div>
      <div class="small muted" id="p-gst-eg"></div></div>
    <div class="card" style="margin-top:12px"><h3>${esc(L('variant'))} options</h3><p class="small muted" style="margin-top:0">e.g. ${c.businessType === 'clothing' ? 'S, M, L, XL (same price)' : c.businessType === 'grocery' ? '500 g ₹40, 1 kg ₹75' : c.businessType === 'food' ? 'Regular ₹149, Large ₹299 / Half, Full' : 'different sizes or packs'}. Leave empty if there's just one. Each option's price replaces the selling price.</p>
      ${rowsEditor('v-rows', p.variants || [], true, true)}
      <button class="btn sm ghost" data-act="sameSizes">Quick add sizes…</button></div>
    <div class="card" style="margin-top:12px"><h3>${esc(L('option2') || 'Colour')} choices</h3><p class="small muted" style="margin-top:0">Comma separated — e.g. Black, White, Navy. Leave empty if none.</p>
      <input type="text" id="p-opt2" value="${esc((p.options2 || []).join(', '))}"></div>
    <div class="card" style="margin-top:12px"><h3>${esc(L('addons') || 'Add-ons')}</h3><p class="small muted" style="margin-top:0">Optional extras the customer can tick, e.g. Extra cheese +₹20.</p>
      ${rowsEditor('a-rows', p.addons || [], true, false)}</div>
    <div class="row" style="margin-top:16px">${isNew ? '' : `<button class="btn danger" data-act="delProduct" data-id="${p.id}">Delete</button>`}<span class="spacer"></span><a class="btn" href="#/admin/products">Cancel</a><button class="btn primary lg" data-act="saveProduct" data-id="${isNew ? '' : p.id}">Save</button></div>
  </div>`);
  // live example: what the customer pays for this price
  const gstEg = () => {
    const el = $('#p-gst-eg'); if (!el) return;
    const t = c.tax || {}, price = +$('#p-price').value || 0;
    const rate = $('#p-gst').value === '' ? +t.rate || 0 : +$('#p-gst').value;
    const incl = $('#p-incl').value === '' ? t.inclusive !== false : $('#p-incl').value === 'yes';
    if (!price || !t.enabled) { el.textContent = ''; return; }
    const g = Core.gstParts(price, rate, incl);
    el.innerHTML = incl ? `Customer pays <b>${rupee(price)}</b> — taxable ${rupee(g.taxable)} + CGST ${rupee(g.cgst)} + SGST ${rupee(g.sgst)}`
      : `Customer pays <b>${rupee(price + g.gst)}</b> — ${rupee(price)} + CGST ${rupee(g.cgst)} + SGST ${rupee(g.sgst)}`;
  };
  ['#p-price', '#p-gst', '#p-incl'].forEach(id => $(id).addEventListener('input', gstEg)); gstEg();
  // Dukaan link (only shown when the apps are linked)
  if (!Api.demo) Api.get('/api/link/items').then(r => {
    if (!r.on || !$('#dk-card')) return;
    $('#dk-card').classList.remove('hidden');
    S.dkItems = r.items;
    $('#dk-items').innerHTML = r.items.map(i => `<option value="${esc(i.name)}">${esc(i.group || '')} · stock ${i.stock} ${esc(i.unit || '')} · ₹${(i.price / 100).toFixed(2)}</option>`).join('');
    const note = () => { const bad = $$('.dk-item').filter(x => x.value && !r.items.some(i => i.name === x.value)); $('#dk-note').innerHTML = bad.length ? `<span style="color:var(--bad)">“${esc(bad[0].value)}” isn't a Dukaan item — pick one from the list.</span>` : ''; };
    $$('.dk-item').forEach(x => x.addEventListener('input', note)); note();
  }).catch(() => {});
  $('#img-pick').onclick = () => $('#img-file').click();
  $('#img-file').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const dataUrl = await resizeImage(f, 900);
      toast('Uploading photo…');
      const r = await Api.post('/api/upload', { dataUrl });
      S.editImage = r.url; $('#img-pick').innerHTML = `<img src="${esc(r.url)}">`;
    } catch (err) { toast(err.message || 'Could not upload photo', 'bad'); }
  };
}
const comboRow = (c = {}) => `<div class="row combo-r"><select class="cb-p" style="flex:1"><option value="">— choose item —</option>${S.products.filter(x => !(x.combo && x.combo.length)).map(x => `<option value="${x.id}" ${c.productId === x.id ? 'selected' : ''}>${esc(x.name)}${x.unit ? ' · ' + esc(x.unit) : ''}</option>`).join('')}</select><input type="number" class="cb-q" value="${c.qty || 1}" min="1" style="width:80px"><button class="icon-btn" data-act="delRowQ" title="Remove">🗑️</button></div>`;
function resizeImage(file, max) {
  return new Promise((res, rej) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const s = Math.min(1, max / Math.max(img.width, img.height));
      const cv = document.createElement('canvas'); cv.width = Math.round(img.width * s); cv.height = Math.round(img.height * s);
      cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
      URL.revokeObjectURL(url); res(cv.toDataURL('image/jpeg', .82));
    };
    img.onerror = () => rej(new Error('That file is not an image'));
    img.src = url;
  });
}
// read the Dukaan item boxes: { link } for a plain product, or links on each pack size
function dkLinks() {
  const card = $('#dk-card'); if (!card || card.classList.contains('hidden')) return {};
  const rows = $$('.dk-row', card).map(r => ({ v: $('.dk-item', r).dataset.v, item: $('.dk-item', r).value.trim(), factor: +$('.dk-factor', r).value || 1 }));
  const bad = rows.find(x => x.item && S.dkItems && !S.dkItems.some(i => i.name === x.item));
  if (bad) throw new Error(`“${bad.item}” isn't a Dukaan item`);
  if (rows.length === 1 && !rows[0].v) return { link: rows[0].item ? { item: rows[0].item, factor: rows[0].factor } : null };
  return { variantLinks: Object.fromEntries(rows.map(x => [x.v, x.item ? { item: x.item, factor: x.factor } : null])) };
}
async function saveProduct(btn) {
  const name = $('#p-name').value.trim();
  if (!name) return toast('Please enter a name', 'bad');
  const variants = readRows('v-rows');
  const price = +$('#p-price').value || (variants[0] && variants[0].price) || 0;
  if (!price && !variants.length) return toast('Please enter a price', 'bad');
  const vegSel = $('#p-veg') ? $('#p-veg').value : '';
  const stockV = $('#p-stock').value;
  let links;
  try { links = dkLinks(); } catch (e) { return toast(e.message, 'bad'); }
  const old = btn.dataset.id ? S.products.find(p => p.id === btn.dataset.id) : null;
  if (!links.link && !links.variantLinks && old) { // link box not shown (link off): keep what was saved
    links = { link: old.link || null, variantLinks: Object.fromEntries((old.variants || []).map(v => [v.name, v.link || null])) };
  }
  if (links.variantLinks) for (const v of variants) v.link = links.variantLinks[v.name] || null;
  const body = {
    name, category: $('#p-cat').value, price, mrp: +$('#p-mrp').value || null, unit: $('#p-unit').value.trim(), description: $('#p-desc').value.trim(),
    emoji: $('#p-emoji').value.trim(), image: S.editImage, inStock: $('#p-instock').checked, featured: $('#p-feat').checked,
    veg: vegSel === 'veg' ? true : vegSel === 'nonveg' ? false : null, stock: stockV === '' ? null : +stockV,
    variants, options2: $('#p-opt2').value.split(',').map(s => s.trim()).filter(Boolean),
    link: links.link || null, barcode: $('#p-barcode').value.trim(),
    combo: $$('#combo-rows .combo-r').map(r => ({ productId: $('.cb-p', r).value, qty: +$('.cb-q', r).value || 1 })).filter(c => c.productId && c.productId !== btn.dataset.id),
    gstRate: $('#p-gst').value === '' ? null : +$('#p-gst').value, hsn: $('#p-hsn').value.trim(), taxInclusive: $('#p-incl').value === 'yes' ? true : $('#p-incl').value === 'no' ? false : null, addons: readRows('a-rows').map(({ name, price }) => ({ name, price })),
  };
  btn.disabled = true;
  try {
    const id = btn.dataset.id;
    if (id) { const old = S.products.find(p => p.id === id); body.sort = old.sort; body.createdAt = old.createdAt; await Api.put('/api/products/' + id, body); }
    else { body.sort = S.products.length; await Api.post('/api/products', body); }
    toast('Saved', 'ok'); go('#/admin/products');
  } catch (e) { toast(e.message, 'bad'); btn.disabled = false; }
}

// ---- settings ----
function renderSettings() {
  const c = S.cfg, d = c.delivery || {}, t = c.tax || {}, h = c.hours || {}, lb = c.labels || {}, k = c.kiosk || {};
  const sw = (id, on, text) => `<label class="row" style="cursor:pointer"><span class="switch"><input type="checkbox" id="${id}" ${on ? 'checked' : ''}><i></i></span>${text}</label>`;
  app().innerHTML = adminShell('settings', `<div class="narrow" style="max-width:820px;padding:16px 0">
    <h2>Settings</h2>
    <div class="card set-section stack"><h3>🏪 Store</h3>
      <div class="grid2"><label class="f"><span>Store name</span><input type="text" id="s-name" value="${esc(c.name)}"></label>
      <label class="f"><span>Tagline</span><input type="text" id="s-tag" value="${esc(c.tagline || '')}"></label></div>
      <div class="grid2"><label class="f"><span>WhatsApp / phone</span><input type="tel" id="s-phone" value="${esc(c.phone || '')}"></label>
      <label class="f"><span>Logo emoji</span><input type="text" id="s-emoji" value="${esc(c.logoEmoji || '')}" maxlength="4"></label></div>
      <div class="row"><div class="logo" style="width:56px;height:56px;font-size:28px" id="logo-prev">${c.logoImage ? `<img src="${esc(c.logoImage)}">` : esc(c.logoEmoji || '🛍️')}</div>
        <button class="btn sm" data-act="pickLogo">Upload logo image</button>${c.logoImage ? `<button class="btn sm ghost danger" data-act="rmLogo">Remove</button>` : ''}<input type="file" id="logo-file" accept="image/*" class="hidden"></div>
      <label class="f"><span>Address</span><textarea id="s-addr">${esc(c.address || '')}</textarea></label>
      <label class="f"><span>FSSAI licence number (printed on bills)</span><input type="text" id="s-fssai" value="${esc(c.fssai || '')}" inputmode="numeric" maxlength="14" placeholder="14 digits — leave empty if not needed"></label>
      <label class="f"><span>Policy / note in footer (returns, warranty…)</span><input type="text" id="s-policy" value="${esc(c.policy || '')}"></label>
      <div><span class="small" style="font-weight:600">Brand colour</span><div class="swatches" style="margin-top:8px">${COLORS.map(col => `<button class="swatch ${c.color === col ? 'on' : ''}" style="background:${col}" data-act="setColor" data-c="${col}"></button>`).join('')}<input type="color" id="s-color" value="${esc(c.color)}" style="width:40px;height:34px;border:0;background:none;padding:0"></div></div>
    </div>
    <div class="card set-section stack"><h3>🕘 Ordering</h3>
      ${sw('s-accept', c.acceptingOrders, 'Taking orders now')}
      <div class="row wrap">${sw('s-hours', h.enabled, 'Only take orders between')}<input type="time" id="s-open" value="${esc(h.open || '09:00')}" style="width:auto"> and <input type="time" id="s-close" value="${esc(h.close || '22:00')}" style="width:auto"></div>
      <div><b>Order types</b><div class="row wrap" style="margin-top:8px">${['delivery', 'pickup', 'dinein'].map(m => `<label class="check ${c.modes.includes(m) ? 'on' : ''}"><input type="checkbox" class="s-mode" value="${m}" ${c.modes.includes(m) ? 'checked' : ''}><span>${MODE_NAMES()[m]}</span></label>`).join('')}</div></div>
      <div class="grid3"><label class="f"><span>Delivery charge (₹)</span><input type="number" id="s-fee" value="${d.fee || 0}" min="0"></label>
        <label class="f"><span>Free delivery above (₹, 0 = never)</span><input type="number" id="s-free" value="${d.freeAbove || 0}" min="0"></label>
        <label class="f"><span>Minimum delivery order (₹)</span><input type="number" id="s-min" value="${d.minOrder || 0}" min="0"></label></div>
      <label class="f"><span>Delivery time shown</span><input type="text" id="s-eta" value="${esc(d.eta || '')}"></label>
      <div class="row wrap">${sw('s-pack-on', c.packingEnabled, 'Add a packing charge of ₹')}<input type="number" id="s-pack" value="${c.packingCharge || 0}" min="0" style="width:100px"> per order</div>
      <div class="small muted" style="margin-top:-6px">Off by default. When on, it's added to takeaway and delivery orders only — never to dine-in.</div>
      ${sw('s-slots-on', c.features && c.features.slots, 'Let customers choose a time slot')}
      <label class="f"><span>Time slots (one per line)</span><textarea id="s-slots">${esc((c.slots || []).join('\n'))}</textarea></label>
      <label class="f"><span>Google Maps API key (optional)</span><input type="text" id="s-maps" value="${esc(c.mapsKey || '')}" placeholder="Leave empty — maps work without it"></label>
      <div class="small muted">Live delivery maps work without a key. Add a free “Maps Embed API” key from Google Cloud only if the map ever stops loading.</div>
    </div>
    ${quickSettingsCard()}
    <div class="card set-section stack" id="dk-settings"><h3>🔗 Connect Dukaan (counter billing & Tally)</h3><div class="small muted">Loading…</div></div>
    <div class="card set-section stack"><h3>🖥️ In-store screens</h3>
      ${sw('s-kiosk', k.enabled, 'Self-order screen for customers (tablet / TV at the shop)')}
      ${sw('s-kiosk-auto', k.autoAccept !== false, 'Send self-order screen orders straight to packing (skip manager accept)')}
      <label class="f"><span>Welcome message on the self-order screen</span><input type="text" id="s-kiosk-msg" value="${esc(k.welcome || 'Order here')}"></label>
      <div class="row wrap">${sw('s-kiosk-counter', k.payAtCounter !== false, 'Allow “Pay at counter”')}${sw('s-kiosk-upi', k.upi !== false, 'Allow “Pay now by UPI QR”')}</div>
      <div class="kiosk-links"><div><b>Self-order screen</b><div class="small muted">Open this on the shop tablet:</div><code>${esc(location.href.split('#')[0])}#/kiosk</code>
        <a class="btn sm" href="#/kiosk" target="_blank">Open ↗</a></div>
        <div><b>Sales counter</b><div class="small muted">Cashier logs in and taps the <b>Counter</b> tab:</div><code>${esc(location.href.split('#')[0])}#/admin/counter</code></div></div>
    </div>
    <div class="card set-section stack"><h3>💳 Payments & GST</h3>
      <div class="row wrap">${['cod', 'upi'].map(p => `<label class="check ${(c.payments || []).includes(p) ? 'on' : ''}"><input type="checkbox" class="s-pay" value="${p}" ${(c.payments || []).includes(p) ? 'checked' : ''}><span>${p === 'cod' ? 'Cash / pay on delivery' : 'UPI'}</span></label>`).join('')}</div>
      <label class="f"><span>UPI ID</span><input type="text" id="s-upi" value="${esc(c.upiId || '')}" placeholder="yourname@okaxis"></label>
      ${sw('s-tax', t.enabled, 'GST applicable — charge GST and print tax invoices')}
      <div class="grid3"><label class="f"><span>Default GST rate</span><select id="s-rate">${GST_RATES.concat(GST_RATES.includes(+t.rate) ? [] : [+t.rate || 0]).map(r => `<option value="${r}" ${+(t.rate ?? 5) === r ? 'selected' : ''}>${r}%</option>`).join('')}</select></label>
        <label class="f"><span>Item prices…</span><select id="s-incl"><option value="1" ${t.inclusive !== false ? 'selected' : ''}>Already include GST</option><option value="0" ${t.inclusive === false ? 'selected' : ''}>Don't include — add GST on bill</option></select></label>
        <label class="f"><span>GSTIN</span><input type="text" id="s-gstin" value="${esc(t.gstin || '')}" maxlength="15" style="text-transform:uppercase"></label></div>
      <div class="grid2"><label class="f"><span>GST included in delivery charge</span><select id="s-dgst">${GST_RATES.map(r => `<option value="${r}" ${+(t.deliveryRate ?? 18) === r ? 'selected' : ''}>${r}%</option>`).join('')}</select></label>
        <label class="f"><span>GST included in packing charge</span><select id="s-pgst"><option value="" ${t.packingRate == null || t.packingRate === '' ? 'selected' : ''}>Same as default rate</option>${GST_RATES.map(r => `<option value="${r}" ${t.packingRate !== '' && t.packingRate != null && +t.packingRate === r ? 'selected' : ''}>${r}%</option>`).join('')}</select></label></div>
      <div class="grid2"><label class="f"><span>SAC code for delivery (optional)</span><input type="text" id="s-dsac" value="${esc(t.deliverySac || '')}" inputmode="numeric" maxlength="8"></label>
        <label class="f"><span>SAC/HSN code for packing (optional)</span><input type="text" id="s-psac" value="${esc(t.packingSac || '')}" inputmode="numeric" maxlength="8"></label></div>
      <div class="small muted">Delivery and packing charges already include GST — the customer pays the amount you set, and the bill shows the GST inside it.</div>
      <div class="small muted">Bills show CGST and SGST (half each). Any item can have its own GST rate, HSN code and “price includes GST” choice — edit the item in ${esc(L('products') === 'Menu' ? 'Menu' : 'Products')}.</div>
    </div>
    <div class="card set-section stack"><h3>🏷️ Categories</h3>
      <div id="cats">${c.categories.map((cat, i) => `<div class="cat-row"><input type="text" class="cat-ic" value="${esc(QC().catIcons[cat] || '')}" placeholder="${esc(typeof CAT_ICONS[cat] === 'string' ? CAT_ICONS[cat] : '🛍️')}" title="Icon on the category tile (emoji or image link)" style="width:64px;flex:none"><input type="text" class="cat-in" value="${esc(cat)}"><button class="icon-btn" data-act="catUp" data-i="${i}" title="Move up">↑</button><button class="icon-btn" data-act="catDel" data-i="${i}" title="Remove">🗑️</button></div>`).join('')}</div>
      <button class="btn sm" data-act="catAdd">+ Add category</button>
    </div>
    <div class="card set-section stack"><h3>🔤 Wording & features</h3>
      <div class="grid3"><label class="f"><span>Name for options</span><input type="text" id="s-l-var" value="${esc(lb.variant || '')}" placeholder="Size / Weight / Portion"></label>
        <label class="f"><span>Name for 2nd choice</span><input type="text" id="s-l-o2" value="${esc(lb.option2 || '')}" placeholder="Colour / Flavour"></label>
        <label class="f"><span>Name for extras</span><input type="text" id="s-l-add" value="${esc(lb.addons || '')}" placeholder="Add-ons / Toppings"></label></div>
      <div class="grid3"><label class="f"><span>Pickup is called</span><input type="text" id="s-l-pick" value="${esc(lb.pickup || '')}" placeholder="Takeaway / Store pickup"></label>
        <label class="f"><span>Add button text</span><input type="text" id="s-l-cta" value="${esc(lb.cta || '')}" placeholder="Add / Add to bag"></label>
        <label class="f"><span>Catalogue is called</span><select id="s-l-prods"><option ${lb.products !== 'Menu' ? 'selected' : ''}>Shop</option><option ${lb.products === 'Menu' ? 'selected' : ''}>Menu</option></select></label></div>
      ${sw('s-veg', c.features && c.features.veg, 'Show veg / non-veg marks and “Veg only” filter')}
      ${sw('s-mrp', !c.features || c.features.mrp !== false, 'Show MRP discount badges')}
    </div>
    <div class="row" style="position:sticky;bottom:0;background:var(--bg);padding:12px 0"><span class="spacer"></span><button class="btn primary lg" data-act="saveSettings">Save settings</button></div>
    <div class="card set-section stack"><h3>💾 Data</h3>
      <div class="row wrap"><button class="btn" data-act="exportData">Download backup</button>
      ${can('reset') ? `<span class="spacer"></span><button class="btn danger" data-act="resetStore">Start over / change business type…</button></div>
      <div class="small muted">Starting over deletes all products, orders, staff and settings and opens the setup wizard again.</div>` : '</div>'}
    </div>
  </div>`);
  $$('.s-mode, .s-pay').forEach(i => i.addEventListener('change', () => i.closest('.check').classList.toggle('on', i.checked)));
  $('#s-color').oninput = e => { applyTheme(e.target.value); S.pendingColor = e.target.value; };
  $('#logo-file').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    try { const r = await Api.post('/api/upload', { dataUrl: await resizeImage(f, 400) }); await Api.put('/api/config', { logoImage: r.url }); S.cfg = await Api.get('/api/config'); renderSettings(); toast('Logo updated', 'ok'); } catch (err) { toast(err.message, 'bad'); }
  };
  S.pendingColor = c.color;
  dukaanCard();
}

// ---- Connect Dukaan (owner / admin) ----
async function dukaanCard() {
  const box = $('#dk-settings'); if (!box) return;
  if (Api.demo) { box.innerHTML = `<h3>🔗 Connect Dukaan (counter billing & Tally)</h3><div class="small muted">Linking with Dukaan works on your own StoreKart server — not in this preview.</div>`; return; }
  let st; try { st = await Api.get('/api/link/settings'); } catch (e) { box.innerHTML = `<h3>🔗 Connect Dukaan</h3><div class="small" style="color:var(--bad)">${esc(e.message)}</div>`; return; }
  const ago = t => t ? timeAgo(new Date(t).toISOString()) : 'never';
  box.innerHTML = `<h3>🔗 Connect Dukaan (counter billing & Tally)</h3>
    <div class="small muted">When linked: products show Dukaan's live stock, online orders put their items aside in Dukaan as soon as they're placed, and become Dukaan bills (then go to Tally) once completed and paid. Staff can sign in to either app with either login. Switched off, StoreKart works on its own.</div>
    <label class="row" style="cursor:pointer"><span class="switch"><input type="checkbox" id="dk-on" ${st.enabled ? 'checked' : ''}><i></i></span>Link with Dukaan</label>
    <div class="grid2"><label class="f"><span>Dukaan address</span><input type="text" id="dk-url" value="${esc(st.url)}" placeholder="http://192.168.1.10:2510 or https://dukaan.yourdomain.com"></label>
      <label class="f"><span>Link key (from Dukaan → Settings → Online store link)</span><input type="password" id="dk-key" placeholder="${st.hasKey ? '•••• saved (ends ' + esc(st.keyEnd) + ') — paste to change' : 'dk_…'}" autocomplete="off"></label></div>
    <label class="row" style="cursor:pointer"><span class="switch"><input type="checkbox" id="dk-staff" ${st.staffLogin ? 'checked' : ''}><i></i></span>Staff can sign in with Dukaan's name + PIN (and Dukaan accepts StoreKart logins)</label>
    <div class="row wrap"><button class="btn primary" data-act="dkSave">Save & connect</button>${st.enabled ? `<button class="btn" data-act="dkMatch">Match items by name</button><button class="btn" data-act="dkImport">Import Dukaan items…</button><button class="btn" data-act="dkSync">Update stock now</button>` : ''}</div>
    ${st.enabled ? `<div class="dk-status">
      <div>${st.lastOkAt && Date.now() - st.lastOkAt < 180000 ? '🟢 Connected' : '🟠 Not heard from Dukaan recently'}${st.shop ? ' to <b>' + esc(st.shop) + '</b>' : ''} · stock updated ${ago(st.lastStockAt)} · ${st.linked} product${st.linked === 1 ? '' : 's'}/sizes linked</div>
      ${st.queue.length ? `<div style="margin-top:6px"><b>${st.queue.length} waiting to send to Dukaan</b> <button class="btn sm" data-act="dkRetry">Retry now</button>
        ${st.queue.slice(0, 8).map(t => `<div class="small muted">#${t.number} · ${({ reserve: 'put stock aside', release: 'give stock back', sale: 'make the bill', cancel: 'cancel the bill' })[t.kind]}${t.error ? ' — ' + esc(t.error) : ''}</div>`).join('')}</div>` : '<div class="small muted">Nothing waiting to send.</div>'}
      ${st.lastError && st.queue.length ? `<div class="small" style="color:var(--warn)">Last problem: ${esc(st.lastError)}</div>` : ''}</div>` : ''}`;
}
async function saveSettings(btn) {
  const v = id => $(id).value.trim(), ch = id => $(id).checked;
  const modes = $$('.s-mode:checked').map(i => i.value), payments = $$('.s-pay:checked').map(i => i.value);
  if (!v('#s-name')) return toast('Store name can’t be empty', 'bad');
  if (!modes.length) return toast('Keep at least one order type', 'bad');
  if (!payments.length) return toast('Keep at least one payment method', 'bad');
  if (payments.includes('upi') && !/^[\w.\-]+@[\w]+$/.test(v('#s-upi'))) return toast('Enter a valid UPI ID', 'bad');
  if (ch('#s-tax') && !GSTIN_RE.test(v('#s-gstin').toUpperCase())) return toast('Enter your 15-character GSTIN to charge GST', 'bad');
  if (v('#s-fssai') && !/^\d{14}$/.test(v('#s-fssai').replace(/\s/g, ''))) return toast('FSSAI licence number has 14 digits', 'bad');
  const cats = $$('.cat-in').map(i => i.value.trim()).filter(Boolean);
  const old = S.cfg.categories;
  const body = {
    name: v('#s-name'), tagline: v('#s-tag'), phone: v('#s-phone'), logoEmoji: v('#s-emoji'), address: v('#s-addr'), policy: v('#s-policy'), color: S.pendingColor,
    acceptingOrders: ch('#s-accept'), hours: { enabled: ch('#s-hours'), open: v('#s-open'), close: v('#s-close') },
    modes, payments, upiId: v('#s-upi'),
    delivery: { fee: +v('#s-fee') || 0, freeAbove: +v('#s-free') || 0, minOrder: +v('#s-min') || 0, eta: v('#s-eta') },
    packingCharge: +v('#s-pack') || 0, packingEnabled: ch('#s-pack-on'), mapsKey: v('#s-maps'),
    kiosk: { enabled: ch('#s-kiosk'), autoAccept: ch('#s-kiosk-auto'), welcome: v('#s-kiosk-msg'), payAtCounter: ch('#s-kiosk-counter'), upi: ch('#s-kiosk-upi') }, slots: v('#s-slots').split('\n').map(s => s.trim()).filter(Boolean),
    tax: { enabled: ch('#s-tax'), rate: +v('#s-rate') || 0, inclusive: v('#s-incl') === '1', gstin: v('#s-gstin').toUpperCase(), deliveryRate: +v('#s-dgst'), packingRate: v('#s-pgst') === '' ? null : +v('#s-pgst'), deliverySac: v('#s-dsac').replace(/\D/g, ''), packingSac: v('#s-psac').replace(/\D/g, '') }, fssai: v('#s-fssai').replace(/\s/g, ''),
    categories: cats,
    labels: Object.assign({}, S.cfg.labels, { variant: v('#s-l-var') || 'Option', option2: v('#s-l-o2'), addons: v('#s-l-add') || 'Extras', pickup: v('#s-l-pick') || 'Pickup', cta: v('#s-l-cta') || 'Add', products: v('#s-l-prods') }),
    features: Object.assign({}, S.cfg.features, { veg: ch('#s-veg'), mrp: ch('#s-mrp'), slots: ch('#s-slots-on') }),
  };
  const qk = readQuickSettings();
  if (qk) {
    if (qk.enabled && qk.scheduled && !qk.express && !body.slots.length) return toast('Add time slots in Ordering, or switch on express delivery', 'bad');
    if (qk.enabled && !qk.express && !qk.scheduled) return toast('Keep express or scheduled delivery on', 'bad');
    body.quick = qk;
  }
  btn.disabled = true;
  try {
    // keep products in step when a category is renamed in place
    const renames = old.map((o, i) => [o, $$('.cat-in')[i] && $$('.cat-in')[i].value.trim()]).filter(([o, n]) => n && o !== n && !old.includes(n));
    await Api.put('/api/config', body);
    for (const [o, n] of renames) for (const p of S.products.filter(p => p.category === o)) await Api.put('/api/products/' + p.id, Object.assign({}, p, { category: n }));
    await loadStore(); applyTheme(S.cfg.color);
    toast('Settings saved', 'ok'); renderSettings();
  } catch (e) { toast(e.message, 'bad'); }
  btn.disabled = false;
}

// ================= quick commerce: staff screens =================
// ---- picking: checklist + barcode scan (cashier / packer) ----
const productBarcodes = (p, variant) => [p.barcode, ...(p.variants || []).filter(v => !variant || v.name === variant).map(v => v.barcode)].filter(Boolean);
async function renderPick(id) {
  let o; try { o = await Api.get('/api/orders/' + id); } catch (e) { toast(e.message, 'bad'); return go('#/admin/orders'); }
  S.pickOrder = o;
  drawPick();
}
function drawPick() {
  const o = S.pickOrder; if (!o) return;
  const picked = o.lines.map((l, i) => Math.min(l.qty, (o.picked || [])[i] || 0));
  const need = o.lines.reduce((s, l) => s + l.qty, 0), got = picked.reduce((s, n) => s + n, 0);
  const all = got >= need, open = ['accepted', 'preparing'].includes(o.status);
  app().innerHTML = adminShell('orders', `<div class="narrow" style="max-width:760px;padding:0">
    <div class="pick-head"><div class="row"><a class="back" href="#/admin/orders" style="margin:0">← Orders</a><span class="spacer"></span>${o.speed === 'express' && o.promiseAt ? dueBadge(o) : ''}</div>
      <div class="row" style="margin-top:6px"><h2 style="margin:0">Pack #${o.number}</h2><span class="spacer"></span><b>${got} / ${need} items</b></div>
      <div class="pick-prog"><i style="width:${need ? Math.round(got / need * 100) : 0}%"></i></div>
      ${open ? `<div class="row" style="margin-top:10px"><input type="text" id="scan-in" placeholder="Scan or type barcode, then Enter" autocomplete="off" inputmode="numeric" style="flex:1"><button class="btn" data-act="camScan">📷 Scan</button></div>` : `<div class="pill" style="margin-top:10px">${esc(statusName(o.status, o.mode))}</div>`}
    </div>
    <div class="small muted" style="margin:4px 0 10px">${esc(o.customer.name)}${o.mode === 'delivery' ? ' · ' + esc(o.customer.address) : ' · ' + esc(MODE_NAMES()[o.mode])}${o.note ? ` · <b style="color:var(--warn)">Note: ${esc(o.note)}</b>` : ''}</div>
    <div class="stack">${o.lines.map((l, i) => {
      const p = S.products.find(x => x.id === l.productId) || {}, done = picked[i] >= l.qty;
      const parts = Core.comboParts(p, S.products);
      return `<div class="pick-row ${done ? 'done' : ''}">
        <div class="thumb">${imgOrEmoji(l)}</div>
        <div style="flex:1;min-width:0"><b>${esc(l.name)}</b>${l.variant ? ` <span class="pill">${esc(l.variant)}</span>` : ''}${l.option2 ? ` <span class="pill">${esc(l.option2)}</span>` : ''}
          <div class="small muted">${l.addons && l.addons.length ? '+ ' + esc(l.addons.map(a => a.name).join(', ')) + ' · ' : ''}${esc(p.unit || '')}${productBarcodes(p, l.variant).length ? ' · ▮▮ ' + esc(productBarcodes(p, l.variant)[0]) : ''}</div>
          ${parts.length ? `<div class="small">Combo: ${esc(parts.map(c => c.qty * l.qty + ' × ' + c.p.name).join(', '))}</div>` : ''}
          ${l.note ? `<div class="small" style="color:var(--warn)">“${esc(l.note)}”</div>` : ''}
          ${open && o.lines.length > 1 ? `<button class="btn sm ghost danger" style="padding-left:0" data-act="pickMissing" data-i="${i}">Not available — remove</button>` : ''}</div>
        <div class="pick-qty">${picked[i]}<small>of ${l.qty}</small></div>
        ${open ? `<div class="stack" style="min-width:52px"><button class="btn sm ${done ? '' : 'primary'}" data-act="pickSet" data-i="${i}" data-q="${done ? 0 : l.qty}">${done ? '↺' : '✓ All'}</button>${l.qty > 1 && !done ? `<button class="btn sm" data-act="pickSet" data-i="${i}" data-q="${picked[i] + 1}">+1</button>` : ''}</div>` : ''}
      </div>`;
    }).join('')}</div>
    ${open ? `<button class="btn primary lg block" style="margin-top:16px" data-act="pickDone" ${all ? '' : 'disabled'}>${all ? (o.mode === 'delivery' ? '✅ Packed — ready for delivery' : '✅ Packed — ready') : `Pack all items first (${need - got} left)`}</button>` : ''}
    <p class="small muted">Tip: a USB or Bluetooth barcode scanner works in the box above. Add barcodes to products in ${esc(L('products') === 'Menu' ? 'Menu' : 'Products')} → Edit.</p>
  </div>`);
  const si = $('#scan-in');
  if (si) { si.focus(); si.onkeydown = e => { if (e.key === 'Enter') { const v = si.value.trim(); si.value = ''; if (v) onScanned(v); } }; }
}
async function pickSet(i, qty) {
  const o = S.pickOrder;
  try { S.pickOrder = await Api.patch('/api/orders/' + o.id, { pick: { i, qty } }); drawPick(); }
  catch (e) { toast(e.message, 'bad'); }
}
function onScanned(code) {
  const o = S.pickOrder; if (!o) return;
  const picked = o.lines.map((l, i) => (o.picked || [])[i] || 0);
  const hits = o.lines.map((l, i) => i).filter(i => { const p = S.products.find(x => x.id === o.lines[i].productId); return p && productBarcodes(p, o.lines[i].variant).includes(code); });
  if (!hits.length) {
    const p = S.products.find(x => productBarcodes(x).includes(code));
    beep(1); return toast(p ? `${p.name} is not in this order` : `No product has barcode ${code}`, 'bad');
  }
  const i = hits.find(k => picked[k] < o.lines[k].qty);
  if (i == null) { beep(1); return toast(`All ${o.lines[hits[0]].name} already packed`, 'bad'); }
  try { navigator.vibrate && navigator.vibrate(60); } catch {}
  toast(`✓ ${o.lines[i].name} (${picked[i] + 1}/${o.lines[i].qty})`, 'ok');
  pickSet(i, picked[i] + 1);
}
// camera scanning (Chrome on Android and the StoreKart staff app)
const Cam = { stream: null, timer: null };
async function startCamScan(onCode) {
  if (!('BarcodeDetector' in window)) return toast('This phone/browser can’t scan with the camera — type the barcode or use a USB/Bluetooth scanner', 'bad');
  let formats = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'qr_code'];
  try { const ok = await BarcodeDetector.getSupportedFormats(); formats = formats.filter(f => ok.includes(f)); } catch {}
  const det = new BarcodeDetector({ formats });
  try { Cam.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false }); }
  catch (e) { return toast('Camera permission is needed to scan', 'bad'); }
  document.body.insertAdjacentHTML('beforeend', `<div class="scan-box" id="scan-box"><video id="scan-video" playsinline muted></video><div class="scan-frame"></div><div class="scan-bar"><button class="btn lg" data-act="camStop">✕ Close</button></div></div>`);
  const v = $('#scan-video'); v.srcObject = Cam.stream; await v.play().catch(() => {});
  let last = '', lastAt = 0;
  Cam.timer = setInterval(async () => {
    try {
      const codes = await det.detect(v);
      if (codes.length) {
        const c = codes[0].rawValue;
        if (c === last && Date.now() - lastAt < 2000) return; // same pack held in front of the camera
        last = c; lastAt = Date.now(); onCode(c);
      }
    } catch {}
  }, 350);
}
function stopCamScan() { clearInterval(Cam.timer); if (Cam.stream) Cam.stream.getTracks().forEach(t => t.stop()); Cam.stream = null; const b = $('#scan-box'); if (b) b.remove(); }

// "due in 6 min" / "late 3 min" on order cards
function dueBadge(o) {
  if (!o.promiseAt || ['delivered', 'cancelled'].includes(o.status)) return '';
  const left = Math.round((Date.parse(o.promiseAt) - Date.now()) / 60000);
  return left >= 0 ? `<span class="pill express">⚡ due in ${left} min</span>` : `<span class="pill late">⚡ late ${-left} min</span>`;
}

// ---- offers & customers (owner / manager) ----
async function renderOffers() {
  const [coupons, customers] = await Promise.all([Api.get('/api/coupons'), can('reports') ? Api.get('/api/customers') : Promise.resolve(null)]);
  S.coupons = coupons; S.customers = customers;
  const Q = QC();
  const kind = c => c.kind === 'pct' ? `${c.value}% off${c.maxOff ? ` (max ₹${c.maxOff})` : ''}` : c.kind === 'flat' ? `₹${c.value} off` : 'Free delivery';
  const cq = (S.custQ || '').toLowerCase();
  app().innerHTML = adminShell('offers', `
    <div class="row wrap" style="margin:16px 0"><h2 style="margin:0">Offers & coupons</h2><span class="spacer"></span><button class="btn primary" data-act="editCoupon" data-id="">+ New coupon</button></div>
    ${!quick() ? `<div class="pill warn" style="margin-bottom:12px">Coupons work at checkout once Quick commerce is switched on in Settings.</div>` : ''}
    ${coupons.length ? `<div style="overflow-x:auto"><table class="ptable"><thead><tr><th>Code</th><th>Offer</th><th>Rules</th><th>Used</th><th>On</th><th></th></tr></thead><tbody>
      ${coupons.map(c => `<tr><td><b>${esc(c.code)}</b>${c.auto ? ' <span class="pill brand">auto</span>' : ''}${c.visible ? '' : ' <span class="pill">hidden</span>'}</td><td>${esc(kind(c))}${c.title ? `<div class="small muted">${esc(c.title)}</div>` : ''}</td>
        <td class="small">${[c.minOrder ? `min ₹${c.minOrder}` : '', c.firstOrder ? 'first order' : '', c.perUser ? `${c.perUser}× per customer` : '', c.maxUses ? `${c.maxUses} uses total` : '', c.expires ? `till ${c.expires}` : ''].filter(Boolean).join(' · ') || '—'}</td>
        <td>${c.uses || 0}</td><td><label class="switch"><input type="checkbox" data-act="couponActive" data-id="${c.id}" ${c.active !== false ? 'checked' : ''}><i></i></label></td>
        <td><button class="btn sm" data-act="editCoupon" data-id="${c.id}">Edit</button></td></tr>`).join('')}</tbody></table></div>`
      : `<div class="empty"><div class="big">🎟️</div>No coupons yet. Try <b>WELCOME50</b> — ₹50 off the first order above ₹299.</div>`}
    <p class="small muted">“Auto” offers apply by themselves when the cart qualifies (the best one is picked). Others need the code. Hidden coupons don't show in the shop — share the code yourself.</p>
    <div class="card stack" style="margin-top:12px"><h3 style="margin:0">👛 Wallet & referrals</h3>
      <div class="small">Wallet: ${Q.wallet.enabled ? `on · ${Q.wallet.cashbackPct}% cashback after delivery · customers can pay up to ${Q.wallet.maxUsePct}% of an order from it` : 'off'}. Referral: ${Q.referral.enabled ? `on · ₹${Q.referral.reward} to the person who shares, ₹${Q.referral.friendReward} to the new customer, after the first delivered order` : 'off'}.</div>
      ${can('settings') ? '<a class="small" href="#/admin/settings">Change in Settings → Quick commerce</a>' : ''}</div>
    ${customers ? `<div class="row wrap" style="margin:22px 0 10px"><h2 style="margin:0">Customers <span class="muted" style="font-weight:500">(${customers.length})</span></h2><span class="spacer"></span><input type="search" id="cq" placeholder="Search name / phone" value="${esc(S.custQ || '')}" style="max-width:220px"></div>
      ${customers.length ? `<div style="overflow-x:auto"><table class="ptable"><thead><tr><th>Name</th><th>Phone</th><th>Orders</th><th>Spent</th><th>Wallet</th><th>Code</th><th></th></tr></thead><tbody>
        ${customers.filter(c => !cq || (c.name + c.phone).toLowerCase().includes(cq)).slice(0, 300).map(c => `<tr><td><b>${esc(c.name)}</b>${c.referredBy ? `<div class="small muted">referred by ${esc(c.referredBy)}</div>` : ''}</td><td class="small"><a href="tel:${esc(c.phone)}">${esc(c.phone)}</a></td><td>${c.orders}</td><td>${rupee(c.spent)}</td><td><b>${rupee(c.wallet)}</b></td><td class="small">${esc(c.refCode)}</td>
          <td>${can('settings') ? `<button class="btn sm" data-act="walletAdjust" data-id="${c.id}">± Wallet</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`
        : '<div class="muted small">Customers appear here when they sign up in the shop (Account → Sign up).</div>'}` : ''}`);
  const cqi = $('#cq'); if (cqi) cqi.oninput = () => { S.custQ = cqi.value; const pos = cqi.selectionStart; renderOffers().then(() => { const n = $('#cq'); n.focus(); n.setSelectionRange(pos, pos); }); };
}
function couponForm(c) {
  const isNew = !c; c = c || { code: '', kind: 'flat', value: 50, maxOff: 0, minOrder: 299, firstOrder: false, perUser: 1, maxUses: 0, expires: '', auto: false, visible: true, active: true, title: '' };
  openModal(`<div class="sheet" data-stop><div class="sheet-body stack">
    <div class="row"><h2 style="flex:1;margin:0">${isNew ? 'New coupon' : 'Edit ' + esc(c.code)}</h2><button class="icon-btn" data-act="closeModal">✕</button></div>
    <div class="grid2"><label class="f"><span>Code *</span><input type="text" id="cp-code" value="${esc(c.code)}" style="text-transform:uppercase" placeholder="e.g. WELCOME50"></label>
      <label class="f"><span>Type</span><select id="cp-kind"><option value="flat" ${c.kind === 'flat' ? 'selected' : ''}>₹ off</option><option value="pct" ${c.kind === 'pct' ? 'selected' : ''}>% off</option><option value="freedel" ${c.kind === 'freedel' ? 'selected' : ''}>Free delivery</option></select></label></div>
    <div class="grid3"><label class="f"><span>Value (₹ or %)</span><input type="number" id="cp-value" value="${c.value || ''}" min="0"></label>
      <label class="f"><span>Max discount ₹ (for %)</span><input type="number" id="cp-max" value="${c.maxOff || ''}" min="0" placeholder="no limit"></label>
      <label class="f"><span>Min. item total ₹</span><input type="number" id="cp-min" value="${c.minOrder || ''}" min="0"></label></div>
    <div class="grid3"><label class="f"><span>Uses per customer</span><input type="number" id="cp-per" value="${c.perUser || ''}" min="0" placeholder="no limit"></label>
      <label class="f"><span>Total uses</span><input type="number" id="cp-uses" value="${c.maxUses || ''}" min="0" placeholder="no limit"></label>
      <label class="f"><span>Valid till</span><input type="date" id="cp-exp" value="${esc(c.expires || '')}"></label></div>
    <label class="f"><span>Text shown to customers (optional)</span><input type="text" id="cp-title" value="${esc(c.title || '')}" placeholder="Made automatically, e.g. ₹50 off on orders above ₹299"></label>
    <div class="stack">
      <label class="row"><span class="switch"><input type="checkbox" id="cp-first" ${c.firstOrder ? 'checked' : ''}><i></i></span>Only for a customer's first order</label>
      <label class="row"><span class="switch"><input type="checkbox" id="cp-auto" ${c.auto ? 'checked' : ''}><i></i></span>Apply automatically when the cart qualifies (no code needed)</label>
      <label class="row"><span class="switch"><input type="checkbox" id="cp-vis" ${c.visible !== false ? 'checked' : ''}><i></i></span>Show in the shop's offers list</label>
      <label class="row"><span class="switch"><input type="checkbox" id="cp-on" ${c.active !== false ? 'checked' : ''}><i></i></span>Active</label></div>
    <div class="row">${isNew ? '' : `<button class="btn danger" data-act="delCoupon" data-id="${c.id}">Delete</button>`}<span class="spacer"></span><button class="btn primary lg" data-act="saveCoupon" data-id="${isNew ? '' : c.id}">Save</button></div>
  </div></div>`);
}

// ---- Settings → Quick commerce card ----
function quickSettingsCard() {
  const Q = QC(), on = quick();
  const sw = (id, v, text) => `<label class="row" style="cursor:pointer"><span class="switch"><input type="checkbox" id="${id}" ${v ? 'checked' : ''}><i></i></span>${text}</label>`;
  return `<div class="card set-section stack" id="quick-settings"><h3>⚡ Quick commerce (Blinkit / Instamart style)</h3>
    ${sw('qk-on', on, '<b>Switch on</b> — app-style shop with categories, “Delivery in X minutes”, delivery radius, coupons, wallet and referrals')}
    <div class="grid3"><label class="f"><span>Store latitude</span><input type="number" id="qk-lat" step="0.000001" value="${Q.storeGeo ? Q.storeGeo.lat : ''}" placeholder="e.g. 27.512345"></label>
      <label class="f"><span>Store longitude</span><input type="number" id="qk-lng" step="0.000001" value="${Q.storeGeo ? Q.storeGeo.lng : ''}" placeholder="e.g. 75.912345"></label>
      <label class="f"><span>&nbsp;</span><button class="btn block" data-act="qkHere">📍 I'm at the shop — use this location</button></label></div>
    ${!Q.storeGeo ? `<div class="small" style="color:var(--warn)">Set the shop's location so the app can check the delivery radius and work out the delivery time.</div>` : ''}
    <div class="grid3"><label class="f"><span>Deliver within (km, 0 = anywhere)</span><input type="number" id="qk-radius" value="${Q.radiusKm}" min="0" step="0.5"></label>
      <label class="f"><span>Packing time (minutes)</span><input type="number" id="qk-base" value="${Q.baseMin}" min="0"></label>
      <label class="f"><span>Riding time per km (minutes)</span><input type="number" id="qk-perkm" value="${Q.perKmMin}" min="0" step="0.5"></label></div>
    <div class="small muted">Delivery time shown = packing time + distance × riding time, plus 5 minutes for each extra batch of waiting orders when all delivery boys are busy.</div>
    <div class="row wrap">${sw('qk-express', Q.express, 'Express delivery (“now”)')}${sw('qk-sched', Q.scheduled, 'Scheduled delivery (uses the time slots in Ordering)')}</div>
    <div class="row wrap">${sw('qk-small-on', Q.smallCartBelow > 0, 'Small cart fee of ₹')}<input type="number" id="qk-small-fee" value="${Q.smallCartFee}" min="0" style="width:90px"> when the item total is below ₹<input type="number" id="qk-small-below" value="${Q.smallCartBelow || 99}" min="0" style="width:90px"></div>
    <div class="row wrap">${sw('qk-auto', Q.autoAccept, 'Confirm orders automatically')}${sw('qk-assign', Q.autoAssign, 'Give orders to the next free delivery boy automatically')}</div>
    <label class="f" style="max-width:320px"><span>Orders one delivery boy can carry together</span><input type="number" id="qk-batch" value="${Q.batch || 1}" min="1" max="5"></label>
    <h4 style="margin:8px 0 0">👛 Wallet & cashback</h4>
    <div class="row wrap">${sw('qk-wallet', Q.wallet.enabled, 'Wallet on')}<label class="row small">Cashback <input type="number" id="qk-cb" value="${Q.wallet.cashbackPct}" min="0" max="50" step="0.5" style="width:80px">%</label><label class="row small">Pay up to <input type="number" id="qk-wmax" value="${Q.wallet.maxUsePct}" min="0" max="100" style="width:80px">% of an order from wallet</label></div>
    <h4 style="margin:8px 0 0">🎁 Refer & earn</h4>
    <div class="row wrap">${sw('qk-ref', Q.referral.enabled, 'Referrals on')}<label class="row small">Sharer gets ₹<input type="number" id="qk-ref1" value="${Q.referral.reward}" min="0" style="width:80px"></label><label class="row small">New customer gets ₹<input type="number" id="qk-ref2" value="${Q.referral.friendReward}" min="0" style="width:80px"></label></div>
    <div class="small muted">Rewards are added to the wallet only after the new customer's first order is delivered.</div>
    <h4 style="margin:8px 0 0">🖼️ Banners on the home screen</h4>
    <div id="qk-banners" class="stack">${(Q.banners || []).map(bannerRow).join('')}</div>
    <button class="btn sm" data-act="qkBannerAdd">+ Add banner</button>
    <div class="small muted">Emoji (or an image link), title, small text, colour, and which category it opens. Category tile icons are set in 🏷️ Categories below.</div>
  </div>`;
}
const bannerRow = b => `<div class="row wrap qk-b"><input type="text" class="qb-e" value="${esc(b.emoji || '')}" placeholder="🛒" style="width:64px"><input type="text" class="qb-t" value="${esc(b.title || '')}" placeholder="Title" style="flex:2;min-width:140px"><input type="text" class="qb-s" value="${esc(b.sub || '')}" placeholder="Small text" style="flex:2;min-width:140px"><input type="color" class="qb-c" value="${esc(b.color || S.cfg.color)}" style="width:44px;height:40px;padding:0;border:0;background:none"><select class="qb-cat" style="width:auto"><option value="">Opens: home</option>${S.cfg.categories.map(c => `<option ${b.cat === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select><button class="icon-btn" data-act="delRowQ" title="Remove">🗑️</button></div>`;
function readQuickSettings() {
  if (!$('#qk-on')) return null;
  const v = id => $(id).value.trim(), ch = id => $(id).checked, n = (id, d = 0) => { const x = parseFloat($(id).value); return Number.isFinite(x) ? x : d; };
  const lat = parseFloat(v('#qk-lat')), lng = parseFloat(v('#qk-lng'));
  const icons = {};
  $$('.cat-row').forEach(r => { const name = $('.cat-in', r).value.trim(), ic = $('.cat-ic', r) ? $('.cat-ic', r).value.trim() : ''; if (name && ic) icons[name] = ic; });
  return Object.assign({}, S.cfg.quick || {}, {
    enabled: ch('#qk-on'), storeGeo: Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null,
    radiusKm: Math.max(0, n('#qk-radius', 3)), baseMin: Math.max(0, n('#qk-base', 10)), perKmMin: Math.max(0, n('#qk-perkm', 3)),
    express: ch('#qk-express'), scheduled: ch('#qk-sched'),
    smallCartBelow: ch('#qk-small-on') ? Math.max(0, n('#qk-small-below', 99)) : 0, smallCartFee: Math.max(0, n('#qk-small-fee', 15)),
    autoAccept: ch('#qk-auto'), autoAssign: ch('#qk-assign'), batch: Math.min(5, Math.max(1, Math.round(n('#qk-batch', 1)))),
    wallet: { enabled: ch('#qk-wallet'), cashbackPct: Math.min(50, Math.max(0, n('#qk-cb', 2))), maxUsePct: Math.min(100, Math.max(0, n('#qk-wmax', 50))) },
    referral: { enabled: ch('#qk-ref'), reward: Math.max(0, n('#qk-ref1', 50)), friendReward: Math.max(0, n('#qk-ref2', 50)) },
    banners: $$('#qk-banners .qk-b').map(r => ({ emoji: $('.qb-e', r).value.trim(), title: $('.qb-t', r).value.trim(), sub: $('.qb-s', r).value.trim(), color: $('.qb-c', r).value, cat: $('.qb-cat', r).value })).filter(b => b.title),
    catIcons: icons,
  });
}

// ================= cash handover (#/admin/cash) =================
// Everyone who collects cash hands it up the chain; the person receiving confirms it.
const roleShort = r => ({ admin: 'Admin', owner: 'Owner', manager: 'Manager', cashier: 'Cashier', delivery: 'Delivery boy', bank: 'Bank' }[r] || r);
async function renderCash() {
  const d = await Api.get('/api/cash');
  S.cash = d;
  const canGive = d.recipients.length > 0;
  const statusPill = h => h.status === 'pending' ? '<span class="pill warn">Waiting for confirmation</span>'
    : h.status === 'accepted' ? `<span class="pill ok">Confirmed${h.short ? ` · ₹${h.short} short` : ''}</span>`
    : h.status === 'rejected' ? '<span class="pill bad">Not received</span>' : '<span class="pill">Cancelled</span>';
  const row = h => {
    const out = h.from.id === S.me.id;
    const other = out ? h.to : h.from;
    return `<div class="cash-row"><div class="avatar">${out ? (h.to.id === 'bank' ? '🏦' : '⬆️') : '⬇️'}</div>
      <div style="flex:1;min-width:0"><b>${out ? (h.to.id === 'bank' ? 'Deposited in bank' : `To ${esc(other.name)}`) : `From ${esc(other.name)}`}</b> <span class="small muted">${esc(roleShort(other.role))}</span>
        <div class="small muted">${fmtTime(h.createdAt)}${h.note ? ` · “${esc(h.note)}”` : ''}</div>
        <div style="margin-top:4px">${statusPill(h)}${h.decisionNote ? ` <span class="small muted">“${esc(h.decisionNote)}”</span>` : ''}</div></div>
      <div style="text-align:right"><b>${rupee(h.received != null ? h.received : h.amount)}</b>${h.received != null && h.received !== h.amount ? `<div class="small muted">of ${rupee(h.amount)}</div>` : ''}
        ${out && h.status === 'pending' ? `<div><button class="btn sm ghost danger" data-act="cashCancel" data-id="${h.id}">Cancel</button></div>` : ''}</div></div>`;
  };
  app().innerHTML = adminShell('cash', `<div class="narrow" style="max-width:900px;padding:16px 0">
    <h2>💵 Cash</h2>
    <div class="stats" style="grid-template-columns:repeat(3,1fr)">
      <div class="stat"><div class="k">In my hand</div><div class="v">${rupee(d.inHand)}</div></div>
      <div class="stat"><div class="k">Waiting to be confirmed</div><div class="v">${rupee(d.pendingOut)}</div></div>
      <div class="stat"><div class="k">Collected today</div><div class="v">${rupee(d.collectedToday)}</div></div>
    </div>
    ${d.incoming.length ? `<div class="card stack cash-in"><h3>🔔 Please confirm — did you receive this cash?</h3>${d.incoming.map(h => `<div class="cash-confirm">
        <div><b>${esc(h.from.name)}</b> <span class="small muted">${esc(roleShort(h.from.role))}</span> gave you <b class="big-amt">${rupee(h.amount)}</b>
        <div class="small muted">${fmtTime(h.createdAt)}${h.note ? ` · “${esc(h.note)}”` : ''}</div></div>
        <div class="row wrap" style="gap:8px;margin-top:8px"><button class="btn primary" data-act="cashAccept" data-id="${h.id}">✓ Yes, got ${rupee(h.amount)}</button>
          <button class="btn" data-act="cashDiff" data-id="${h.id}">Got a different amount</button>
          <button class="btn danger" data-act="cashReject" data-id="${h.id}">✗ Not received</button></div></div>`).join('')}</div>` : ''}
    ${canGive ? `<div class="card stack" style="margin-top:12px"><h3>Hand over cash</h3>
      ${d.available > 0 ? `<div class="grid3">
        <label class="f"><span>Give to</span><select id="cash-to">${d.recipients.map(u => `<option value="${u.id}">${esc(u.name)} — ${esc(roleShort(u.role))}</option>`).join('')}</select></label>
        <label class="f"><span>Amount (₹)</span><input type="number" id="cash-amt" value="${d.available}" min="1" max="${d.available}" inputmode="decimal"></label>
        <label class="f"><span>Note (optional)</span><input type="text" id="cash-note" placeholder="e.g. evening collection"></label></div>
        <button class="btn primary lg" data-act="cashGive">Hand over cash</button>
        <div class="small muted">They will be asked to confirm. Until they do, the cash still counts as yours.</div>`
      : `<div class="muted">${d.pendingOut ? 'All your cash is waiting to be confirmed.' : 'You have no cash to hand over right now.'}</div>`}</div>` : ''}
    ${d.team ? `<div class="card stack" style="margin-top:12px"><h3>👥 Team cash</h3>
      <table class="ptable"><thead><tr><th>Name</th><th>Role</th><th>In hand</th><th>Waiting</th><th>Collected today</th></tr></thead><tbody>
      ${d.team.filter(t => t.inHand || t.pendingOut || t.collectedToday || ['owner', 'admin'].includes(t.user.role)).map(t => `<tr><td><b>${esc(t.user.name)}</b>${t.user.id === S.me.id ? ' <span class="pill">you</span>' : ''}</td><td class="small">${esc(roleShort(t.user.role))}</td><td><b>${rupee(t.inHand)}</b></td><td>${t.pendingOut ? rupee(t.pendingOut) : '—'}</td><td>${rupee(t.collectedToday)}</td></tr>`).join('')}
      <tr><td colspan="2"><b>Total cash with team</b></td><td><b>${rupee(d.team.reduce((s, t) => s + t.inHand, 0))}</b></td><td colspan="2"></td></tr></tbody></table>
      <div class="row wrap" style="gap:8px;align-items:flex-end"><label class="f" style="flex:1;min-width:140px"><span>Bank deposit (₹)</span><input type="number" id="dep-amt" min="1" placeholder="Amount"></label>
        <label class="f" style="flex:2;min-width:180px"><span>Note</span><input type="text" id="dep-note" placeholder="e.g. SBI, slip no."></label>
        <button class="btn" data-act="cashDeposit">🏦 Record deposit</button></div></div>` : ''}
    <div class="card" style="margin-top:12px"><h3>History</h3>${d.history.length ? d.history.map(row).join('') : '<div class="muted small">No handovers yet.</div>'}</div>
    ${d.orders.length ? `<div class="card" style="margin-top:12px"><h3>Cash orders I collected</h3>${d.orders.map(o => `<div class="cash-row"><div class="avatar">🧾</div><div style="flex:1"><b>#${o.number}</b> <span class="small muted">${esc(o.customer)} · ${esc(MODE_NAMES()[o.mode] || '')}</span><div class="small muted">${fmtTime(o.at)}</div></div><b>${rupee(o.total)}</b></div>`).join('')}</div>` : ''}
  </div>`);
  if (!pollTimer) pollTimer = setInterval(() => { if (location.hash.startsWith('#/admin/cash') && !$('#modal-root').innerHTML) renderCash().catch(() => {}); }, Api.demo ? 4000 : 30000);
}

// ================= in-store self-order screen (#/kiosk) =================
// A tablet or touch screen in the shop. Customers order and pay by themselves; staff see the order instantly.
const K = { step: 'welcome', mode: 'dinein', cart: [], cat: null, name: '', table: '', pay: null, done: null, idle: null, taps: 0 };
const kioskCfg = () => S.cfg.kiosk || {};
const kioskCanUpi = () => kioskCfg().upi !== false && !!S.cfg.upiId;
function kioskReset() { Object.assign(K, { step: 'welcome', cart: [], cat: null, name: '', table: '', pay: null, done: null }); closeModal(); renderKiosk(); }
function kioskTouch() {
  clearTimeout(K.idle);
  if (K.step === 'welcome' || K.step === 'done') return;
  K.idle = setTimeout(() => { if (location.hash.startsWith('#/kiosk')) kioskReset(); }, 120000); // 2 min untouched → start over
}

function renderKiosk() {
  const c = S.cfg, k = kioskCfg();
  kioskTouch();
  if (!k.enabled) { app().innerHTML = `<div class="kiosk"><div class="k-welcome"><div class="k-logo">🖥️</div><h1>Self-order screen is off</h1><p>Switch it on in Staff → Settings → In-store screens.</p><a class="btn lg" href="#/admin/settings">Open settings</a></div></div>`; return; }
  const logo = `<div class="k-logo" data-act="kioskSecret">${c.logoImage ? `<img src="${esc(c.logoImage)}" alt="">` : esc(c.logoEmoji || '🍔')}</div>`;
  if (!c.isOpen) { app().innerHTML = `<div class="kiosk"><div class="k-welcome">${logo}<h1>${esc(c.name)}</h1><p>Sorry, we're not taking orders right now.</p></div></div>`; return; }

  if (K.step === 'welcome') {
    app().innerHTML = `<div class="kiosk"><div class="k-welcome">${logo}<h1>${esc(k.welcome || 'Order here')}</h1><p>${esc(c.name)}</p>
      <div class="k-modes"><button class="k-mode" data-act="kioskMode" data-m="dinein"><span>🍽️</span>Eat here</button><button class="k-mode" data-act="kioskMode" data-m="pickup"><span>🛍️</span>Take away</button></div>
      <p class="k-hint">Tap to start</p></div></div>`;
    return;
  }

  const pr = priceCart(c, S.products, K.cart, K.mode);
  const count = K.cart.reduce((s, i) => s + i.qty, 0);
  const top = `<header class="k-top">${logo}<div class="k-title"><b>${esc(c.name)}</b><button class="k-chip" data-act="kioskModeSwitch">${K.mode === 'dinein' ? '🍽️ Eat here' : '🛍️ Take away'} · change</button></div><span class="spacer"></span><button class="btn" data-act="kioskStartOver">✕ Start over</button></header>`;

  if (K.step === 'menu') {
    const cats = c.categories.filter(cat => S.products.some(p => p.category === cat));
    if (!K.cat || !cats.includes(K.cat)) K.cat = cats[0];
    const list = S.products.filter(p => p.category === K.cat);
    app().innerHTML = `<div class="kiosk">${top}<div class="k-body">
      <nav class="k-cats">${cats.map(cat => `<button class="${cat === K.cat ? 'on' : ''}" data-act="kioskCat" data-c="${esc(cat)}">${esc(cat)}</button>`).join('')}</nav>
      <main class="k-grid">${list.map(p => {
        const q = K.cart.filter(i => i.productId === p.id).reduce((s, i) => s + i.qty, 0);
        return `<button class="k-item ${p.inStock ? '' : 'off'}" data-act="kioskPick" data-id="${p.id}" ${p.inStock ? '' : 'disabled'}>
          <div class="k-img">${imgOrEmoji(p)}${q ? `<span class="k-q">${q}</span>` : ''}</div>
          <div class="k-name">${c.features && c.features.veg && p.veg != null ? `<span class="veg-dot ${p.veg ? '' : 'nv'}"></span> ` : ''}${esc(p.name)}</div>
          <div class="k-price">${p.inStock ? rupee(fromPrice(p)) : 'Sold out'}</div></button>`;
      }).join('')}</main>
      <aside class="k-cart">${kioskCartHtml(pr)}</aside>
    </div>${count ? `<button class="k-bar" data-act="kioskReview">${count} item${count > 1 ? 's' : ''} · ${rupee(pr.total)} — Review order →</button>` : ''}</div>`;
    return;
  }

  if (K.step === 'review') {
    if (!K.cart.length) { K.step = 'menu'; return renderKiosk(); }
    const pays = [k.payAtCounter !== false ? ['cod', '💵', 'Pay at counter', 'Cash or card when you collect'] : null, kioskCanUpi() ? ['upi', '📲', 'Pay now by UPI', 'Scan a QR code with GPay, PhonePe, Paytm'] : null].filter(Boolean);
    if (!K.pay || !pays.some(p => p[0] === K.pay)) K.pay = pays.length ? pays[0][0] : 'cod';
    app().innerHTML = `<div class="kiosk">${top}<div class="k-review">
      <div class="k-panel"><h2>Your order</h2>${kioskLines()}
        <div class="bill" style="margin-top:12px">${pr.packing ? `<div class="r"><span>Packing${chargeNote(pr, 'packing')}</span><span>${rupee(pr.packing)}</span></div>` : ''}${taxRowsHtml(pr)}<div class="r total"><span>Total</span><span>${rupee(pr.total)}</span></div></div>
        <button class="btn lg block" style="margin-top:12px" data-act="kioskBack">+ Add more</button></div>
      <div class="k-panel"><h2>Almost done</h2>
        <label class="f"><span>Your name (we'll call it out)</span><input type="text" id="k-name" value="${esc(K.name)}" placeholder="Optional" autocomplete="off"></label>
        ${K.mode === 'dinein' ? `<label class="f" style="margin-top:10px"><span>Table number</span><input type="text" id="k-table" value="${esc(K.table)}" inputmode="numeric" placeholder="Optional"></label>` : ''}
        <h3 style="margin-top:16px">How would you like to pay?</h3>
        <div class="k-pays">${pays.map(([v, e, t, d]) => `<button class="k-pay ${K.pay === v ? 'on' : ''}" data-act="kioskPay" data-v="${v}"><span>${e}</span><b>${t}</b><small>${d}</small></button>`).join('')}</div>
        <button class="btn primary lg block k-place" data-act="kioskPlace">Place order · ${rupee(pr.total)}</button></div>
    </div></div>`;
    return;
  }

  if (K.step === 'done') {
    const o = K.done;
    app().innerHTML = `<div class="kiosk"><div class="k-done">
      <div class="k-check">✓</div><h1>Thank you${o.name && o.name !== 'Guest' ? ', ' + esc(o.name) : ''}!</h1>
      <div class="k-token"><small>Your order number</small><b>${o.number}</b></div>
      ${o.payment === 'upi' && kioskCanUpi() ? `<div class="k-qr">${upiQr(o.total, 'Order #' + o.number, true)}<p>Scan with your phone to pay. We'll start right away.</p></div>`
        : `<p class="k-big">Please pay <b>${rupee(o.total)}</b> at the counter.</p>`}
      <p>${o.mode === 'dinein' ? `We'll bring it to ${o.table ? 'table ' + esc(o.table) : 'you'} — or listen for number <b>${o.number}</b>.` : `Collect your order when we call number <b>${o.number}</b>.`}</p>
      <button class="btn primary lg" data-act="kioskStartOver">New order <span id="k-count"></span></button></div></div>`;
    let n = o.payment === 'upi' ? 90 : 30;
    const tick = () => { const el = $('#k-count'); if (!el || K.step !== 'done') return clearInterval(t); el.textContent = `(${n})`; if (n-- <= 0) { clearInterval(t); kioskReset(); } };
    const t = setInterval(tick, 1000); tick();
  }
}
function kioskLines() {
  const lines = priceCart(S.cfg, S.products, K.cart, K.mode).lines;
  return lines.map((l, i) => `<div class="line"><div class="thumb">${imgOrEmoji(l)}</div><div style="flex:1;min-width:0"><b>${esc(l.name)}</b>
    <div class="small muted">${[l.variant, ...l.addons.map(a => '+ ' + a.name)].filter(Boolean).map(esc).join(' · ')}${l.note ? ` · “${esc(l.note)}”` : ''}</div>${gstNote(l)}
    <div class="row" style="margin-top:6px"><div class="stepper k-step"><button data-act="kioskQty" data-i="${i}" data-d="-1">−</button><span>${l.qty}</span><button data-act="kioskQty" data-i="${i}" data-d="1">+</button></div><span class="spacer"></span><b>${rupee(l.total)}</b></div></div></div>`).join('');
}
function kioskCartHtml(pr) {
  if (!K.cart.length) return `<div class="empty" style="padding:30px 10px"><div class="big">🛒</div>Tap an item to add it</div>`;
  return `<h3>Your order</h3>${kioskLines()}<div class="bill"><div class="r total"><span>Total</span><span>${rupee(pr.total)}</span></div></div>
    <button class="btn primary lg block" style="margin-top:12px" data-act="kioskReview">Review & pay →</button>`;
}
function kioskStay() { const g = $('.k-grid'), y = g ? g.scrollTop : 0; renderKiosk(); const g2 = $('.k-grid'); if (g2) g2.scrollTop = y; }

// ================= sales counter billing (#/admin/counter) =================
const CT = { cart: [], mode: 'pickup', table: '', name: '', phone: '', address: '', pay: 'cod', cash: '', cat: 'All', q: '' };
function counterTotals() { return priceCart(S.cfg, S.products, CT.cart, CT.mode); }
async function renderCounter() {
  if (!S.products.length) S.products = await Api.get('/api/products');
  const c = S.cfg;
  const cats = ['All', ...c.categories.filter(cat => S.products.some(p => p.category === cat))];
  if (!cats.includes(CT.cat)) CT.cat = 'All';
  const q = CT.q.toLowerCase();
  const list = S.products.filter(p => (CT.cat === 'All' || p.category === CT.cat) && (!q || p.name.toLowerCase().includes(q)));
  const modes = [['pickup', '🛍️ Takeaway'], ['dinein', '🍽️ Dine-in']].concat((c.modes || []).includes('delivery') ? [['delivery', '🛵 Delivery']] : []);
  const pr = counterTotals();
  const count = CT.cart.reduce((s, i) => s + i.qty, 0);
  app().innerHTML = adminShell('counter', `<div class="pos">
    <section class="pos-menu">
      <div class="row" style="margin:12px 0 8px"><input type="search" id="ct-q" placeholder="Search item…" value="${esc(CT.q)}" autocomplete="off"></div>
      <div class="chips" style="padding:0 0 8px">${cats.map(cat => `<button class="chip ${CT.cat === cat ? 'on' : ''}" data-act="ctCat" data-c="${esc(cat)}">${esc(cat)}</button>`).join('')}</div>
      <div class="pos-grid">${list.map(p => {
        const n = CT.cart.filter(i => i.productId === p.id).reduce((s, i) => s + i.qty, 0);
        return `<button class="pos-item ${p.inStock ? '' : 'off'}" data-act="ctPick" data-id="${p.id}" ${p.inStock ? '' : 'disabled'}>${n ? `<span class="k-q">${n}</span>` : ''}<span class="pos-e">${p.image ? `<img src="${esc(p.image)}" alt="">` : esc(p.emoji || '🍽️')}</span><span class="pos-n">${c.features && c.features.veg && p.veg != null ? `<span class="veg-dot ${p.veg ? '' : 'nv'}"></span> ` : ''}${esc(p.name)}</span><span class="pos-p">${p.inStock ? rupee(fromPrice(p)) + (hasChoices(p) ? ' +' : '') : 'Sold out'}</span></button>`;
      }).join('') || '<div class="empty">No items</div>'}</div>
    </section>
    <aside class="pos-bill card" id="bill">
      <div class="seg">${modes.map(([m, t]) => `<button class="${CT.mode === m ? 'on' : ''}" data-act="ctMode" data-m="${m}">${t}</button>`).join('')}</div>
      <div class="grid2" style="margin-top:10px">
        ${CT.mode === 'dinein' ? `<label class="f"><span>Table</span><input type="text" id="ct-table" value="${esc(CT.table)}" inputmode="numeric"></label>` : ''}
        <label class="f"><span>Customer name</span><input type="text" id="ct-name" value="${esc(CT.name)}" placeholder="Optional"></label>
        <label class="f"><span>Mobile</span><input type="tel" id="ct-phone" value="${esc(CT.phone)}" placeholder="Optional"></label>
      </div>
      ${CT.mode === 'delivery' ? `<label class="f" style="margin-top:8px"><span>Delivery address *</span><input type="text" id="ct-addr" value="${esc(CT.address)}"></label>` : ''}
      <div class="pos-lines">${pr.lines.length ? pr.lines.map((l, i) => `<div class="pos-line"><div style="flex:1;min-width:0"><b>${esc(l.name)}</b>${l.variant ? ` <span class="muted">(${esc(l.variant)})</span>` : ''}${l.addons.length ? `<div class="small muted">+ ${esc(l.addons.map(a => a.name).join(', '))}</div>` : ''}${l.note ? `<div class="small" style="color:var(--warn)">“${esc(l.note)}”</div>` : ''}</div>
        <div class="stepper"><button data-act="ctQty" data-i="${i}" data-d="-1">−</button><span>${l.qty}</span><button data-act="ctQty" data-i="${i}" data-d="1">+</button></div><b class="pos-lt">${rupee(l.total)}</b></div>`).join('') : '<div class="empty" style="padding:24px 0">Tap items to add them to the bill</div>'}</div>
      ${pr.lines.length ? `<div class="bill">
        <div class="r"><span>Items (${count})</span><span>${rupee(pr.subtotal)}</span></div>
        ${pr.deliveryFee ? `<div class="r"><span>Delivery${chargeNote(pr, 'delivery')}</span><span>${rupee(pr.deliveryFee)}</span></div>` : ''}
        ${pr.packing ? `<div class="r"><span>Packing${chargeNote(pr, 'packing')}</span><span>${rupee(pr.packing)}</span></div>` : ''}
        ${taxRowsHtml(pr)}
        <div class="r total pos-total"><span>Total</span><span>${rupee(pr.total)}</span></div></div>
      <div class="seg" style="margin-top:12px">${[['cod', '💵 Cash'], ['upi', '📲 UPI'], ['later', '🕘 Pay later']].map(([v, t]) => `<button class="${CT.pay === v ? 'on' : ''}" data-act="ctPay" data-v="${v}">${t}</button>`).join('')}</div>
      ${CT.pay === 'cod' ? `<div class="cash-box"><label class="f"><span>Cash received (₹)</span><input type="number" id="ct-cash" value="${esc(CT.cash)}" min="0" inputmode="numeric"></label>
        <div class="row wrap" style="gap:6px;margin-top:6px">${[pr.total, ...[100, 200, 500, 2000].filter(n => n > pr.total)].slice(0, 4).map(n => `<button class="btn sm" data-act="ctCash" data-n="${n}">${n === pr.total ? 'Exact' : '₹' + n}</button>`).join('')}</div>
        <div class="change" id="ct-change">${changeText(pr.total)}</div></div>` : ''}
      <div class="row" style="margin-top:12px;gap:8px"><button class="btn" data-act="ctClear">Clear</button>
        <button class="btn primary lg" style="flex:1" data-act="ctPlace">${CT.pay === 'upi' ? '📲 Show UPI QR' : CT.pay === 'later' ? 'Save order (unpaid)' : '✓ Paid — save order'} · ${rupee(pr.total)}</button></div>` : ''}
    </aside></div>
    ${count ? `<a class="pos-jump" href="#bill" data-act="ctJump">🧾 Bill · ${count} item${count > 1 ? 's' : ''} · ${rupee(pr.total)}</a>` : ''}`);
  const qi = $('#ct-q');
  qi.oninput = () => { CT.q = qi.value; const pos = qi.selectionStart; counterKeep(); renderCounter().then(() => { const n = $('#ct-q'); n.focus(); n.setSelectionRange(pos, pos); }); };
  const cash = $('#ct-cash');
  if (cash) cash.oninput = () => { CT.cash = cash.value; $('#ct-change').innerHTML = changeText(counterTotals().total); };
}
function changeText(total) {
  const got = Number(CT.cash);
  if (!CT.cash) return '<span class="muted">Enter cash received to see the change</span>';
  if (got < total) return `<span style="color:var(--bad)">Short by ${rupee(total - got)}</span>`;
  return `Give back <b>${rupee(Math.round((got - total) * 100) / 100)}</b>`;
}
function counterKeep() {
  const v = id => $(id) ? $(id).value.trim() : null;
  if (v('#ct-table') != null) CT.table = v('#ct-table');
  if (v('#ct-name') != null) CT.name = v('#ct-name');
  if (v('#ct-phone') != null) CT.phone = v('#ct-phone');
  if (v('#ct-addr') != null) CT.address = v('#ct-addr');
  if (v('#ct-cash') != null) CT.cash = v('#ct-cash');
}
function counterRedraw() { const y = window.scrollY; counterKeep(); renderCounter().then(() => window.scrollTo(0, y)); }
async function counterPlace(paid) {
  counterKeep();
  const pr = counterTotals();
  if (CT.mode === 'delivery' && !CT.address) return toast('Enter the delivery address', 'bad');
  if (CT.phone && CT.phone.replace(/\D/g, '').length < 10) return toast('Mobile number should be 10 digits (or leave it empty)', 'bad');
  if (paid && CT.pay === 'cod' && CT.cash && Number(CT.cash) < pr.total) return toast('Cash received is less than the total', 'bad');
  try {
    const r = await Api.post('/api/orders', {
      channel: 'counter', mode: CT.mode, table: CT.table, payment: CT.pay === 'upi' ? 'upi' : 'cod', paid, cashGiven: CT.pay === 'cod' ? Number(CT.cash) || 0 : 0,
      customer: { name: CT.name, phone: CT.phone, address: CT.address },
      items: CT.cart.map(i => ({ productId: i.productId, variant: i.variant, option2: i.option2, addons: i.addons, qty: i.qty, note: i.note })),
    });
    const change = paid && CT.pay === 'cod' && Number(CT.cash) > r.total ? Math.round((Number(CT.cash) - r.total) * 100) / 100 : 0;
    Object.assign(CT, { cart: [], table: '', name: '', phone: '', address: '', cash: '' });
    S.products = await Api.get('/api/products');
    renderCounter();
    openModal(`<div class="sheet" data-stop><div class="sheet-body" style="text-align:center">
      <div style="font-size:46px">✅</div><h2>Order #${r.number} saved</h2>
      <p class="muted">${rupee(r.total)} · ${paid ? 'Paid' : 'Not paid yet'}${change ? ` · <b style="color:var(--ink)">Give back ${rupee(change)}</b>` : ''}</p>
      <div class="row" style="gap:8px"><button class="btn lg" style="flex:1" data-act="ctPrint" data-id="${r.id}">🖨️ Print bill</button><button class="btn primary lg" style="flex:1" data-act="closeModal">Next customer</button></div>
    </div></div>`);
  } catch (e) { toast(e.message, 'bad'); }
}
function counterUpiModal() {
  counterKeep();
  if (!S.cfg.upiId) return toast('Add your UPI ID in Settings → Payments first', 'bad');
  const total = counterTotals().total;
  openModal(`<div class="sheet" data-stop><div class="sheet-body" style="text-align:center">
    <div class="row"><h2 style="flex:1;margin:0">Customer scans to pay</h2><button class="icon-btn" data-act="closeModal">✕</button></div>
    ${upiQr(total, S.cfg.name + ' counter bill', true)}
    <p class="small muted">Check the payment on your UPI app / soundbox, then tap below.</p>
    <button class="btn primary lg block" data-act="ctUpiDone">✓ Payment received — save order</button>
    <button class="btn block" style="margin-top:8px" data-act="ctUpiLater">Save without payment</button>
  </div></div>`);
}

// ================= click actions =================
const actions = Object.assign({}, wizActions, {
  // ---- quick commerce: staff ----
  pickSet(el) { pickSet(+el.dataset.i, +el.dataset.q); },
  async pickMissing(el) {
    const o = S.pickOrder, l = o.lines[+el.dataset.i];
    if (!confirm(`Remove ${l.qty} × ${l.name} from order #${o.number}? The customer sees the new total${o.paid ? ' and that the difference will be refunded' : ''}.`)) return;
    try { S.pickOrder = await Api.patch('/api/orders/' + o.id, { unavailable: +el.dataset.i }); toast('Item removed — new total ' + rupee(S.pickOrder.total), 'ok'); drawPick(); } catch (e) { toast(e.message, 'bad'); }
  },
  async pickDone(el) {
    el.disabled = true;
    try { await Api.patch('/api/orders/' + S.pickOrder.id, { status: 'ready' }); toast(`#${S.pickOrder.number} packed ✅`, 'ok'); S.pickOrder = null; go('#/admin/orders'); }
    catch (e) { toast(e.message, 'bad'); el.disabled = false; }
  },
  camScan() { startCamScan(code => onScanned(code)); },
  camStop() { stopCamScan(); },
  async markRefunded(el) { if (!confirm('Mark the refund as given to the customer?')) return; try { await Api.patch('/api/orders/' + el.dataset.id, { refunded: true }); renderAdminOrders(); } catch (e) { toast(e.message, 'bad'); } },
  async dutyToggle(el) {
    try { S.me = await Api.post('/api/duty', { on: el.checked }); ls.set('sk_user', S.me); toast(el.checked ? 'You are on duty' : 'You are off duty', 'ok'); renderDeliveries(); }
    catch (e) { toast(e.message, 'bad'); el.checked = !el.checked; }
  },
  editCoupon(el) { couponForm(el.dataset.id ? S.coupons.find(c => c.id === el.dataset.id) : null); },
  async saveCoupon(el) {
    const v = id => $(id).value.trim(), n = id => +$(id).value || 0;
    const body = { code: v('#cp-code'), kind: v('#cp-kind'), value: n('#cp-value'), maxOff: n('#cp-max'), minOrder: n('#cp-min'), perUser: n('#cp-per'), maxUses: n('#cp-uses'), expires: v('#cp-exp'), title: v('#cp-title'),
      firstOrder: $('#cp-first').checked, auto: $('#cp-auto').checked, visible: $('#cp-vis').checked, active: $('#cp-on').checked };
    try { if (el.dataset.id) await Api.put('/api/coupons/' + el.dataset.id, body); else await Api.post('/api/coupons', body); closeModal(); toast('Coupon saved', 'ok'); S.offers = await Api.get('/api/offers'); renderOffers(); }
    catch (e) { toast(e.message, 'bad'); }
  },
  async delCoupon(el) { if (!confirm('Delete this coupon?')) return; try { await Api.del('/api/coupons/' + el.dataset.id); closeModal(); S.offers = await Api.get('/api/offers'); renderOffers(); } catch (e) { toast(e.message, 'bad'); } },
  async couponActive(el) { try { await Api.put('/api/coupons/' + el.dataset.id, { active: el.checked }); S.offers = await Api.get('/api/offers'); toast(el.checked ? 'Coupon on' : 'Coupon off'); } catch (e) { toast(e.message, 'bad'); el.checked = !el.checked; } },
  async walletAdjust(el) {
    const c = S.customers.find(x => x.id === el.dataset.id);
    const amt = prompt(`${c.name}'s wallet has ${rupee(c.wallet)}.\nAmount to add (use minus to take out, e.g. -20):`);
    if (amt == null || !+amt) return;
    const note = prompt('Reason (the customer sees this):', +amt > 0 ? 'Gift from the store' : 'Correction') || '';
    try { await Api.post(`/api/customers/${c.id}/wallet`, { amount: +amt, note }); toast('Wallet updated', 'ok'); renderOffers(); } catch (e) { toast(e.message, 'bad'); }
  },
  async qkHere(el) {
    el.disabled = true;
    try { const g = await getGeo(); $('#qk-lat').value = g.lat.toFixed(6); $('#qk-lng').value = g.lng.toFixed(6); toast('Shop location filled in — tap Save settings', 'ok'); }
    catch (e) { toast(e.message, 'bad'); }
    el.disabled = false;
  },
  qkBannerAdd() { $('#qk-banners').insertAdjacentHTML('beforeend', bannerRow({ emoji: '🛒', color: S.cfg.color })); },
  delRowQ(el) { el.closest('.row').remove(); },
  comboAdd() { $('#combo-rows').insertAdjacentHTML('beforeend', comboRow()); },
  // ---- quick commerce: shopper ----
  qLocation() { openLocationSheet(); },
  qUseGps(el) { useGpsLocation(el); },
  async qPickAddr(el) {
    const a = savedAddrs()[+el.dataset.i]; if (!a) return;
    if (!a.geo) { closeModal(); toast('This address has no map pin — tap “Use my current location” when you are there', 'bad'); }
    S.loc = { lat: a.geo ? a.geo.lat : null, lng: a.geo ? a.geo.lng : null, label: a.label, address: a.address, landmark: a.landmark, pincode: a.pincode };
    if (S.form) Object.assign(S.form, { address: a.address, landmark: a.landmark || '', pincode: a.pincode || '' });
    saveLoc(); await checkService(); closeModal(); route();
  },
  qCopyCoupon(el) { S.coupon = el.dataset.code; toast(`${el.dataset.code} will be applied at checkout`, 'ok'); },
  qSpeed(el) { S.speed = el.dataset.v; S.drawCheckout(); },
  qCouponApply() { const v = ($('#q-coupon').value || '').trim().toUpperCase(); if (!v) return toast('Type a coupon code', 'bad'); S.coupon = v; S.drawCheckout(); },
  qCouponPick(el) { S.coupon = S.coupon === el.dataset.code ? '' : el.dataset.code; S.couponDraft = ''; S.drawCheckout(); },
  qCouponRemove() { S.coupon = ''; S.couponDraft = ''; S.drawCheckout(); },
  qPlace(el) { placeQuickOrder(el); },
  accTab(el) { S.accTab = el.dataset.t; renderAccount(); },
  async custLogin(el) {
    el.disabled = true;
    try { const r = await Api.post('/api/customer/login', { phone: $('#a-phone').value, pin: $('#a-pin').value }); custSignedIn(r); toast(`Welcome back, ${r.customer.name}!`, 'ok'); renderAccount(); }
    catch (e) { toast(e.message, 'bad'); el.disabled = false; }
  },
  async custJoin(el) {
    el.disabled = true;
    try {
      const r = await Api.post('/api/customer/register', { name: $('#a-name').value, phone: $('#a-phone').value, pin: $('#a-pin').value, ref: $('#a-ref') ? $('#a-ref').value : '' });
      custSignedIn(r); ls.del('sk_ref'); toast('Account created 🎉', 'ok'); renderAccount();
    } catch (e) { toast(e.message, 'bad'); el.disabled = false; }
  },
  custLogout() { custLogout(); toast('Logged out'); renderAccount(); },
  async custPin() {
    try { const r = await Api.post('/api/customer/pin', { current: $('#pin-cur').value, next: $('#pin-new').value }); ls.set('sk_ctoken', r.token); toast('PIN changed', 'ok'); $('#pin-cur').value = $('#pin-new').value = ''; }
    catch (e) { toast(e.message, 'bad'); }
  },
  async addrDel(el) {
    const list = S.custMe.addresses.slice(); list.splice(+el.dataset.i, 1);
    try { await Api.put('/api/customer/me', { addresses: list }); renderAccount(); } catch (e) { toast(e.message, 'bad'); }
  },
  async reorder(el) {
    let o; try { o = await Api.get('/api/orders/' + el.dataset.id); } catch (e) { return toast(e.message, 'bad'); }
    let added = 0, missing = [];
    for (const l of o.lines) {
      const p = S.products.find(x => x.id === l.productId);
      if (!p || !p.inStock) { missing.push(l.name); continue; }
      addToCart(p.id, { variant: l.variant, option2: l.option2, addons: (l.addons || []).map(a => a.name), qty: l.qty }); added++;
    }
    toast(added ? `${added} item${added > 1 ? 's' : ''} added to cart${missing.length ? ` · not available: ${missing.join(', ')}` : ''}` : 'These items are not available right now', added ? 'ok' : 'bad');
    if (added) go('#/cart');
  },
  downloadInvoice() {
    const o = S.invoiceOrder; if (!o) return;
    const pa = $('#print-area'); pa.className = 'a4'; pa.innerHTML = invoiceDoc(o);
    const old = document.title; document.title = `Invoice ${invoiceNo(o).replace('/', '-')} - ${S.cfg.name}`;
    if (Native) Native.printPage(); else window.print();
    setTimeout(() => { document.title = old; }, 1000);
  },
  // ---- Dukaan link ----
  async dkSave(el) {
    el.disabled = true;
    try {
      const b = { enabled: $('#dk-on').checked, url: $('#dk-url').value, staffLogin: $('#dk-staff').checked };
      if ($('#dk-key').value.trim()) b.key = $('#dk-key').value.trim();
      const st = await Api.post('/api/link/settings', b);
      toast(st.enabled ? `Connected to Dukaan${st.shop ? ' — ' + st.shop : ''}` : 'Dukaan link switched off', 'ok');
    } catch (e) { toast(e.message, 'bad'); }
    el.disabled = false; dukaanCard();
  },
  async dkMatch() { try { const r = await Api.post('/api/link/match', {}); toast(`${r.matched} matched by name`, 'ok'); S.products = await Api.get('/api/products'); dukaanCard(); } catch (e) { toast(e.message, 'bad'); } },
  async dkSync() { try { await Api.post('/api/link/sync', {}); toast('Stock updated from Dukaan', 'ok'); dukaanCard(); } catch (e) { toast(e.message, 'bad'); } },
  async dkRetry() { try { await Api.post('/api/link/retry', {}); dukaanCard(); } catch (e) { toast(e.message, 'bad'); } },
  async dkImport() {
    let r; try { r = await Api.get('/api/link/items?force=1'); } catch (e) { return toast(e.message, 'bad'); }
    const linked = new Set(); S.products.forEach(p => { if (p.link) linked.add(p.link.item); (p.variants || []).forEach(v => v.link && linked.add(v.link.item)); });
    const fresh = r.items.filter(i => i.can_sell && !linked.has(i.name));
    const groups = [...new Set(fresh.map(i => i.group || 'Other'))].sort();
    openModal(`<div class="sheet" data-stop><div class="sheet-body stack"><div class="row"><h2 style="flex:1;margin:0">Import from Dukaan</h2><button class="icon-btn" data-act="closeModal">✕</button></div>
      <div class="muted">${fresh.length} Dukaan items aren't in the online store yet. They come in with Dukaan's price, MRP, GST rate and HSN, linked for stock. Pick the groups to bring in:</div>
      <div class="stack">${groups.map(g => `<label class="check"><input type="checkbox" class="dk-g" value="${esc(g)}" checked><span>${esc(g)} <span class="muted small">(${fresh.filter(i => (i.group || 'Other') === g).length})</span></span></label>`).join('') || '<div class="muted">Nothing new to import.</div>'}</div>
      <div class="row"><button class="btn" data-act="closeModal">Cancel</button><span class="spacer"></span><button class="btn primary" data-act="dkImportGo" ${fresh.length ? '' : 'disabled'}>Import</button></div></div></div>`);
  },
  async dkImportGo() {
    try { const r = await Api.post('/api/link/import', { groups: $$('.dk-g:checked').map(x => x.value) }); closeModal(); toast(`${r.imported} items imported`, 'ok'); S.cfg = await Api.get('/api/config'); S.products = await Api.get('/api/products'); renderSettings(); }
    catch (e) { toast(e.message, 'bad'); }
  },
  // ---- cash handover ----
  async cashGive(el) {
    const to = $('#cash-to'), amt = +$('#cash-amt').value;
    if (!(amt > 0)) return toast('Enter the amount', 'bad');
    const name = to.options[to.selectedIndex].text.split(' — ')[0];
    if (!confirm(`Hand over ${rupee(amt)} to ${name}?`)) return;
    el.disabled = true;
    try { await Api.post('/api/cash/handover', { to: to.value, amount: amt, note: $('#cash-note').value }); toast(`Sent — waiting for ${name} to confirm`, 'ok'); renderCash(); }
    catch (e) { toast(e.message, 'bad'); el.disabled = false; }
  },
  async cashAccept(el) { try { await Api.post(`/api/cash/handover/${el.dataset.id}/accept`, {}); toast('Confirmed — added to your cash', 'ok'); renderCash(); } catch (e) { toast(e.message, 'bad'); } },
  cashDiff(el) {
    const h = S.cash.incoming.find(x => x.id === el.dataset.id);
    openModal(`<div class="sheet" data-stop><div class="sheet-body stack"><h2>How much did you get?</h2><div class="muted">${esc(h.from.name)} says ${rupee(h.amount)}.</div>
      <label class="f"><span>Amount actually received (₹)</span><input type="number" id="cd-amt" max="${h.amount}" min="1" inputmode="decimal"></label>
      <label class="f"><span>Note</span><input type="text" id="cd-note" placeholder="e.g. ₹100 short"></label>
      <div class="row"><button class="btn" data-act="closeModal">Cancel</button><span class="spacer"></span><button class="btn primary" data-act="cashDiffSave" data-id="${h.id}">Confirm this amount</button></div></div></div>`);
    $('#cd-amt').focus();
  },
  async cashDiffSave(el) {
    try { const r = await Api.post(`/api/cash/handover/${el.dataset.id}/accept`, { amount: $('#cd-amt').value, note: $('#cd-note').value }); closeModal(); toast(r.short ? `Confirmed ${rupee(r.received)} — ₹${r.short} short stays with them` : 'Confirmed', 'ok'); renderCash(); }
    catch (e) { toast(e.message, 'bad'); }
  },
  cashReject(el) {
    openModal(`<div class="sheet" data-stop><div class="sheet-body stack"><h2>Cash not received</h2>
      <label class="f"><span>Reason *</span><input type="text" id="cr-note" placeholder="e.g. not given yet / wrong person"></label>
      <div class="row"><button class="btn" data-act="closeModal">Cancel</button><span class="spacer"></span><button class="btn danger" data-act="cashRejectSave" data-id="${el.dataset.id}">Mark not received</button></div></div></div>`);
    $('#cr-note').focus();
  },
  async cashRejectSave(el) { try { await Api.post(`/api/cash/handover/${el.dataset.id}/reject`, { note: $('#cr-note').value }); closeModal(); toast('Marked as not received — the cash stays with them'); renderCash(); } catch (e) { toast(e.message, 'bad'); } },
  async cashCancel(el) { if (!confirm('Cancel this handover?')) return; try { await Api.post(`/api/cash/handover/${el.dataset.id}/cancel`, {}); renderCash(); } catch (e) { toast(e.message, 'bad'); } },
  async cashDeposit() {
    const amt = +$('#dep-amt').value; if (!(amt > 0)) return toast('Enter the deposit amount', 'bad');
    try { await Api.post('/api/cash/deposit', { amount: amt, note: $('#dep-note').value }); toast('Bank deposit recorded', 'ok'); renderCash(); } catch (e) { toast(e.message, 'bad'); }
  },
  // ---- self-order screen ----
  kioskMode(el) { K.mode = el.dataset.m; K.step = 'menu'; renderKiosk(); },
  kioskModeSwitch() { K.mode = K.mode === 'dinein' ? 'pickup' : 'dinein'; renderKiosk(); },
  kioskStartOver() { kioskReset(); },
  kioskCat(el) { K.cat = el.dataset.c; renderKiosk(); },
  kioskPick(el) {
    const p = S.products.find(x => x.id === el.dataset.id);
    if (hasChoices(p)) openProduct(p.id, { onAdd: st => { addItem(K.cart, p.id, st); kioskStay(); } });
    else { addItem(K.cart, p.id, { variant: p.variants[0] && p.variants[0].name, qty: 1 }); kioskStay(); }
  },
  kioskQty(el) { const lines = K.cart; const i = +el.dataset.i; lines[i].qty += +el.dataset.d; if (lines[i].qty <= 0) lines.splice(i, 1); if (K.step === 'review') { K.name = ($('#k-name') || {}).value || K.name; K.table = ($('#k-table') || {}).value || K.table; } kioskStay(); },
  kioskReview() { K.step = 'review'; renderKiosk(); },
  kioskBack() { K.name = $('#k-name').value; K.table = ($('#k-table') || {}).value || ''; K.step = 'menu'; renderKiosk(); },
  kioskPay(el) { K.name = $('#k-name').value; K.table = ($('#k-table') || {}).value || ''; K.pay = el.dataset.v; renderKiosk(); },
  async kioskPlace(el) {
    K.name = $('#k-name').value.trim(); K.table = ($('#k-table') || {}).value || '';
    el.disabled = true;
    try {
      const r = await Api.post('/api/orders', { channel: 'kiosk', mode: K.mode, table: K.table, payment: K.pay, customer: { name: K.name },
        items: K.cart.map(i => ({ productId: i.productId, variant: i.variant, option2: i.option2, addons: i.addons, qty: i.qty, note: i.note })) });
      K.done = { id: r.id, number: r.number, total: r.total, payment: K.pay, mode: K.mode, table: K.table, name: K.name };
      K.step = 'done'; K.cart = []; $('#toasts').innerHTML = ''; S.products = await Api.get('/api/products'); renderKiosk();
    } catch (e) { toast(e.message, 'bad'); el.disabled = false; if (e.status === 409) { S.products = await Api.get('/api/products'); S.cfg = await Api.get('/api/config'); } }
  },
  kioskSecret() {
    // tap the logo 5 times quickly to leave the self-order screen (staff only)
    K.taps = (K.lastTap && Date.now() - K.lastTap < 1500) ? K.taps + 1 : 1; K.lastTap = Date.now();
    if (K.taps < 5) return;
    K.taps = 0;
    openModal(`<div class="sheet" data-stop><div class="sheet-body stack"><h2>Staff: leave self-order screen</h2>
      <label class="f"><span>Login name</span><input type="text" id="kx-u" autocapitalize="none"></label><label class="f"><span>Password / PIN</span><input type="password" id="kx-p"></label>
      <div class="row"><button class="btn" data-act="closeModal">Cancel</button><span class="spacer"></span><button class="btn primary" data-act="kioskExit">Exit</button></div></div></div>`);
  },
  async kioskExit() {
    try { const r = await Api.post('/api/login', { username: $('#kx-u').value, password: $('#kx-p').value }); ls.set('sk_token', r.token); ls.set('sk_user', r.user); S.me = r.user; closeModal(); go('#/admin/' + homeTab()); }
    catch (e) { toast(e.message, 'bad'); }
  },
  // ---- sales counter ----
  ctCat(el) { CT.cat = el.dataset.c; counterRedraw(); },
  ctPick(el) {
    const p = S.products.find(x => x.id === el.dataset.id);
    if (hasChoices(p)) { counterKeep(); openProduct(p.id, { onAdd: st => { addItem(CT.cart, p.id, st); counterRedraw(); } }); }
    else { addItem(CT.cart, p.id, { variant: p.variants[0] && p.variants[0].name, qty: 1 }); counterRedraw(); }
  },
  ctQty(el) { const i = +el.dataset.i; CT.cart[i].qty += +el.dataset.d; if (CT.cart[i].qty <= 0) CT.cart.splice(i, 1); counterRedraw(); },
  ctMode(el) { CT.mode = el.dataset.m; counterRedraw(); },
  ctPay(el) { CT.pay = el.dataset.v; counterRedraw(); },
  ctCash(el) { CT.cash = el.dataset.n; $('#ct-cash').value = CT.cash; $('#ct-change').innerHTML = changeText(counterTotals().total); },
  ctClear() { if (CT.cart.length && !confirm('Clear this bill?')) return; Object.assign(CT, { cart: [], table: '', name: '', phone: '', address: '', cash: '' }); renderCounter(); },
  ctPlace() { if (CT.pay === 'upi') return counterUpiModal(); counterPlace(CT.pay === 'cod'); },
  ctUpiDone() { closeModal(); counterPlace(true); },
  ctUpiLater() { closeModal(); counterPlace(false); },
  ctJump() { $('#bill').scrollIntoView({ behavior: 'smooth' }); },
  async ctPrint(el) { try { const o = await Api.get('/api/orders/' + el.dataset.id); closeModal(); printBill(o); } catch (e) { toast(e.message, 'bad'); } },
  closeModal(el, e) { if (!el.classList.contains('overlay') || e.target === el) closeModal(); }, // any close button, or a tap outside the sheet
  open(el) { openProduct(el.dataset.id); },
  quickAdd(el) {
    const p = S.products.find(x => x.id === el.dataset.id);
    const p0 = S.products.find(x => x.id === el.dataset.id);
    if (p0.stock != null && qtyInCart(p0.id) >= p0.stock) return toast(`Only ${p0.stock} left`, 'bad');
    addToCart(p.id, { variant: p.variants[0] && p.variants[0].name, qty: 1 }); refreshAfterCart(p.id);
  },
  inc(el) {
    const p = S.products.find(x => x.id === el.dataset.id);
    if (p && p.stock != null && qtyInCart(p.id) >= p.stock) return toast(`Only ${p.stock} left`, 'bad');
    const it = S.cart.find(i => i.productId === el.dataset.id); if (it) it.qty++; saveCart(); refreshAfterCart(el.dataset.id);
  },
  dec(el) { const i = S.cart.findIndex(i => i.productId === el.dataset.id); if (i >= 0) { S.cart[i].qty--; if (S.cart[i].qty <= 0) S.cart.splice(i, 1); } saveCart(); refreshAfterCart(el.dataset.id); },
  cartQty(el) { const i = +el.dataset.i; S.cart[i].qty += +el.dataset.d; if (S.cart[i].qty <= 0) S.cart.splice(i, 1); saveCart(); if (quick()) S.drawCheckout(); else renderCart(); },
  cat(el) { S.cat = el.dataset.c; renderStore(); },
  vegOnly() { S.vegOnly = !S.vegOnly; renderStore(); },
  async toCheckout() { S.cfg = await Api.get('/api/config'); if (!S.cfg.isOpen) { toast('Sorry, the store just closed.', 'bad'); return renderCart(); } go('#/checkout'); },
  mode(el) { S.mode = el.dataset.m; S.drawCheckout(); },
  placeOrder(el) { placeOrder(el); },
  async login() {
    try {
      const r = await Api.post('/api/login', { username: $('#l-user').value, password: $('#l-pw').value });
      ls.set('sk_token', r.token); ls.set('sk_user', r.user); ls.set('sk_last_user', r.user.username); S.me = r.user; S.ordersInit = false;
      go('#/admin/' + homeTab());
    } catch (e) { toast(e.message, 'bad'); }
  },
  demoLogin(el) {
    const u = el.dataset.u; $('#l-user').value = u;
    if (u === (Demo.env.db.users.find(x => x.role === 'admin') || {}).username) { $('#l-pw').focus(); return toast('Type the admin password you chose'); }
    $('#l-pw').value = '1234'; actions.login();
  },
  logout() { logout(); go('#/admin'); },
  refreshDeliveries() { renderDeliveries(); },
  simDrive() { Tracker.toggleSim(); },
  async riderStart(el) {
    el.disabled = true;
    try { await Api.patch('/api/orders/' + el.dataset.id, { status: 'out' }); toast('Delivery started — sharing your live location', 'ok'); await Tracker.sync(); renderDeliveries(); }
    catch (e) { toast(e.message, 'bad'); el.disabled = false; }
  },
  async riderDelivered(el) {
    const id = el.dataset.id;
    if (el.dataset.cod === '1' && !$('#cash-' + id).checked) return toast('Tick “I collected cash” first', 'bad');
    el.disabled = true;
    try {
      if (el.dataset.cod === '1') await Api.patch('/api/orders/' + id, { paid: true });
      await Api.patch('/api/orders/' + id, { status: 'delivered' });
      toast('Delivered 🎉', 'ok'); await Tracker.sync(); renderDeliveries();
    } catch (e) { toast(e.message, 'bad'); el.disabled = false; }
  },
  showLog(el) {
    const o = S.orders.find(x => x.id === el.dataset.id);
    openModal(`<div class="sheet" data-stop><div class="sheet-body"><div class="row"><h2 style="flex:1;margin:0">Order #${o.number} activity</h2><button class="icon-btn" data-act="closeModal">✕</button></div>${activityHtml(o)}</div></div>`);
  },
  editStaff(el) { staffForm(el.dataset.id ? S.staff.find(u => u.id === el.dataset.id) : null); },
  async saveStaff(el) {
    const id = el.dataset.id;
    const roleIn = $('input[name=u-role]:checked');
    const body = { name: $('#u-name').value.trim(), username: $('#u-user').value.trim(), phone: $('#u-phone').value.trim(), role: roleIn ? roleIn.value : undefined };
    const pw = $('#u-pw').value.trim(); if (pw || !id) body.password = pw;
    if (id && id === S.me.id) delete body.role;
    try { if (id) await Api.put('/api/users/' + id, body); else await Api.post('/api/users', body); closeModal(); toast('Saved', 'ok'); renderStaff(); }
    catch (e) { toast(e.message, 'bad'); }
  },
  async delStaff(el) { if (!confirm('Remove this staff member?')) return; try { await Api.del('/api/users/' + el.dataset.id); closeModal(); renderStaff(); } catch (e) { toast(e.message, 'bad'); } },
  async staffActive(el) { try { await Api.put('/api/users/' + el.dataset.id, { active: el.checked }); toast(el.checked ? 'Account switched on' : 'Account switched off — they are logged out'); } catch (e) { toast(e.message, 'bad'); el.checked = !el.checked; } },
  async useMyLocation(el) {
    el.disabled = true; el.textContent = 'Finding you…';
    if (Native) {
      window.__skLoc = (lat, lng, acc, err) => {
        if (lat == null) { el.disabled = false; el.textContent = '📍 Use my current location'; return toast(err || 'Could not get your location', 'bad'); }
        S.form = S.form || {}; S.form.geo = { lat, lng }; S.drawCheckout(); toast('Location added — the delivery boy will navigate straight to you', 'ok');
      };
      return Native.getLocation('__skLoc');
    }
    if (!navigator.geolocation) { el.disabled = false; return toast('Location not available on this device', 'bad'); }
    navigator.geolocation.getCurrentPosition(p => {
      S.form = S.form || {}; S.form.geo = { lat: p.coords.latitude, lng: p.coords.longitude };
      S.drawCheckout(); toast('Location added — the delivery boy will navigate straight to you', 'ok');
    }, err => { el.disabled = false; el.textContent = '📍 Use my current location'; toast(err.code === 1 ? 'Location permission was denied' : 'Could not get your location', 'bad'); }, { enableHighAccuracy: true, timeout: 15000 });
  },
  openGpsTest() { if (Native) Native.openGpsTest(); },
  changeStore() { if (Native) Native.changeStore(); },
  clearGeo() { S.form.geo = null; S.drawCheckout(); },
  ofilter(el) { S.orderFilter = el.dataset.f; renderAdminOrders(); },
  refreshOrders() { renderAdminOrders(); },
  askNotify() { Notification.requestPermission().then(() => route()); },
  async setStatus(el) { el.disabled = true; try { await Api.patch('/api/orders/' + el.dataset.id, { status: el.dataset.s }); renderAdminOrders(); } catch (e) { toast(e.message, 'bad'); el.disabled = false; } },
  async cancelOrder(el) { if (!confirm('Cancel this order?')) return; try { await Api.patch('/api/orders/' + el.dataset.id, { status: 'cancelled' }); renderAdminOrders(); } catch (e) { toast(e.message, 'bad'); } },
  async togglePaid(el) { const o = S.orders.find(x => x.id === el.dataset.id); try { await Api.patch('/api/orders/' + o.id, { paid: !o.paid }); renderAdminOrders(); } catch (e) { toast(e.message, 'bad'); } },
  printBill(el) { printBill(S.orders.find(x => x.id === el.dataset.id)); },
  async stockToggle(el) { const p = S.products.find(x => x.id === el.dataset.id); await Api.put('/api/products/' + p.id, Object.assign({}, p, { inStock: el.checked, stock: el.checked && p.stock === 0 ? null : p.stock })); toast(el.checked ? 'Back in stock' : 'Marked out of stock'); S.products = await Api.get('/api/products'); },
  addRow(el) { $('#' + el.dataset.t).insertAdjacentHTML('beforeend', rowHtml({}, el.dataset.p === '1', el.dataset.s === '1')); $(`#${el.dataset.t} .r:last-child .rn`).focus(); },
  delRow(el) { el.closest('.r').remove(); },
  sameSizes() {
    const s = prompt('Type sizes separated by commas', S.cfg.businessType === 'clothing' ? 'S, M, L, XL, XXL' : 'Small, Medium, Large');
    if (!s) return;
    const price = +$('#p-price').value || 0;
    s.split(',').map(x => x.trim()).filter(Boolean).forEach(n => $('#v-rows').insertAdjacentHTML('beforeend', rowHtml({ name: n, price }, true, true)));
  },
  rmImage() { S.editImage = ''; $('#img-pick').innerHTML = esc($('#p-emoji').value || '📷'); },
  saveProduct(el) { saveProduct(el); },
  async delProduct(el) { if (!confirm('Delete this item? This cannot be undone.')) return; await Api.del('/api/products/' + el.dataset.id); toast('Deleted'); go('#/admin/products'); },
  setColor(el) { S.pendingColor = el.dataset.c; applyTheme(el.dataset.c); $$('.swatch').forEach(s => s.classList.toggle('on', s === el)); },
  pickLogo() { $('#logo-file').click(); },
  async rmLogo() { await Api.put('/api/config', { logoImage: '' }); S.cfg = await Api.get('/api/config'); renderSettings(); },
  catAdd() { $('#cats').insertAdjacentHTML('beforeend', `<div class="cat-row"><input type="text" class="cat-ic" placeholder="🛍️" style="width:64px;flex:none"><input type="text" class="cat-in" placeholder="New category"></div>`); $('#cats .cat-row:last-child .cat-in').focus(); },
  catUp(el) { const r = el.closest('.cat-row'); if (r.previousElementSibling) r.parentNode.insertBefore(r, r.previousElementSibling); },
  catDel(el) { const r = el.closest('.cat-row'); const n = $('input', r).value; if (S.products.some(p => p.category === n) && !confirm(`Some items are in “${n}”. They'll show under “Other”. Remove anyway?`)) return; r.remove(); },
  saveSettings(el) { saveSettings(el); },
  async changePw() {
    try { const r = await Api.post('/api/password', { current: $('#pw-cur').value, next: $('#pw-new').value }); ls.set('sk_token', r.token); ls.set('sk_user', r.user); toast('Password changed', 'ok'); $('#pw-cur').value = $('#pw-new').value = ''; }
    catch (e) { toast(e.message, 'bad'); }
  },
  async exportData() {
    const data = await Api.get('/api/export');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }));
    a.download = `store-backup-${new Date().toISOString().slice(0, 10)}.json`; a.click();
  },
  async resetStore() {
    const pw = prompt('This deletes ALL products, orders and settings.\nType your admin password to confirm:');
    if (!pw) return;
    try { await Api.post('/api/reset', { password: pw }); logout(); S.cart = []; saveCart(); await loadStore(); go('#/'); }
    catch (e) { toast(e.message, 'bad'); }
  },
});

document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  // clicks on controls inside a product card shouldn't also open the card
  if (el.dataset.act === 'open' && e.target.closest('[data-stop], .add-btn, .stepper') && !e.target.closest('.add-btn[data-act=open], .q-add[data-act=open]')) return;
  if (el.classList.contains('overlay') && e.target.closest('[data-stop]')) return; // taps inside the sheet don't close it
  const fn = actions[el.dataset.act];
  if (!fn) return;
  if (el.tagName === 'A') e.preventDefault();
  if (el.type !== 'checkbox') e.preventDefault();
  e.stopPropagation();
  fn(el, e);
});

document.addEventListener('change', async e => {
  const sel = e.target.closest('select[data-assign]');
  if (!sel) return;
  try { await Api.patch('/api/orders/' + sel.dataset.assign, { assignTo: sel.value }); toast(sel.value ? `Assigned to ${sel.options[sel.selectedIndex].text.replace(/ \(.*/, '')}` : 'Delivery boy removed', 'ok'); renderAdminOrders(); }
  catch (err) { toast(err.message, 'bad'); renderAdminOrders(); }
});

document.addEventListener('pointerdown', () => { if (document.body.classList.contains('kiosk-mode')) kioskTouch(); }, true);

// ================= boot =================
(async function boot() {
  await Api.detect();
  if (Api.demo) document.body.insertAdjacentHTML('beforeend', '<div class="demo-flag">Demo mode · data stays in this browser</div>');
  try { await loadStore(); } catch (e) { app().innerHTML = `<div class="empty"><div class="big">⚠️</div>Could not reach the store server.<br>${esc(e.message)}</div>`; return; }
  route();
  if ('serviceWorker' in navigator && !Api.demo) navigator.serviceWorker.register('sw.js').catch(() => {});
  // refresh open/closed state and stock every few minutes on the storefront
  setInterval(async () => { if (!location.hash.startsWith('#/admin') && !location.hash.startsWith('#/checkout') && S.cfg.configured) { try { S.cfg = await Api.get('/api/config'); } catch {} } }, 180000);
})();
})();
