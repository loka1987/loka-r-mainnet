// Vercel Serverless Function — Mainnet
// Route: POST /api/pi/complete
// Env:
//   PI_SECRET_KEY (the Mainnet app's Server API Key from the Pi Developer Portal)
//   SUPABASE_URL (e.g. https://valmvuperfpsftqoptbp.supabase.co)
//   SUPABASE_SERVICE_ROLE_KEY (preferred, server-only — never put in frontend code)
//     — if it is not set, SUPABASE_ANON_KEY is used as a fallback, but only if the
//     payments / user_profiles RLS policies allow anon INSERT.
//
// Per Pi docs (pi-sdk-docs/platform/Payments): Server-Side Completion needs the txid.
// The user is identified by GET /v2/me with the caller's access token — never by
// anything the browser sends (pi-sdk-docs/platform/SdkReference: the user object is
// "only for presentation logic", the backend must use /me as the source of truth).
// The amount is checked against the app's own product catalog before anything is granted.

import { verifyUser } from './approve.js';

const PI_API_BASE = 'https://api.minepi.com/v2';

function storeEnv() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
  return url && key ? { url, key } : null;
}

// Prices come from the products table, never from the browser.
async function loadCatalog(ids) {
  const env = storeEnv();
  if (!env || !ids.length) return null;
  const list = ids.map((id) => Number(id)).filter((n) => Number.isFinite(n)).join(',');
  if (!list) return null;
  const r = await fetch(`${env.url}/rest/v1/products?select=id,price,seller_uid,seller_name,status&id=in.(${list})`, {
    headers: { apikey: env.key, Authorization: `Bearer ${env.key}` },
  });
  if (!r.ok) return null;
  const rows = await r.json();
  const map = {};
  for (const row of rows || []) {
    if (row.status === 'active') map[Number(row.id)] = row;
  }
  return map;
}

function serverKey() {
  return (process.env.PI_SECRET_KEY || '').replace(/[^\x20-\x7E]/g, '').trim();
}

function bearerToken(req) {
  const raw = req.headers.authorization || req.headers.Authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(String(raw));
  return match ? match[1].trim() : '';
}

export async function expectedAmount(metadata) {
  const items = metadata && Array.isArray(metadata.products) ? metadata.products : null;
  if (!items || !items.length) return null;
  const catalog = await loadCatalog(items.map((it) => it && it.id));
  if (!catalog) return null;
  let sum = 0;
  for (const item of items) {
    const id = Number(item && item.id);
    const qty = Number(item && item.qty ? item.qty : 1);
    const product = catalog[id];
    if (!product || !Number.isFinite(qty) || qty < 1) return null;
    sum += Number(product.price) * qty;
  }
  return Math.round(sum * 100) / 100;
}

async function recordOrder({ payment, user, items, amount }) {
  const env = storeEnv();
  if (!env) return { skipped: true };
  const catalog = await loadCatalog(items.map((it) => it && it.id));
  const headers = {
    apikey: env.key,
    Authorization: `Bearer ${env.key}`,
    'Content-Type': 'application/json',
    Prefer: 'return=minimal,resolution=ignore-duplicates',
  };
  const rows = items.map((it) => {
    const id = Number(it && it.id);
    const qty = Number(it && it.qty ? it.qty : 1);
    const product = catalog ? catalog[id] : null;
    return {
      payment_id: payment.identifier,
      txid: (payment.transaction && payment.transaction.txid) || null,
      buyer_uid: user.uid,
      buyer_name: user.username || null,
      product_id: id,
      seller_uid: product ? product.seller_uid : null,
      seller_name: product ? product.seller_name : null,
      quantity: qty,
      amount: product ? Math.round(Number(product.price) * qty * 100) / 100 : null,
      total_amount: amount,
      memo: payment.memo || null,
      status: 'paid',
    };
  });
  if (!rows.length) return { skipped: true };
  const r = await fetch(`${env.url}/rest/v1/orders`, { method: 'POST', headers, body: JSON.stringify(rows) });
  return { ok: r.ok, status: r.status };
}

