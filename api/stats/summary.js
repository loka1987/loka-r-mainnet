// GET /api/stats/summary — the numbers behind /stats. Requires the private stats token
// passed as ?k= or the x-stats-token header. It is separate from the moderation token.

function cairoDayStart() {
  const now = new Date();
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Africa/Cairo', hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const parts = fmt.formatToParts(now).reduce((acc, p) => { acc[p.type] = p.value; return acc; }, {});
  const asUTC = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour) % 24, Number(parts.minute), Number(parts.second));
  const offsetMs = asUTC - now.getTime();
  const local = new Date(now.getTime() + offsetMs);
  const midnightLocal = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  return new Date(midnightLocal - offsetMs).toISOString();
}

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
  if (!url || !key) return res.status(503).json({ error: 'store_not_configured' });

  const token = String(req.headers['x-stats-token'] || (req.query && req.query.k) || '').trim();
  if (!token) return res.status(401).json({ error: 'unauthorized' });

  const headers = { apikey: key, Authorization: `Bearer ${key}` };

  try {
    const settingsRes = await fetch(`${url}/rest/v1/app_settings?select=value&key=eq.stats_token&limit=1`, { headers });
    if (!settingsRes.ok) return res.status(502).json({ error: 'store_unavailable' });
    const rows = await settingsRes.json();
    const expected = Array.isArray(rows) && rows[0] ? String(rows[0].value || '') : '';
    if (!expected || token !== expected) return res.status(401).json({ error: 'unauthorized' });

    const rpc = await fetch(`${url}/rest/v1/rpc/stats_summary`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ day_start: cairoDayStart() }),
    });
    if (!rpc.ok) {
      const detail = (await rpc.text().catch(() => '')).slice(0, 300);
      return res.status(502).json({ error: 'stats_failed', detail });
    }
    const data = await rpc.json();
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ stats: data, day_start: cairoDayStart() });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
