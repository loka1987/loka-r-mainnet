// POST /api/stats/hit — anonymous page-view counter. No personal data:
// only a random id kept in the visitor's browser, the page path and the time.

const MAX_PATH = 120;
const MAX_VID = 64;

function clean(value, max) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
  if (!url || !key) return res.status(204).end();

  const body = typeof req.body === 'string' ? (() => { try { return JSON.parse(req.body || '{}'); } catch (e) { return {}; } })() : (req.body || {});
  const visitorId = clean(body.visitorId || body.visitor_id, MAX_VID);
  const path = clean(body.path, MAX_PATH) || '/';

  if (!visitorId || visitorId.length < 6) return res.status(204).end();

  try {
    await fetch(`${url}/rest/v1/visits`, {
      method: 'POST',
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        Prefer: 'return=minimal',
      },
      body: JSON.stringify({ visitor_id: visitorId, path }),
    });
  } catch (err) {
    // Counting must never break the page.
  }
  return res.status(204).end();
}