async function recordInSupabase({ username, amount, plan, paymentId, txid, status }) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
  if (!url || !key) return { skipped: true, reason: 'Supabase env vars not configured' };

  const headers = {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
    Prefer: 'return=minimal',
  };

  const paymentRow = { username, amount, payment_id: paymentId, status, txid };
  let r = await fetch(`${url}/rest/v1/payments`, {
    method: 'POST',
    headers,
    body: JSON.stringify(paymentRow),
  });
  if (!r.ok) {
    const errText = await r.text().catch(() => '');
    if (errText.includes('txid')) {
      delete paymentRow.txid;
      r = await fetch(`${url}/rest/v1/payments`, {
        method: 'POST',
        headers,
        body: JSON.stringify(paymentRow),
      });
    }
    if (!r.ok) {
      return { skipped: false, ok: false, table: 'payments', status: r.status, detail: errText.slice(0, 300) };
    }
  }

  const expiry = new Date();
  expiry.setDate(expiry.getDate() + 30);
  const profileRow = {
    username,
    plan_type: plan || 'standard',
    subscription_expiry: expiry.toISOString(),
  };
  const p = await fetch(`${url}/rest/v1/user_profiles?on_conflict=username`, {
    method: 'POST',
    headers: { ...headers, Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify(profileRow),
  });
  if (!p.ok) {
    return { skipped: false, ok: false, table: 'user_profiles', status: p.status, detail: (await p.text().catch(() => '')).slice(0, 300) };
  }

  return { skipped: false, ok: true };
}

export async function grantForPayment(payment, user) {
  const expected = await expectedAmount(payment && payment.metadata);
  const amount = Number(payment && payment.amount);
  const products = payment && payment.metadata && Array.isArray(payment.metadata.products)
    ? payment.metadata.products
    : [];

  if (expected === null) {
    return { granted: false, reason: 'unknown_products', amount, expected: null, products };
  }
  if (!Number.isFinite(amount) || amount < expected) {
    return { granted: false, reason: 'amount_mismatch', amount, expected, products };
  }

  const username = (user && user.username) || (user && user.uid) || null;
  const items = payment.metadata.products;
  const order = await recordOrder({ payment, user, items, amount }).catch((e) => ({ skipped: false, detail: e.message }));
  const recording = await recordInSupabase({
    username,
    amount,
    plan: 'standard',
    paymentId: payment.identifier,
    txid: payment.transaction && payment.transaction.txid,
    status: 'Success',
  }).catch((e) => ({ skipped: false, ok: false, detail: e.message }));

  return { granted: true, amount, expected, products, username, recording, order };
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const KEY = serverKey();
  if (!KEY) {
    return res.status(500).json({ error: 'PI_SECRET_KEY is not configured' });
  }

  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
  const { paymentId, txid } = body;
  if (!paymentId || !txid) {
    return res.status(400).json({ error: 'Missing paymentId or txid' });
  }

  const user = await verifyUser(bearerToken(req));
  if (!user) {
    return res.status(401).json({ error: 'unauthorized' });
  }

  try {
    const paymentRes = await fetch(`${PI_API_BASE}/payments/${encodeURIComponent(paymentId)}`, {
      headers: { Authorization: `Key ${KEY}` },
    });
    if (!paymentRes.ok) {
      const error = await paymentRes.json().catch(() => ({ message: 'Pi API error' }));
      return res.status(paymentRes.status).json({ error });
    }
    const before = await paymentRes.json();
    if (before && before.user_uid && before.user_uid !== user.uid) {
      return res.status(403).json({ error: 'forbidden' });
    }

    const response = await fetch(`${PI_API_BASE}/payments/${encodeURIComponent(paymentId)}/complete`, {
      method: 'POST',
      headers: {
        Authorization: `Key ${KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ txid }),
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ message: 'Pi API error' }));
      return res.status(response.status).json({ error });
    }

    const data = await response.json().catch(() => ({}));
    const payment = data && data.identifier ? data : (data.payment || data);
    const result = await grantForPayment(payment, user);

    return res.status(200).json({
      completed: true,
      granted: result.granted,
      reason: result.reason || null,
      amount: result.amount,
      expected: result.expected,
      products: result.products,
      username: result.username || null,
      recording: result.recording || null,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
