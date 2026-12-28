// GET /api/products/list — public product list for the storefront.
// Reads only active products; the service key never reaches the browser.
export default async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
  if (!url || !key) {
    return res.status(503).json({ error: 'store_not_configured' });
  }
  try {
    const r = await fetch(
      `${url}/rest/v1/products?select=id,seller_name,name,description,price,category,image_url,created_at&status=eq.active&order=created_at.desc&limit=200`,
      { headers: { apikey: key, Authorization: `Bearer ${key}` } }
    );
    if (!r.ok) {
      return res.status(502).json({ error: 'store_unavailable' });
    }
    const rows = await r.json();
    res.setHeader('Cache-Control', 'public, max-age=30, s-maxage=60');
    return res.status(200).json({ products: rows });
  } catch (err) {
    return res.status(502).json({ error: 'store_unavailable' });
  }
}
