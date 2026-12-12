/* StoreKart core — store rules shared by the server (Node) and the browser demo.
   Users & roles, permissions, pricing, order workflow, activity log and rider location. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.StoreCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
'use strict';

// ---------------- roles ----------------
const ROLES = {
  admin:    { label: 'Admin',            emoji: '🛡️', about: 'Everything, including staff, settings and resetting the store' },
  owner:    { label: 'Store owner',      emoji: '👑', about: 'Everything except admin accounts and reset: sales, staff, settings, products, orders' },
  manager:  { label: 'Manager',          emoji: '🧑‍💼', about: 'Accepts or cancels orders, assigns delivery boys, manages products' },
  cashier:  { label: 'Cashier / Sales',  emoji: '🧾', about: 'Packs orders, marks them ready, takes payment, prints bills' },
  delivery: { label: 'Delivery boy',     emoji: '🛵', about: 'Sees only his deliveries, shares live location, marks delivered' },
};
const CAN = {
  settings: ['admin', 'owner'],
  staff:    ['admin', 'owner'],
  reports:  ['admin', 'owner'],
  export:   ['admin', 'owner'],
  reset:    ['admin'],
  products: ['admin', 'owner', 'manager'],
  viewOrders: ['admin', 'owner', 'manager', 'cashier'],
  accept:   ['admin', 'owner', 'manager'],   // accept, cancel, re-open
  assign:   ['admin', 'owner', 'manager'],   // choose delivery boy
  pack:     ['admin', 'owner', 'manager', 'cashier'], // packing / ready / hand over for pickup & dine-in
  payment:  ['admin', 'owner', 'manager', 'cashier'],
  offers:   ['admin', 'owner', 'manager'],   // coupons & automatic offers
};
// cash handover: who each role can give collected cash to (owner/admin receive; they record bank deposits)
const CASH_TO = {
  delivery: ['cashier', 'manager', 'owner', 'admin'],
  cashier:  ['manager', 'owner', 'admin'],
  manager:  ['owner', 'admin'],
};
const can = (user, perm) => !!user && (CAN[perm] || []).includes(user.role);

// ---------------- helpers ----------------
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const fail = (s, m) => { throw new HttpError(s, m); };
const str = (v, max = 500) => (v == null ? '' : String(v)).trim().slice(0, max);
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const money = v => Math.round(Math.max(0, num(v)) * 100) / 100;
const rs = n => Number.isInteger(+n) ? String(+n) : (+n).toFixed(2); // 325.9 -> "325.90"
const by = u => u ? { id: u.id, name: u.name, role: u.role } : null;
const who = u => u ? `${u.name} (${ROLES[u.role] ? ROLES[u.role].label : u.role})` : '';

function statusName(s, mode, bt) {
  if (s === 'new') return 'Order placed';
  if (s === 'accepted') return 'Order accepted';
  if (s === 'preparing') return bt === 'food' || bt === 'bakery' ? 'Being prepared' : 'Being packed';
  if (s === 'ready') return mode === 'pickup' ? 'Ready for pickup' : mode === 'dinein' ? 'Ready to serve' : 'Packed & ready';
  if (s === 'out') return 'Out for delivery';
  if (s === 'delivered') return mode === 'delivery' ? 'Delivered' : 'Completed';
  if (s === 'cancelled') return 'Cancelled';
  return s;
}
const flowFor = mode => mode === 'delivery' ? ['new', 'accepted', 'preparing', 'ready', 'out', 'delivered'] : ['new', 'accepted', 'preparing', 'ready', 'delivered'];

function distanceM(a, b) {
  const R = 6371000, r = x => x * Math.PI / 180;
  const dLat = r(b.lat - a.lat), dLng = r(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function storeIsOpen(cfg, now = new Date()) {
  if (!cfg || !cfg.acceptingOrders) return false;
  const h = cfg.hours;
  if (!h || !h.enabled) return true;
  let local = now;
  try { local = new Date(now.toLocaleString('en-US', { timeZone: cfg.timezone || 'Asia/Kolkata' })); } catch {}
  const mins = local.getHours() * 60 + local.getMinutes();
  const [oh, om] = (h.open || '00:00').split(':').map(Number);
  const [ch, cm] = (h.close || '23:59').split(':').map(Number);
  const o = oh * 60 + om, c = ch * 60 + cm;
  return o <= c ? mins >= o && mins <= c : mins >= o || mins <= c;
}

// ---------------- quick commerce (Blinkit / Instamart style) ----------------
// Switched on in Settings → Quick commerce. Delivery radius around the store, an ETA in minutes,
// express or scheduled delivery, a small-cart fee, coupons, wallet cashback and referrals.
const QUICK_DEFAULTS = {
  enabled: false,
  storeGeo: null,          // { lat, lng } of the shop — the radius and ETA are measured from here
  radiusKm: 3,             // only deliver this far (0 = no limit)
  baseMin: 10,             // packing + leaving the shop
  perKmMin: 3,             // riding time per km
  express: true,           // "Delivery in 14 minutes"
  scheduled: true,         // customer can pick a time slot instead
  smallCartBelow: 99,      // small cart fee below this item total (0 = never)
  smallCartFee: 15,
  autoAccept: true,        // confirm orders without waiting for the manager
  autoAssign: true,        // give each order to the next free delivery boy
  batch: 1,                // orders one delivery boy can carry together
  banners: [
    { emoji: '⚡', title: 'Groceries in minutes', sub: 'Fresh fruits, dairy & daily needs', color: '#0c8a3e', cat: '' },
    { emoji: '🥛', title: 'Morning essentials', sub: 'Milk, bread, eggs & more', color: '#1d4ed8', cat: 'Dairy & Bakery' },
    { emoji: '🍿', title: 'Snack time', sub: 'Chips, namkeen & cold drinks', color: '#c2410c', cat: 'Snacks' },
  ],
  catIcons: {},            // category → emoji or image url for the category tiles
  wallet: { enabled: true, cashbackPct: 2, maxUsePct: 50 },
  referral: { enabled: true, reward: 50, friendReward: 50 },
};
function quickCfg(cfg) {
  const q = (cfg && cfg.quick) || {};
  return Object.assign({}, QUICK_DEFAULTS, q, {
    wallet: Object.assign({}, QUICK_DEFAULTS.wallet, q.wallet),
    referral: Object.assign({}, QUICK_DEFAULTS.referral, q.referral),
    banners: Array.isArray(q.banners) ? q.banners : QUICK_DEFAULTS.banners,
    catIcons: Object.assign({}, q.catIcons),
  });
}
const quickOn = cfg => !!(cfg && cfg.quick && cfg.quick.enabled);
const phone10 = v => String(v || '').replace(/\D/g, '').slice(-10);

// "₹50 off on orders above ₹299" — shown to customers
function couponTitle(c) {
  const what = c.kind === 'pct' ? `${c.value}% off${c.maxOff ? ` up to ₹${rs(c.maxOff)}` : ''}` : c.kind === 'flat' ? `₹${rs(c.value)} off` : 'Free delivery';
  return c.title || `${what}${c.minOrder ? ` on orders above ₹${rs(c.minOrder)}` : ''}${c.firstOrder ? ' (first order)' : ''}`;
}
// ctx: { subtotal, mode, pastOrders, usedByMe }
function evalCoupon(c, ctx) {
  if (!c || c.active === false) return { ok: false, reason: 'This coupon is not valid.' };
  if (c.expires && new Date(c.expires + 'T23:59:59+05:30') < new Date()) return { ok: false, reason: 'This coupon has expired.' };
  if (c.maxUses && (c.uses || 0) >= c.maxUses) return { ok: false, reason: 'This coupon has been fully used.' };
  if (c.firstOrder && ctx.pastOrders > 0) return { ok: false, reason: `${c.code} is only for your first order.` };
  if (c.perUser && (ctx.usedByMe || 0) >= c.perUser) return { ok: false, reason: `You have already used ${c.code}.` };
  if (c.kind === 'freedel' && ctx.mode !== 'delivery') return { ok: false, reason: 'Free delivery coupons are for delivery orders.' };
  if (c.minOrder && ctx.subtotal < c.minOrder) return { ok: false, reason: `Add ₹${rs(money(c.minOrder - ctx.subtotal))} more to use ${c.code}.` };
  let off = 0;
  if (c.kind === 'pct') { off = money(ctx.subtotal * c.value / 100); if (c.maxOff) off = Math.min(off, c.maxOff); }
  else if (c.kind === 'flat') off = Math.min(money(c.value), ctx.subtotal);
  return { ok: true, code: c.code, title: couponTitle(c), off: money(off), freeDelivery: c.kind === 'freedel' };
}
// items in a combo pack: [{ p, qty }]
const comboParts = (p, products) => (p && p.combo || []).map(c => ({ p: products.find(x => x.id === c.productId), qty: c.qty })).filter(c => c.p);

// GST within the state: CGST and SGST are each (rate ÷ 2)% of the taxable value, rounded separately,
// so they are always the same. Total GST = CGST + SGST.
//   price includes GST:  taxable = amount ÷ (1 + rate%)   e.g. ₹104 @5% → CGST 2.48 + SGST 2.48, taxable 99.04
//   GST added on top:    taxable = amount
function gstParts(amount, rate, inclusive) {
  const base = inclusive ? amount * 100 / (100 + rate) : amount;
  const half = money(base * rate / 200);
  const gst = money(half * 2);
  return { cgst: half, sgst: half, gst, taxable: inclusive ? money(amount - gst) : money(amount) };
}

// Prices are always calculated from the product list, never trusted from the browser.
// opts: { discount: ₹ off the items (coupon + wallet), freeDelivery }
function priceCart(cfg, products, items, mode, strict, opts) {
  opts = opts || {};
  const lines = [];
  for (const it of Array.isArray(items) ? items.slice(0, 100) : []) {
    const p = products.find(x => x.id === it.productId);
    if (!p) { if (strict) fail(409, 'An item in your cart is no longer available. Please refresh.'); continue; }
    if (strict && !p.inStock) fail(409, `${p.name} is out of stock.`);
    const qty = Math.min(999, Math.max(1, Math.floor(num(it.qty, 1))));
    if (strict && p.stock != null && p.stock < qty) fail(409, `Only ${p.stock} of ${p.name} left.`);
    if (strict) for (const c of comboParts(p, products)) {
      if (!c.p.inStock || (c.p.stock != null && c.p.stock < c.qty * qty)) fail(409, `${p.name}: ${c.p.name} is out of stock.`);
    }
    let unit = p.price, variant = null;
    if (p.variants && p.variants.length) {
      const v = p.variants.find(v => v.name === it.variant) || p.variants[0];
      if (strict && v.inStock === false) fail(409, `${p.name} (${v.name}) is out of stock.`);
      variant = v.name; unit = v.price;
    }
    const opts2 = p.options2 || [];
    const option2 = opts2.includes(it.option2) ? it.option2 : (opts2[0] || null);
    const addons = (Array.isArray(it.addons) ? it.addons : []).map(n => (p.addons || []).find(a => a.name === n)).filter(Boolean).map(a => ({ name: a.name, price: a.price }));
    unit = money(unit + addons.reduce((s, a) => s + a.price, 0));
    const line = { productId: p.id, name: p.name, image: p.image || '', emoji: p.emoji || '', variant, option2, addons, unitPrice: unit, qty, total: money(unit * qty), note: str(it.note, 200), hsn: p.hsn || '' };
    if (p.combo && p.combo.length) line.combo = true;
    // GST per item: its own rate and "price includes GST" choice, or the store's default
    const t = (cfg && cfg.tax) || {};
    if (t.enabled) {
      line.gstRate = p.gstRate != null && p.gstRate !== '' ? num(p.gstRate) : num(t.rate);
      line.taxIncl = p.taxInclusive === true || p.taxInclusive === false ? p.taxInclusive : t.inclusive !== false;
    }
    lines.push(line);
  }
  const subtotal = money(lines.reduce((s, l) => s + l.total, 0));
  // coupon / wallet discount is shared out over the items, so GST is charged on the discounted price
  const want = Math.min(money(opts.discount), subtotal);
  let left = want;
  lines.forEach((l, i) => {
    if (want > 0) {
      const share = i === lines.length - 1 ? left : money(want * l.total / subtotal);
      l.disc = money(Math.min(share, l.total, left)); left = money(left - l.disc);
      l.net = money(l.total - l.disc);
    }
    if (l.gstRate != null) Object.assign(l, gstParts(l.net != null ? l.net : l.total, l.gstRate, l.taxIncl));
  });
  const discount = money(lines.reduce((s, l) => s + (l.disc || 0), 0));
  const d = (cfg && cfg.delivery) || {};
  let deliveryFee = 0;
  if (mode === 'delivery' && !opts.freeDelivery) deliveryFee = d.freeAbove && subtotal >= d.freeAbove ? 0 : money(d.fee);
  // packing charge only when switched on in Settings, and never for dine-in
  const packing = lines.length && cfg.packingEnabled && mode !== 'dinein' ? money(cfg.packingCharge || 0) : 0;
  // quick commerce: small cart fee on tiny delivery orders
  const q = quickCfg(cfg);
  const smallCart = !opts.noSmallCart && quickOn(cfg) && mode === 'delivery' && lines.length && q.smallCartBelow && subtotal < q.smallCartBelow ? money(q.smallCartFee) : 0;
  // GST on delivery and packing charges — already INCLUDED in the amounts set in Settings (the customer pays the same).
  // Delivery: 18% by default; packing: same as the food rate.
  const charges = [];
  const t = (cfg && cfg.tax) || {};
  if (t.enabled) {
    const chg = (kind, name, amount, rate, sac) => { if (amount > 0) charges.push(Object.assign({ kind, name, amount, gstRate: rate, taxIncl: true, sac: sac || '' }, gstParts(amount, rate, true))); };
    chg('delivery', 'Delivery charge', deliveryFee, t.deliveryRate != null && t.deliveryRate !== '' ? num(t.deliveryRate) : 18, t.deliverySac);
    chg('packing', 'Packing charge', packing, t.packingRate != null && t.packingRate !== '' ? num(t.packingRate) : num(t.rate), t.packingSac);
    chg('smallcart', 'Small cart fee', smallCart, t.deliveryRate != null && t.deliveryRate !== '' ? num(t.deliveryRate) : 18, t.deliverySac);
  }
  // tax = GST added on top of prices; taxIncluded = GST already inside prices (shown for information)
  const tax = money(lines.reduce((s, l) => s + (l.gst && !l.taxIncl ? l.gst : 0), 0));
  const taxIncluded = money(lines.concat(charges).reduce((s, l) => s + (l.gst && l.taxIncl ? l.gst : 0), 0));
  const byRate = {};
  for (const l of lines.concat(charges)) if (l.gstRate != null) {
    const r = byRate[l.gstRate] || (byRate[l.gstRate] = { rate: l.gstRate, taxable: 0, gst: 0, cgst: 0, sgst: 0 });
    r.taxable = money(r.taxable + l.taxable); r.cgst = money(r.cgst + l.cgst); r.sgst = money(r.sgst + l.sgst); r.gst = money(r.cgst + r.sgst);
  }
  // within the state: GST is split half CGST, half SGST
  const taxBreakup = Object.values(byRate).sort((a, b) => a.rate - b.rate);
  return { lines, charges, subtotal, discount, deliveryFee, packing, smallCart, tax, taxIncluded, taxBreakup, total: money(subtotal - discount + deliveryFee + packing + smallCart + tax) };
}

// ---------------- the store ----------------
// env: { db, save(), hash(pw, salt?) -> {salt, hash}, id(), makeToken(user), saveUpload(dataUrl) -> url, emit(event, data) }
function createCore(env) {
  const db = () => env.db;
  const nowIso = () => new Date().toISOString();

  const cleanLink = l => l && str(l.item, 120) ? { item: str(l.item, 120), factor: num(l.factor, 1) > 0 ? Math.round(num(l.factor, 1) * 1000) / 1000 : 1 } : null;
  function cleanProduct(p, existing = {}) {
    return {
      id: existing.id || env.id(),
      name: str(p.name, 120) || 'Untitled item',
      description: str(p.description, 2000),
      category: str(p.category, 60),
      price: money(p.price),
      mrp: p.mrp ? money(p.mrp) : null,
      unit: str(p.unit, 30),
      image: str(p.image, 2000000),
      emoji: str(p.emoji, 8),
      inStock: p.inStock !== false,
      stock: p.stock === '' || p.stock == null ? null : Math.max(0, Math.floor(num(p.stock))),
      featured: !!p.featured,
      veg: p.veg === true ? true : p.veg === false ? false : null,
      variants: Array.isArray(p.variants) ? p.variants.slice(0, 30).map(v => ({ name: str(v.name, 40), price: money(v.price), inStock: v.inStock !== false, link: cleanLink(v.link), barcode: str(v.barcode, 40).replace(/\s/g, '') })).filter(v => v.name) : [],
      barcode: str(p.barcode, 40).replace(/\s/g, ''),   // for scanning while packing
      combo: Array.isArray(p.combo) ? p.combo.slice(0, 12).map(c => ({ productId: str(c.productId, 40), qty: Math.max(1, Math.floor(num(c.qty, 1))) })).filter(c => c.productId && c.productId !== existing.id) : [],
      link: cleanLink(p.link), // Dukaan item this product is (when the two apps are linked)
      options2: Array.isArray(p.options2) ? p.options2.map(o => str(o, 40)).filter(Boolean).slice(0, 30) : [],
      addons: Array.isArray(p.addons) ? p.addons.slice(0, 30).map(a => ({ name: str(a.name, 40), price: money(a.price) })).filter(a => a.name) : [],
      gstRate: p.gstRate === '' || p.gstRate == null ? null : Math.min(40, Math.max(0, num(p.gstRate))), // null = store default
      hsn: str(p.hsn, 12).replace(/[^\dA-Za-z]/g, ''),
      taxInclusive: p.taxInclusive === true || p.taxInclusive === false ? p.taxInclusive : null,  // null = store default
      sort: num(p.sort, existing.sort || 0),
      createdAt: existing.createdAt || nowIso(),
    };
  }

  const publicUser = u => u && ({ id: u.id, name: u.name, username: u.username, phone: u.phone || '', role: u.role, active: u.active !== false, createdAt: u.createdAt, fromDukaan: !!u.ext, onDuty: u.onDuty !== false });

  // ---------- stock (combo packs take stock from the items inside them) ----------
  function stockItems(l) {
    const P = db().products, p = P.find(x => x.id === l.productId);
    if (!p) return [];
    const parts = comboParts(p, P);
    return parts.length ? parts.map(c => ({ p: c.p, qty: c.qty * l.qty })) : [{ p, qty: l.qty }];
  }
  function takeStock(lines) { for (const l of lines) for (const { p, qty } of stockItems(l)) if (p.stock != null) { p.stock = Math.max(0, p.stock - qty); if (!p.stock) p.inStock = false; } }
  function giveStock(lines) { for (const l of lines) for (const { p, qty } of stockItems(l)) if (p.stock != null) { p.stock += qty; p.inStock = true; } }

  // ---------- customer accounts (phone + PIN): wallet, referral, saved addresses ----------
  const custs = () => (db().customers = db().customers || []);
  const custById = id => custs().find(c => c.id === id);
  const publicCust = c => c && ({ id: c.id, phone: c.phone, name: c.name, wallet: money(c.wallet), ledger: (c.ledger || []).slice(0, 50), addresses: c.addresses || [], refCode: c.refCode, referred: !!c.referredBy, createdAt: c.createdAt });
  function credit(c, amount, text, orderId) {
    c.wallet = money(num(c.wallet) + amount);
    c.ledger = c.ledger || []; c.ledger.unshift({ at: nowIso(), amount: money(Math.abs(amount)) * Math.sign(amount), text, orderId: orderId || null });
    if (c.ledger.length > 200) c.ledger.length = 200;
  }
  function cleanAddress(a) {
    let geo = null;
    if (a.geo && Math.abs(num(a.geo.lat, 999)) <= 90 && Math.abs(num(a.geo.lng, 999)) <= 180) geo = { lat: num(a.geo.lat), lng: num(a.geo.lng) };
    return { id: str(a.id, 20) || env.id(), label: str(a.label, 20) || 'Home', address: str(a.address, 500), landmark: str(a.landmark, 120), pincode: str(a.pincode, 10), geo };
  }

  // ---------- quick commerce ----------
  const isRider = u => u.role === 'delivery' && u.active !== false;
  const onDuty = u => isRider(u) && u.onDuty !== false;
  // a busy shop: more waiting orders than delivery boys adds a few minutes
  function extraMinutes() {
    const D = db(), riders = D.users.filter(onDuty).length || 1;
    const waiting = D.orders.filter(o => o.mode === 'delivery' && ['new', 'accepted', 'preparing', 'ready'].includes(o.status)).length;
    return Math.max(0, Math.ceil((waiting - riders) / riders)) * 5;
  }
  function serviceFor(geo) {
    const q = quickCfg(db().config), extra = extraMinutes();
    if (!q.storeGeo) return { ok: true, etaMin: q.baseMin + extra, distanceKm: null };
    if (!geo) return { ok: false, needGeo: true, reason: 'Please share your location so we can check delivery to you.' };
    const km = Math.round(distanceM(q.storeGeo, geo) / 100) / 10;
    if (q.radiusKm && km > q.radiusKm) return { ok: false, distanceKm: km, reason: `Sorry, we deliver only within ${q.radiusKm} km of the store — you are ${km} km away. You can still pick up from the store.` };
    return { ok: true, distanceKm: km, etaMin: Math.round(q.baseMin + km * q.perKmMin + extra) };
  }
  const cleanGeo = g => g && Math.abs(num(g.lat, 999)) <= 90 && Math.abs(num(g.lng, 999)) <= 180 ? { lat: num(g.lat), lng: num(g.lng) } : null;

  // full price for a cart: items, best/typed coupon, wallet, delivery check — used by the checkout and by placing the order
  function quote(b, cust, strict) {
    const D = db(), cfg = D.config, q = quickCfg(cfg), mode = b.mode;
    const base = priceCart(cfg, D.products, b.items, mode, strict);
    const phone = cust ? cust.phone : phone10((b.customer || {}).phone || b.phone);
    const past = phone ? D.orders.filter(o => o.status !== 'cancelled' && phone10(o.customer.phone) === phone) : [];
    const ctx = c => ({ subtotal: base.subtotal, mode, pastOrders: past.length, usedByMe: past.filter(o => o.coupon && o.coupon.code === c.code).length });
    const coupons = D.coupons || [];
    let coupon = null, couponMsg = '';
    const worth = r => r.off + (r.freeDelivery ? base.deliveryFee : 0);
    const code = str(b.coupon, 30).toUpperCase();
    if (code) {
      const c = coupons.find(x => x.code === code);
      const r = c ? evalCoupon(c, ctx(c)) : { ok: false, reason: `“${code}” is not a valid coupon.` };
      if (r.ok) coupon = r; else couponMsg = r.reason;
    } else {
      for (const c of coupons.filter(x => x.auto)) { const r = evalCoupon(c, ctx(c)); if (r.ok && worth(r) > 0 && (!coupon || worth(r) > worth(coupon))) coupon = Object.assign(r, { auto: true }); }
    }
    const balance = cust ? money(cust.wallet) : 0;
    let walletUse = 0;
    if (quickOn(cfg) && q.wallet.enabled && cust && b.useWallet && balance > 0) walletUse = money(Math.max(0, Math.min(balance, Math.floor((base.subtotal - (coupon ? coupon.off : 0)) * q.wallet.maxUsePct / 100))));
    const priced = coupon || walletUse ? priceCart(cfg, D.products, b.items, mode, false, { discount: (coupon ? coupon.off : 0) + walletUse, freeDelivery: !!(coupon && coupon.freeDelivery) }) : base;
    const service = quickOn(cfg) && mode === 'delivery' ? serviceFor(cleanGeo((b.customer || {}).geo || b.geo)) : null;
    return { priced, coupon, couponMsg, walletUse, walletBalance: balance, service };
  }

  // give waiting delivery orders to free delivery boys: fewest orders first, then whoever has waited longest
  function assignPending() {
    const D = db(), cfg = D.config;
    if (!quickOn(cfg) || !quickCfg(cfg).autoAssign) return;
    const maxPer = Math.max(1, Math.floor(num(quickCfg(cfg).batch, 1)));
    const riders = D.users.filter(onDuty);
    if (!riders.length) return;
    const mine = r => D.orders.filter(x => x.assignedTo && x.assignedTo.id === r.id && !['delivered', 'cancelled'].includes(x.status));
    const lastDone = r => D.orders.reduce((t, x) => x.assignedTo && x.assignedTo.id === r.id && x.status === 'delivered' ? Math.max(t, Date.parse(x.updatedAt)) : t, 0);
    const waiting = D.orders.filter(o => o.mode === 'delivery' && !o.assignedTo && ['accepted', 'preparing', 'ready'].includes(o.status)).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
    for (const o of waiting) {
      const free = riders.filter(r => { const m = mine(r); return m.length < maxPer && !m.some(x => x.status === 'out'); })
        .sort((a, b) => mine(a).length - mine(b).length || lastDone(a) - lastDone(b));
      if (!free.length) break;
      const r = free[0];
      o.assignedTo = { id: r.id, name: r.name, phone: r.phone || '' };
      o.rider = null; o.trail = []; o.sharing = false;
      log(o, null, { text: `${r.name} will deliver your order (assigned automatically)`, pub: `${r.name} will deliver your order` });
      env.emit('assigned', { id: o.id, number: o.number, riderId: r.id });
    }
  }

  // cashback and referral rewards go into the wallet once an order is delivered
  function rewards(o) {
    const cfg = db().config;
    if (!quickOn(cfg) || !o.customerId || o.rewarded) return;
    const c = custById(o.customerId); if (!c) return;
    const q = quickCfg(cfg);
    o.rewarded = true;
    if (q.wallet.enabled && q.wallet.cashbackPct > 0) {
      const cb = Math.floor((o.subtotal - (o.discount || 0)) * q.wallet.cashbackPct / 100);
      if (cb > 0) { credit(c, cb, `${q.wallet.cashbackPct}% cashback on order #${o.number}`, o.id); o.cashback = cb; }
    }
    if (q.referral.enabled && c.referredBy && !c.refDone) {
      c.refDone = true;
      const r = custById(c.referredBy);
      if (r && q.referral.reward > 0) credit(r, q.referral.reward, `Referral reward — ${c.name} got their first order`);
      if (q.referral.friendReward > 0) credit(c, q.referral.friendReward, 'Reward for joining with a friend’s code');
    }
  }

  function cleanCoupon(b, ex = {}) {
    const code = str(b.code, 20).toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length < 3) fail(400, 'Coupon code needs at least 3 letters or numbers.');
    if ((db().coupons || []).some(c => c.code === code && c.id !== ex.id)) fail(409, `Coupon ${code} already exists.`);
    const kind = ['pct', 'flat', 'freedel'].includes(b.kind) ? b.kind : 'flat';
    const value = kind === 'freedel' ? 0 : money(b.value);
    if (kind !== 'freedel' && !(value > 0)) fail(400, 'Enter how much the coupon takes off.');
    if (kind === 'pct' && value > 90) fail(400, 'A percentage coupon can be at most 90%.');
    return {
      id: ex.id || env.id(), code, kind, value, title: str(b.title, 80),
      maxOff: kind === 'pct' ? money(b.maxOff) : 0, minOrder: money(b.minOrder),
      firstOrder: !!b.firstOrder, perUser: Math.max(0, Math.floor(num(b.perUser))), maxUses: Math.max(0, Math.floor(num(b.maxUses))),
      expires: /^\d{4}-\d{2}-\d{2}$/.test(b.expires || '') ? b.expires : '',
      auto: !!b.auto, visible: b.visible !== false, active: b.active !== false,
      uses: ex.uses || 0, createdAt: ex.createdAt || nowIso(),
    };
  }
  const offerOpen = c => c.active !== false && !(c.expires && new Date(c.expires + 'T23:59:59+05:30') < new Date()) && !(c.maxUses && (c.uses || 0) >= c.maxUses);

  // keep the original prices when an item is taken out of an order while packing
  function repriceOrder(o, lines) {
    const fake = lines.map((l, k) => ({ id: 'L' + k, name: l.name, price: l.unitPrice, variants: [], options2: [], addons: [], inStock: true, stock: null, hsn: l.hsn, image: l.image, emoji: l.emoji, gstRate: l.gstRate, taxInclusive: l.taxIncl }));
    const pr = priceCart(db().config, fake, lines.map((l, k) => ({ productId: 'L' + k, qty: l.qty, note: l.note })), o.mode, false, { discount: o.discount || 0, freeDelivery: !!(o.coupon && o.coupon.freeDelivery), noSmallCart: !o.smallCart });
    pr.lines.forEach((nl, k) => { const ol = lines[k]; Object.assign(nl, { productId: ol.productId, variant: ol.variant, option2: ol.option2, addons: ol.addons, combo: ol.combo }); if (!ol.combo) delete nl.combo; });
    return pr;
  }

  function makeUser(b, existing) {
    const u = existing || { id: env.id(), createdAt: nowIso(), active: true };
    if (b.name != null) u.name = str(b.name, 60) || u.name;
    if (b.username != null) {
      const un = str(b.username, 40).toLowerCase().replace(/\s+/g, '');
      if (!/^[a-z0-9._@-]{3,40}$/.test(un)) fail(400, 'Login name must be 3+ letters/numbers (no spaces).');
      if (db().users.some(x => x.username === un && x.id !== u.id)) fail(409, `Login name “${un}” is already taken.`);
      u.username = un;
    }
    if (b.phone != null) u.phone = str(b.phone, 20);
    if (b.role != null) { if (!ROLES[b.role]) fail(400, 'Unknown role.'); u.role = b.role; }
    if (b.active != null) u.active = !!b.active;
    if (b.password) {
      if (String(b.password).length < 4) fail(400, 'Password / PIN must be at least 4 characters.');
      Object.assign(u, env.hash(String(b.password)));
    }
    if (!u.name || !u.username || !u.role || !u.hash) fail(400, 'Name, login name, role and password are required.');
    return u;
  }

  function checkPw(u, pw) { return !!u && !!u.salt && env.hash(String(pw || ''), u.salt).hash === u.hash; }

  // older orders saved before `pub` existed: strip "— by Rahul (Manager)" and similar
  const customerText = t => String(t || '')
    .replace(/\s*—\s*by .+$/, '')
    .replace(/\s*\((assigned )?by [^)]*\)/, '')
    .replace(/ at the counter by .+$/, ' at the counter')
    .replace(/^Delivery boy removed by .+$/, 'Delivery partner changed')
    .replace(/^Order taken at the counter$/, 'Order placed at the counter');

  // what a customer is allowed to see about an order
  function publicOrder(o) {
    const { adminNote, dk, ...rest } = o;
    return Object.assign({}, rest, {
      history: o.history.filter(h => !h.staffOnly).map(h => ({ status: h.status, at: h.at, text: h.pub || customerText(h.text) })),
      assignedTo: o.assignedTo ? { name: o.assignedTo.name, phone: o.assignedTo.phone } : null,
      trail: (o.trail || []).slice(-150),
    });
  }

  function log(o, user, entry) {
    o.history.push(Object.assign({ at: nowIso(), by: by(user) }, entry));
    o.updatedAt = nowIso();
  }

  const isRiderOf = (u, o) => !!u && u.role === 'delivery' && o.assignedTo && o.assignedTo.id === u.id;

  function setStatus(o, user, s) {
    const allowed = ['new', 'accepted', 'preparing', 'ready', 'out', 'delivered', 'cancelled'];
    if (!allowed.includes(s)) fail(400, 'Unknown status');
    if (s === o.status) return;
    const final = ['delivered', 'cancelled'].includes(o.status);
    if (final && !can(user, 'accept')) fail(403, 'This order is already closed.');
    let ok = false;
    if (s === 'accepted' || s === 'cancelled' || s === 'new') ok = can(user, 'accept');
    else if (s === 'preparing' || s === 'ready') ok = can(user, 'pack');
    else if (s === 'out') ok = o.mode === 'delivery' && (isRiderOf(user, o) || can(user, 'accept'));
    else if (s === 'delivered') ok = o.mode === 'delivery' ? isRiderOf(user, o) || can(user, 'accept') : can(user, 'pack');
    if (!ok) fail(403, `Your role (${ROLES[user.role].label}) can't do that.`);
    if (s === 'out' && o.mode !== 'delivery') fail(400, 'Only delivery orders go out for delivery.');
    if (s === 'cancelled') {
      giveStock(o.lines);
      // wallet money and the coupon go back to the customer
      if (!o.refunded) {
        o.refunded = true;
        const c = o.customerId && custById(o.customerId);
        if (c && o.walletUsed) credit(c, o.walletUsed, `Refund for cancelled order #${o.number}`, o.id);
        const cp = o.coupon && (db().coupons || []).find(x => x.code === o.coupon.code);
        if (cp && cp.uses) cp.uses--;
      }
    }
    o.status = s;
    const bt = db().config.businessType;
    let text = `${statusName(s, o.mode, bt)} — by ${who(user)}`, pub = statusName(s, o.mode, bt);
    if (s === 'out' && o.assignedTo) text = pub = `Out for delivery with ${o.assignedTo.name}`;
    if (s === 'delivered' && o.mode === 'delivery') { text = `Delivered by ${o.assignedTo ? o.assignedTo.name : who(user)}`; pub = o.assignedTo ? `Delivered by ${o.assignedTo.name}` : 'Delivered'; }
    if (s === 'delivered' && o.promiseAt) { const mins = Math.max(1, Math.round((Date.now() - Date.parse(o.createdAt)) / 60000)); o.tookMin = mins; if (o.mode === 'delivery') pub += ` in ${mins} min`; }
    log(o, user, { status: s, text, pub });
    if (s === 'delivered' || s === 'cancelled') o.sharing = false;
    if (s === 'delivered') rewards(o);
    if (['accepted', 'delivered', 'cancelled'].includes(s)) assignPending();
  }

  function handle(req) {
    const m = req.method, p = req.path, b = req.body || {};
    const D = db();
    const user = req.userId ? D.users.find(u => u.id === req.userId && u.active !== false) || null : null;
    const cust = req.custId ? custById(req.custId) || null : null;   // shopper signed in with phone + PIN
    const needCust = () => { if (!cust) fail(401, 'Please log in with your mobile number.'); };
    D.coupons = D.coupons || [];
    const need = perm => { if (!user) fail(401, 'Please log in again.'); if (perm && !can(user, perm)) fail(403, `Your role (${ROLES[user.role].label}) can't do that.`); };
    let mm;

    if (p === '/api/health') return { ok: true };
    if (p === '/api/config' && m === 'GET') return D.config ? Object.assign({ configured: true, isOpen: storeIsOpen(D.config) }, D.config) : { configured: false, isOpen: false };

    if (p === '/api/setup' && m === 'POST') {
      if (D.config) fail(409, 'Store is already set up.');
      if (!b.password || String(b.password).length < 6) fail(400, 'Choose an admin password of at least 6 characters.');
      const admin = makeUser({ name: b.adminName || 'Admin', username: b.username || 'admin', phone: (b.config || {}).phone, role: 'admin', password: b.password });
      D.users = [admin];
      D.config = Object.assign({ acceptingOrders: true, timezone: 'Asia/Kolkata', currency: '₹' }, b.config || {});
      D.products = (Array.isArray(b.products) ? b.products : []).map(x => cleanProduct(x));
      D.coupons = []; D.customers = [];
      for (const c of Array.isArray(b.coupons) ? b.coupons : []) D.coupons.push(cleanCoupon(c));
      env.save(true);
      return { token: env.makeToken(admin), user: publicUser(admin) };
    }

    if (p === '/api/login' && m === 'POST') {
      const u = D.users.find(x => x.username === str(b.username, 40).toLowerCase().replace(/\s+/g, ''));
      if (!u || !checkPw(u, b.password)) fail(401, 'Wrong login name or password.');
      if (u.active === false) fail(403, 'This account is switched off. Ask the store owner.');
      return { token: env.makeToken(u), user: publicUser(u) };
    }
    if (p === '/api/me' && m === 'GET') { need(); return publicUser(user); }
    if (p === '/api/password' && m === 'POST') {
      need();
      if (!checkPw(user, b.current)) fail(401, 'Current password is wrong.');
      if (!b.next || String(b.next).length < 4) fail(400, 'New password must be at least 4 characters.');
      Object.assign(user, env.hash(String(b.next))); env.save(true);
      return { token: env.makeToken(user), user: publicUser(user) };
    }

    // ----- staff -----
    if (p === '/api/users' && m === 'GET') {
      need();
      if (can(user, 'staff')) return D.users.map(publicUser);
      if (can(user, 'assign')) return D.users.filter(u => u.role === 'delivery' || u.id === user.id).map(publicUser);
      fail(403, 'Not allowed');
    }
    if (p === '/api/users' && m === 'POST') {
      need('staff');
      if (b.role === 'admin' && user.role !== 'admin') fail(403, 'Only an admin can create admin accounts.');
      const u = makeUser(b); D.users.push(u); env.save();
      return publicUser(u);
    }
    if ((mm = p.match(/^\/api\/users\/([\w-]+)$/))) {
      need('staff');
      const u = D.users.find(x => x.id === mm[1]); if (!u) fail(404, 'Staff member not found');
      if (u.role === 'admin' && user.role !== 'admin') fail(403, 'Only an admin can change admin accounts.');
      if (b.role === 'admin' && user.role !== 'admin') fail(403, 'Only an admin can give admin access.');
      const admins = D.users.filter(x => x.role === 'admin' && x.active !== false);
      if (m === 'DELETE') {
        if (u.id === user.id) fail(400, "You can't remove your own account.");
        if (u.role === 'admin' && admins.length <= 1) fail(400, 'Keep at least one admin.');
        D.users.splice(D.users.indexOf(u), 1); env.save();
        return { ok: true };
      }
      if (m === 'PUT') {
        if (u.id === user.id && (b.active === false || (b.role && b.role !== u.role))) fail(400, "You can't switch off or change the role of your own account.");
        if (u.role === 'admin' && admins.length <= 1 && ((b.role && b.role !== 'admin') || b.active === false)) fail(400, 'Keep at least one admin.');
        const copy = Object.assign({}, u);
        makeUser(b, copy);
        Object.assign(u, copy); env.save();
        return publicUser(u);
      }
    }

    // ----- settings -----
    if (p === '/api/config' && m === 'PUT') {
      need('settings');
      const nb = Object.assign({}, b); delete nb.configured; delete nb.isOpen;
      D.config = Object.assign({}, D.config, nb); env.save();
      return D.config;
    }
    if (p === '/api/accepting' && m === 'POST') { // quick open / pause switch for managers too
      need('accept'); D.config.acceptingOrders = !!b.on; env.save(); return { ok: true };
    }
    if (p === '/api/reset' && m === 'POST') {
      need('reset');
      if (!checkPw(user, b.password)) fail(401, 'Wrong password.');
      D.config = null; D.users = []; D.products = []; D.orders = []; D.handovers = []; D.orderSeq = 1000; D.coupons = []; D.customers = [];
      env.save(true); return { ok: true };
    }
    if (p === '/api/export' && m === 'GET') {
      need('export');
      return { config: D.config, products: D.products, orders: D.orders, handovers: D.handovers || [], users: D.users.map(publicUser), coupons: D.coupons, customers: custs().map(c => Object.assign(publicCust(c), { ledger: c.ledger || [] })), exportedAt: nowIso() };
    }

    // ----- quick commerce: delivery check, price quote, offers -----
    if (p === '/api/serviceable' && m === 'POST') {
      if (!D.config) fail(400, 'Store is not set up yet.');
      if (!quickOn(D.config)) return { ok: true, etaMin: null };
      return serviceFor(cleanGeo(b.geo));
    }
    if (p === '/api/quote' && m === 'POST') {
      if (!D.config) fail(400, 'Store is not set up yet.');
      const r = quote(b, cust, false);
      return Object.assign({}, r.priced, { coupon: r.coupon, couponMsg: r.couponMsg, walletUse: r.walletUse, walletBalance: r.walletBalance, service: r.service });
    }
    if (p === '/api/offers' && m === 'GET') {
      return D.coupons.filter(c => c.visible && offerOpen(c)).map(c => ({ code: c.code, title: couponTitle(c), kind: c.kind, value: c.value, maxOff: c.maxOff, minOrder: c.minOrder, firstOrder: c.firstOrder, auto: c.auto, expires: c.expires }));
    }
    if (p === '/api/coupons' && m === 'GET') { need('offers'); return D.coupons; }
    if (p === '/api/coupons' && m === 'POST') { need('offers'); const c = cleanCoupon(b); D.coupons.unshift(c); env.save(); return c; }
    if ((mm = p.match(/^\/api\/coupons\/([\w-]+)$/))) {
      need('offers');
      const i = D.coupons.findIndex(x => x.id === mm[1]); if (i < 0) fail(404, 'Coupon not found');
      if (m === 'PUT') { D.coupons[i] = cleanCoupon(Object.assign({}, D.coupons[i], b), D.coupons[i]); env.save(); return D.coupons[i]; }
      if (m === 'DELETE') { D.coupons.splice(i, 1); env.save(); return { ok: true }; }
    }

    // ----- shopper accounts -----
    if (p === '/api/customer/register' && m === 'POST') {
      const phone = phone10(b.phone), name = str(b.name, 60), pin = String(b.pin || '');
      if (phone.length !== 10) fail(400, 'Enter your 10-digit mobile number.');
      if (!name) fail(400, 'Please enter your name.');
      if (!/^\d{4,6}$/.test(pin)) fail(400, 'Choose a 4 to 6 digit PIN.');
      if (custs().some(c => c.phone === phone)) fail(409, 'This number already has an account — please log in.');
      let referredBy = null;
      const ref = str(b.ref, 20).toUpperCase();
      if (ref) { const r = custs().find(c => c.refCode === ref); if (!r) fail(400, `Referral code “${ref}” not found.`); referredBy = r.id; }
      let refCode;
      do { refCode = (name.toUpperCase().replace(/[^A-Z]/g, '') + 'XXXX').slice(0, 4) + Math.floor(100 + Math.random() * 900); } while (custs().some(c => c.refCode === refCode));
      const c = Object.assign({ id: env.id(), phone, name, wallet: 0, ledger: [], addresses: [], refCode, referredBy, createdAt: nowIso() }, env.hash(pin));
      custs().push(c); env.save();
      return { token: env.makeCustToken(c), customer: publicCust(c) };
    }
    if (p === '/api/customer/login' && m === 'POST') {
      const c = custs().find(x => x.phone === phone10(b.phone));
      if (!c || !checkPw(c, b.pin)) fail(401, 'Wrong mobile number or PIN.');
      return { token: env.makeCustToken(c), customer: publicCust(c) };
    }
    if (p === '/api/customer/me' && m === 'GET') {
      needCust();
      const orders = D.orders.filter(o => o.customerId === cust.id).slice(0, 60).map(o => ({ id: o.id, number: o.number, total: o.total, status: o.status, mode: o.mode, createdAt: o.createdAt, count: o.lines.reduce((s, l) => s + l.qty, 0), productIds: o.lines.map(l => l.productId) }));
      return Object.assign(publicCust(cust), { orders });
    }
    if (p === '/api/customer/me' && m === 'PUT') {
      needCust();
      if (b.name != null) cust.name = str(b.name, 60) || cust.name;
      if (Array.isArray(b.addresses)) cust.addresses = b.addresses.slice(0, 10).map(cleanAddress).filter(a => a.address || a.geo);
      env.save(); return publicCust(cust);
    }
    if (p === '/api/customer/pin' && m === 'POST') {
      needCust();
      if (!checkPw(cust, b.current)) fail(401, 'Current PIN is wrong.');
      if (!/^\d{4,6}$/.test(String(b.next || ''))) fail(400, 'Choose a 4 to 6 digit PIN.');
      Object.assign(cust, env.hash(String(b.next))); env.save(true);
      return { token: env.makeCustToken(cust), customer: publicCust(cust) };
    }
    if (p === '/api/customers' && m === 'GET') {
      need('reports');
      return custs().map(c => { const os = D.orders.filter(o => o.customerId === c.id && o.status !== 'cancelled'); return Object.assign(publicCust(c), { ledger: undefined, orders: os.length, spent: money(os.reduce((s, o) => s + o.total, 0)), referredBy: c.referredBy ? (custById(c.referredBy) || {}).name || '' : '' }); });
    }
    if ((mm = p.match(/^\/api\/customers\/([\w-]+)\/wallet$/)) && m === 'POST') {
      need('settings');
      const c = custById(mm[1]); if (!c) fail(404, 'Customer not found');
      const amt = money(Math.abs(num(b.amount))) * (num(b.amount) < 0 ? -1 : 1);
      if (!amt) fail(400, 'Enter an amount (use minus to take money out).');
      if (c.wallet + amt < 0) fail(400, `Wallet has only ₹${rs(c.wallet)}.`);
      credit(c, amt, str(b.note, 100) || (amt > 0 ? `Added by ${user.name}` : `Taken out by ${user.name}`)); env.save();
      return publicCust(c);
    }

    // ----- delivery boy: on duty / off duty (only on-duty riders get orders automatically) -----
    if (p === '/api/duty' && m === 'POST') {
      need();
      let u = user;
      if (b.userId && b.userId !== user.id) { need('assign'); u = D.users.find(x => x.id === b.userId && x.role === 'delivery'); if (!u) fail(404, 'Delivery boy not found'); }
      else if (user.role !== 'delivery') fail(400, 'Only delivery boys go on duty.');
      u.onDuty = !!b.on;
      if (u.onDuty) assignPending();
      env.save();
      return publicUser(u);
    }

    // ----- products -----
    if (p === '/api/products' && m === 'GET') return [...D.products].sort((a, b2) => (a.sort - b2.sort) || a.name.localeCompare(b2.name));
    if (p === '/api/products' && m === 'POST') { need('products'); const pr = cleanProduct(b); D.products.push(pr); env.save(); return pr; }
    if ((mm = p.match(/^\/api\/products\/([\w-]+)$/))) {
      need('products');
      const i = D.products.findIndex(x => x.id === mm[1]); if (i < 0) fail(404, 'Product not found');
      if (m === 'PUT') { D.products[i] = cleanProduct(b, D.products[i]); env.save(); return D.products[i]; }
      if (m === 'DELETE') { D.products.splice(i, 1); env.save(); return { ok: true }; }
    }
    if (p === '/api/upload' && m === 'POST') {
      need(); if (!can(user, 'products') && !can(user, 'settings')) fail(403, 'Not allowed');
      if (!/^data:image\/(png|jpe?g|webp|gif);base64,/.test(b.dataUrl || '')) fail(400, 'Please choose a PNG, JPG, WEBP or GIF image.');
      return { url: env.saveUpload(b.dataUrl) };
    }

    // ----- orders -----
    if (p === '/api/orders' && m === 'POST') {
      const cfg = D.config;
      if (!cfg) fail(400, 'Store is not set up yet.');
      // channel: online (website/app), kiosk (self-order screen in the shop), counter (staff billing)
      const channel = ['kiosk', 'counter'].includes(b.channel) ? b.channel : 'online';
      if (channel === 'counter') need('pack');
      if (channel === 'kiosk' && !(cfg.kiosk && cfg.kiosk.enabled)) fail(403, 'The self-order screen is switched off in Settings.');
      if (channel !== 'counter' && !storeIsOpen(cfg)) fail(409, 'Sorry, the store is closed right now.');
      const inStore = channel !== 'online';
      const c = b.customer || {};
      const shopper = channel === 'online' ? cust : null;
      const name = str(c.name, 80) || (shopper ? shopper.name : '') || (inStore ? (channel === 'kiosk' ? 'Guest' : 'Counter customer') : '');
      const phone = str(c.phone, 20).replace(/[^\d+]/g, '') || (shopper ? shopper.phone : '');
      if (!name) fail(400, 'Please enter your name.');
      if ((!inStore || phone) && phone.replace(/\D/g, '').length < 10) fail(400, 'Please enter a valid 10-digit phone number.');
      const modes = inStore ? ['pickup', 'dinein'].concat(channel === 'counter' && (cfg.modes || []).includes('delivery') ? ['delivery'] : []) : (cfg.modes || ['delivery', 'pickup']);
      const mode = modes.includes(b.mode) ? b.mode : modes[0];
      if (mode === 'delivery' && !str(c.address)) fail(400, 'Please enter your delivery address.');
      if (mode === 'dinein' && !inStore && !str(b.table, 10)) fail(400, 'Please enter your table number.');
      const payments = inStore ? ['cod', 'upi'] : (cfg.payments || ['cod']);
      const payment = payments.includes(b.payment) ? b.payment : payments[0];
      if (payment === 'upi' && !cfg.upiId) { if (!inStore) fail(400, 'UPI is not set up for this store.'); }
      // online orders get coupons, wallet and (quick commerce) the delivery-radius check
      const qt = channel === 'online' ? quote(Object.assign({}, b, { mode }), shopper, true) : null;
      const priced = qt ? qt.priced : priceCart(cfg, D.products, b.items, mode, true);
      if (!priced.lines.length) fail(400, 'Your cart is empty.');
      if (qt && str(b.coupon) && !qt.coupon) fail(400, qt.couponMsg || 'That coupon can’t be used.');
      const d = cfg.delivery || {};
      if (mode === 'delivery' && d.minOrder && priced.subtotal < d.minOrder) fail(400, `Minimum order for delivery is ₹${d.minOrder}.`);
      const quick = quickOn(cfg) && channel === 'online' && mode === 'delivery', q = quickCfg(cfg);
      if (quick && !qt.service.ok) fail(400, qt.service.reason);
      let speed = null;
      if (quick) {
        speed = b.speed === 'scheduled' || !q.express ? 'scheduled' : 'express';
        if (speed === 'scheduled' && !str(b.slot)) fail(400, 'Please choose a delivery time.');
      }
      takeStock(priced.lines);
      const geo = cleanGeo(c.geo);
      const at = nowIso();
      const placedText = channel === 'kiosk' ? 'Order placed on the in-store screen' : channel === 'counter' ? `Order taken at the counter by ${who(user)}` : 'Order placed';
      const o = Object.assign({
        id: env.id(), number: ++D.orderSeq, createdAt: at, updatedAt: at, status: 'new', channel,
        history: [{ status: 'new', at, text: placedText, pub: channel === 'counter' ? 'Order placed at the counter' : placedText, by: channel === 'counter' ? by(user) : null }],
        customer: { name, phone, address: str(c.address, 500), landmark: str(c.landmark, 120), pincode: str(c.pincode, 10), geo },
        mode, table: str(b.table, 10), slot: speed === 'express' ? '' : str(b.slot, 60), payment, paid: false, note: str(b.note, 500),
        assignedTo: null, rider: null, trail: [], sharing: false,
      }, priced);
      if (shopper) o.customerId = shopper.id;
      if (qt && qt.coupon) {
        o.coupon = { code: qt.coupon.code, title: qt.coupon.title, off: qt.coupon.off, freeDelivery: qt.coupon.freeDelivery, auto: !!qt.coupon.auto };
        const cp = D.coupons.find(x => x.code === qt.coupon.code); if (cp) cp.uses = (cp.uses || 0) + 1;
      }
      if (qt && qt.walletUse) { o.walletUsed = qt.walletUse; credit(shopper, -qt.walletUse, `Used on order #${o.number}`, o.id); }
      if (quick) {
        o.speed = speed; o.distanceKm = qt.service.distanceKm;
        if (speed === 'express') { o.etaMin = qt.service.etaMin; o.promiseAt = new Date(Date.now() + o.etaMin * 60000).toISOString(); }
      }
      // counter orders, kiosk orders (if set) and quick-commerce orders (if set) skip the manager's accept step
      const autoQuick = channel === 'online' && quickOn(cfg) && q.autoAccept;
      if (channel === 'counter' || (channel === 'kiosk' && cfg.kiosk.autoAccept) || autoQuick) {
        o.status = 'accepted';
        o.history.push({ status: 'accepted', at, text: channel === 'counter' ? `Order accepted — by ${who(user)}` : autoQuick ? 'Order confirmed automatically' : 'Order accepted automatically', pub: autoQuick ? 'Order confirmed' : 'Order accepted', by: channel === 'counter' ? by(user) : null });
      }
      if (channel === 'counter' && b.paid === true) {
        o.paid = true;
        if (payment === 'cod') { o.collectedBy = by(user); o.collectedAt = at; }
        const cash = payment === 'cod' && num(b.cashGiven) > 0 ? ` (cash ₹${money(b.cashGiven)}, change ₹${money(num(b.cashGiven) - o.total)})` : '';
        o.history.push({ at, text: `Payment of ₹${rs(o.total)} received${payment === 'upi' ? ' by UPI' : ' in cash'}${cash} — by ${who(user)}`, pub: `Payment of ₹${rs(o.total)} received${payment === 'upi' ? ' by UPI' : ' in cash'}`, by: by(user) });
      }
      D.orders.unshift(o);
      if (o.status === 'accepted') assignPending();
      env.save();
      env.emit('order', { id: o.id, number: o.number, total: o.total, name, channel, status: o.status });
      return { id: o.id, number: o.number, total: o.total, etaMin: o.etaMin || null };
    }
    if (p === '/api/orders' && m === 'GET') {
      need();
      if (user.role === 'delivery') {
        const dayAgo = Date.now() - 24 * 3600 * 1000;
        return D.orders.filter(o => isRiderOf(user, o) && (!['delivered', 'cancelled'].includes(o.status) || new Date(o.updatedAt) > dayAgo));
      }
      need('viewOrders');
      return D.orders.slice(0, 500);
    }
    if ((mm = p.match(/^\/api\/orders\/([\w-]+)\/location$/)) && m === 'POST') {
      need();
      const o = D.orders.find(x => x.id === mm[1]); if (!o) fail(404, 'Order not found');
      if (!isRiderOf(user, o)) fail(403, 'Only the delivery boy of this order can share location.');
      if (o.status !== 'out') fail(409, 'Start the delivery first.');
      const lat = num(b.lat, 999), lng = num(b.lng, 999);
      if (Math.abs(lat) > 90 || Math.abs(lng) > 180) fail(400, 'Bad location');
      const pt = { lat, lng, acc: Math.round(num(b.acc)), speed: b.speed == null ? null : num(b.speed), at: nowIso() };
      const last = o.trail[o.trail.length - 1];
      if (!last || distanceM({ lat: last[0], lng: last[1] }, pt) > 15 || Date.now() - last[2] > 60000) {
        o.trail.push([lat, lng, Date.now()]); if (o.trail.length > 500) o.trail.splice(0, o.trail.length - 500);
      }
      if (!o.sharing) log(o, user, { text: `${user.name} started sharing live location` });
      o.rider = pt; o.sharing = true;
      env.save();
      env.emit('location', { id: o.id });
      const dest = o.customer.geo;
      return { ok: true, distanceM: dest ? Math.round(distanceM(pt, dest)) : null };
    }
    if ((mm = p.match(/^\/api\/orders\/([\w-]+)$/))) {
      const o = D.orders.find(x => x.id === mm[1]); if (!o) fail(404, 'Order not found');
      if (m === 'GET') {
        if (user && (can(user, 'viewOrders') || isRiderOf(user, o))) return o;
        return publicOrder(o); // order ids are unguessable, so the link doubles as the customer's tracking link
      }
      if (m === 'PATCH') {
        need();
        if (user.role === 'delivery' && !isRiderOf(user, o)) fail(403, 'This order is not assigned to you.');
        if (b.assignTo !== undefined) {
          need('assign');
          if (o.mode !== 'delivery') fail(400, 'Only delivery orders need a delivery boy.');
          if (!b.assignTo) { if (o.assignedTo) log(o, user, { text: `Delivery boy removed by ${who(user)}`, pub: 'Delivery partner changed' }); o.assignedTo = null; }
          else {
            const r = D.users.find(u => u.id === b.assignTo && u.role === 'delivery' && u.active !== false);
            if (!r) fail(400, 'Pick an active delivery boy.');
            o.assignedTo = { id: r.id, name: r.name, phone: r.phone || '' };
            o.rider = null; o.trail = []; o.sharing = false;
            log(o, user, { text: `${r.name} will deliver your order (assigned by ${who(user)})`, pub: `${r.name} will deliver your order` });
            env.emit('assigned', { id: o.id, number: o.number, riderId: r.id });
          }
        }
        // packing with a checklist: how many of each item are in the bag
        if (b.pick) {
          need('pack');
          if (!['accepted', 'preparing'].includes(o.status)) fail(409, 'This order is not being packed now.');
          const i = Math.floor(num(b.pick.i, -1)); if (!o.lines[i]) fail(400, 'Unknown item');
          o.picked = o.lines.map((l, k) => Math.min(l.qty, Math.max(0, Math.floor(num((o.picked || [])[k])))));
          o.picked[i] = Math.min(o.lines[i].qty, Math.max(0, Math.floor(num(b.pick.qty))));
          if (o.status === 'accepted') setStatus(o, user, 'preparing');
        }
        // an item isn't on the shelf: take it out of the order (stock and money adjusted, prices kept)
        if (b.unavailable != null) {
          need('pack');
          if (!['new', 'accepted', 'preparing'].includes(o.status)) fail(409, 'Items can only be taken out before the order is packed.');
          const i = Math.floor(num(b.unavailable, -1)); if (!o.lines[i]) fail(400, 'Unknown item');
          if (o.lines.length < 2) fail(400, 'This is the only item — cancel the order instead.');
          const gone = o.lines[i], oldTotal = o.total;
          giveStock([gone]);
          const keep = o.lines.filter((_, k) => k !== i);
          const pr = repriceOrder(o, keep);
          Object.assign(o, pr);
          if (o.picked) o.picked.splice(i, 1);
          const diff = money(oldTotal - o.total);
          if (o.paid && diff > 0) o.refundDue = money((o.refundDue || 0) + diff);
          log(o, user, { text: `${gone.qty} × ${gone.name} not available — removed by ${who(user)}. New total ₹${rs(o.total)}`, pub: `${gone.qty} × ${gone.name} was not available and was removed. New total ₹${rs(o.total)}${o.paid && diff > 0 ? ` — ₹${rs(diff)} will be refunded` : ''}` });
        }
        if (b.refunded === true && o.refundDue) { need('payment'); log(o, user, { text: `₹${rs(o.refundDue)} refunded to the customer — by ${who(user)}`, pub: `₹${rs(o.refundDue)} refunded to you` }); o.refundDue = 0; }
        if (b.status) setStatus(o, user, b.status);
        if (typeof b.paid === 'boolean' && b.paid !== o.paid) {
          if (!can(user, 'payment') && !isRiderOf(user, o)) fail(403, "Your role can't change payment.");
          o.paid = b.paid;
          if (o.payment === 'cod') { o.collectedBy = b.paid ? by(user) : null; o.collectedAt = b.paid ? nowIso() : null; }
          const how = o.payment === 'upi' ? ' by UPI' : ' in cash';
          log(o, user, { text: b.paid ? `Payment of ₹${rs(o.total)} received${how} — by ${who(user)}` : `Payment marked unpaid — by ${who(user)}`,
            pub: b.paid ? `Payment of ₹${rs(o.total)} received${how}` : 'Payment is still due' });
        }
        if (b.adminNote != null) { need('viewOrders'); o.adminNote = str(b.adminNote, 500); }
        env.save();
        env.emit('update', { id: o.id, status: o.status, riderId: o.assignedTo ? o.assignedTo.id : null });
        return o;
      }
    }
    // ----- cash handover between staff -----
    if (p === '/api/cash' && m === 'GET') {
      need();
      const me = cashSummary(user.id);
      const H = D.handovers || [];
      const mine = H.filter(h => h.from.id === user.id || h.to.id === user.id).slice(0, 100);
      const out = {
        role: user.role, ...me,
        orders: me.orders.slice(0, 60).map(o => ({ id: o.id, number: o.number, total: o.total, at: o.collectedAt || o.updatedAt, customer: o.customer.name, mode: o.mode })),
        recipients: (CASH_TO[user.role] || []).length ? D.users.filter(u => u.active !== false && u.id !== user.id && CASH_TO[user.role].includes(u.role)).map(publicUser) : [],
        incoming: mine.filter(h => h.to.id === user.id && h.status === 'pending'),
        history: mine,
      };
      if (can(user, 'reports')) {
        out.team = D.users.filter(u => u.active !== false).map(u => Object.assign({ user: publicUser(u) }, (({ inHand, pendingOut, collectedToday }) => ({ inHand, pendingOut, collectedToday }))(cashSummary(u.id))));
        out.deposits = H.filter(h => h.to.id === 'bank').slice(0, 30);
      }
      return out;
    }
    if (p === '/api/cash/handover' && m === 'POST') {
      need();
      const allowed = CASH_TO[user.role] || [];
      if (!allowed.length) fail(403, 'Your role receives cash; it does not hand it over.');
      const to = D.users.find(u => u.id === b.to && u.active !== false);
      if (!to || !allowed.includes(to.role)) fail(400, 'Choose who you are giving the cash to.');
      const amount = money(b.amount);
      if (!(amount > 0)) fail(400, 'Enter the amount you are handing over.');
      const me = cashSummary(user.id);
      if (amount > me.available + 0.001) fail(400, `You only have ₹${rs(me.available)} to hand over${me.pendingOut ? ` (₹${rs(me.pendingOut)} is already waiting for confirmation)` : ''}.`);
      const h = { id: env.id(), from: by(user), to: by(to), amount, note: str(b.note, 200), status: 'pending', createdAt: nowIso() };
      D.handovers = D.handovers || []; D.handovers.unshift(h); env.save();
      env.emit('cash', { kind: 'new', toId: to.id, fromId: user.id, from: user.name, amount });
      return h;
    }
    if (p === '/api/cash/deposit' && m === 'POST') { // owner / admin: cash taken to the bank
      need('reports');
      const amount = money(b.amount);
      const me = cashSummary(user.id);
      if (!(amount > 0)) fail(400, 'Enter the amount deposited.');
      if (amount > me.inHand + 0.001) fail(400, `You have ₹${rs(me.inHand)} in hand.`);
      const h = { id: env.id(), from: by(user), to: { id: 'bank', name: 'Bank deposit', role: 'bank' }, amount, received: amount, note: str(b.note, 200), status: 'accepted', createdAt: nowIso(), decidedAt: nowIso() };
      D.handovers = D.handovers || []; D.handovers.unshift(h); env.save();
      return h;
    }
    if ((mm = p.match(/^\/api\/cash\/handover\/([\w-]+)\/(accept|reject|cancel)$/)) && m === 'POST') {
      need();
      const h = (D.handovers || []).find(x => x.id === mm[1]);
      if (!h) fail(404, 'Not found');
      if (h.status !== 'pending') fail(409, 'This handover is already ' + h.status + '.');
      const act = mm[2];
      if (act === 'cancel') { if (h.from.id !== user.id) fail(403, 'Only the person who submitted it can cancel.'); h.status = 'cancelled'; }
      else {
        if (h.to.id !== user.id) fail(403, 'Only the person receiving the cash can confirm it.');
        if (act === 'accept') {
          const got = b.amount == null || b.amount === '' ? h.amount : money(b.amount);
          if (!(got > 0) || got > h.amount) fail(400, `Enter an amount between ₹1 and ₹${rs(h.amount)}.`);
          h.status = 'accepted'; h.received = got;
          if (got < h.amount) h.short = money(h.amount - got);
        } else {
          if (!str(b.note)) fail(400, 'Please write why (e.g. “cash not given yet”).');
          h.status = 'rejected';
        }
        h.decisionNote = str(b.note, 200);
      }
      h.decidedAt = nowIso(); env.save();
      env.emit('cash', { kind: h.status, toId: h.from.id, fromId: user.id, from: user.name, amount: h.received || h.amount, short: h.short || 0 });
      return h;
    }

    fail(404, 'Not found');
  }

  // who physically holds the cash for a cash order (older orders: whoever logged the cash payment)
  function cashCollector(o) {
    if (o.payment !== 'cod' || !o.paid || o.status === 'cancelled') return null;
    if (o.collectedBy) return o.collectedBy;
    for (let i = o.history.length - 1; i >= 0; i--) { const h = o.history[i]; if (h.by && /^Payment of .* received/.test(h.text) && !/UPI/.test(h.text)) return h.by; }
    return null;
  }
  // cash in hand = cash collected + cash received from others − cash handed over (only confirmed handovers count)
  function cashSummary(uid) {
    const D = db(), H = D.handovers || [];
    const today = new Date().toDateString();
    let collected = 0, collectedToday = 0; const orders = [];
    for (const o of D.orders) {
      const c = cashCollector(o);
      if (c && c.id === uid) { collected += o.total; orders.push(o); if (new Date(o.collectedAt || o.updatedAt).toDateString() === today) collectedToday += o.total; }
    }
    const amt = h => h.received != null ? h.received : h.amount;
    const inAcc = H.filter(h => h.to.id === uid && h.status === 'accepted').reduce((s, h) => s + amt(h), 0);
    const outAcc = H.filter(h => h.from.id === uid && h.status === 'accepted').reduce((s, h) => s + amt(h), 0);
    const pendingOut = H.filter(h => h.from.id === uid && h.status === 'pending').reduce((s, h) => s + h.amount, 0);
    const pendingIn = H.filter(h => h.to.id === uid && h.status === 'pending').reduce((s, h) => s + h.amount, 0);
    const inHand = money(collected + inAcc - outAcc);
    return { inHand, pendingOut: money(pendingOut), pendingIn: money(pendingIn), available: money(inHand - pendingOut), collectedToday: money(collectedToday), orders };
  }

  return { handle, publicUser, cleanProduct };
}

return { gstParts, ROLES, CAN, CASH_TO, can, HttpError, createCore, priceCart, storeIsOpen, statusName, flowFor, distanceM, QUICK_DEFAULTS, quickCfg, quickOn, couponTitle, comboParts, phone10 };
});
