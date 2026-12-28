// POST /api/stats/login — remembers that a Pi user signed in (uid from /v2/me only).
// No profile data is stored: the Pi uid, the username, and first/last seen times.

import { verifyUser } from '../pi/approve.js';

function bearerToken(req) {
  const raw = req.headers.authorization || req.headers.Authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(String(raw));
  return match ? match[1].trim() : '';
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
  if (!url || !key) return res.status(204).end();

  const user = await verifyUser(bearerToken(req));
  if (!user) return res.status(401).json({ error: 'unauthorized' });

  try {
    await fetch(`${url}/rest/v1/pi_logins?on_conflict=uid`, {
      method: 'POST',
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates,return=minimal',
      },
      body: JSON.stringify({
        uid: String(user.uid),
        user_name: user.username || null,
        last_seen: new Date().toISOString(),
      }),
    });
  } catch (err) {
    // Never block the login flow.
  }
  return res.status(204).end();
}
