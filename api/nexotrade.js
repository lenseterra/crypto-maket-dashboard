// ═══════════════════════════════════════════════════════
//  Lenseterra — NexoTrade Proxy (API v1, solo lectura)
//  Ruta: /api/nexotrade?endpoint=zona-btc
//        /api/nexotrade?endpoint=mapa/bitcoin&horizonte=1h
//
//  La key vive SOLO en Vercel (NEXOTRADE_API_KEY). La API de
//  NexoTrade no tiene CORS, así que el navegador nunca la llama
//  directo; este proxy tampoco abre CORS (solo mismo origen),
//  para que otros sitios no gasten tu cuota diaria.
//  Límites de la key: 60 req/min y 10.000 req/día.
// ═══════════════════════════════════════════════════════

const BASE = 'https://api.nexotrade.com/v1/';

const MAPA_PARAMS = {
  horizonte:  ['1h', '4h'],
  antiguedad: ['todas', '4h', '12h', '24h', '3d', '7d'],
  minima:     ['0', '25', '50', '75'],
};

// Allowlist exacta: endpoint → TTL de caché CDN (s) y valores permitidos por parámetro.
// zona-btc y Fear & Greed cambian una vez al día; el mapa se actualiza en vivo.
const ENDPOINTS = {
  'zona-btc':      { ttl: 3600, params: { historico: ['1'] } },
  'mapa/bitcoin':  { ttl: 60,   params: MAPA_PARAMS },
  'mapa/ethereum': { ttl: 60,   params: MAPA_PARAMS },
  // ── EXPLORACIÓN TEMPORAL — sin integrar al dashboard todavía ──
  // Habilitados solo para inspeccionar el formato real de respuesta.
  // TTL corto (no-store) para no gastar caché en algo que puede quitarse.
  // Quitar de aquí cuando termine la exploración o se decida integrar
  // formalmente con su propio TTL y validación de parámetros.
  'funding':       { ttl: 0, params: {} },
  'senales':       { ttl: 0, params: {} },
  'rango':         { ttl: 0, params: {} },
};

function fail(res, status, codigo, mensaje) {
  res.setHeader('Cache-Control', 'no-store');
  return res.status(status).json({ error: { codigo, mensaje } });
}

export default async function handler(req, res) {
  if (req.method !== 'GET') return fail(res, 405, 'metodo', 'Method not allowed');

  const apiKey = process.env.NEXOTRADE_API_KEY;
  if (!apiKey) {
    return fail(res, 500, 'sin-clave',
      'NEXOTRADE_API_KEY no configurada. Ve a Vercel → Settings → Environment Variables.');
  }

  const { endpoint, ...rest } = req.query;
  if (typeof endpoint !== 'string' || !Object.prototype.hasOwnProperty.call(ENDPOINTS, endpoint)) {
    return fail(res, 403, 'no-permitido', 'Endpoint not in allowlist');
  }
  const cfg = ENDPOINTS[endpoint];

  // Solo parámetros conocidos y con valores de la lista: evita fragmentar la caché
  // (y gastar cuota) con combinaciones arbitrarias.
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(rest)) {
    const allowed = cfg.params[k];
    if (!allowed || typeof v !== 'string' || !allowed.includes(v)) {
      return fail(res, 400, 'parametro', 'Invalid parameter: ' + k);
    }
    qs.set(k, v);
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);

  try {
    const upstream = await fetch(BASE + endpoint + (qs.toString() ? '?' + qs.toString() : ''), {
      headers: { Authorization: 'Bearer ' + apiKey, Accept: 'application/json' },
      signal: ctrl.signal,
    });

    const text = await upstream.text();
    let data;
    try { data = JSON.parse(text); } catch { data = null; }

    if (!upstream.ok) {
      // Se reenvía solo código y mensaje (el cliente decide qué mostrar al público).
      const e = (data && data.error) || {};
      const retry = upstream.headers.get('Retry-After');
      if (retry) res.setHeader('Retry-After', retry);
      return fail(res, upstream.status, e.codigo || 'upstream', e.mensaje || ('HTTP ' + upstream.status));
    }
    if (data === null) return fail(res, 502, 'respuesta', 'Invalid upstream response');

    res.setHeader('Cache-Control', `public, s-maxage=${cfg.ttl}, stale-while-revalidate=${cfg.ttl * 2}`);
    return res.status(200).json(data);

  } catch (err) {
    const timedOut = err && err.name === 'AbortError';
    return fail(res, timedOut ? 504 : 502, timedOut ? 'tiempo' : 'proxy',
      timedOut ? 'Upstream timeout' : 'Proxy error');
  } finally {
    clearTimeout(timer);
  }
}
