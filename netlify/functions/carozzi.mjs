// Netlify Function (v2): /api/carozzi — texto de la página pública de Carozzi con el precio del trigo candeal
// (https://www.carozzicorp.com/proveedores/precio-del-trigo/). JC, 15-12-2026: "deberá considerar como dato certero a comparar
// con el internacional, la página de Carozzi". La app manda el texto a la IA (/api/leer-documento, modo precio_mercado), que saca
// el precio base de cada planta con su vigencia; JC elige qué guardar.
//
// Respeta el robots.txt del sitio: si no permite leer la página en automático, no la lee y lo dice.
// Una lectura cada vez que se pide (con caché de 1 hora); sin claves.

const URL_PAG = 'https://www.carozzicorp.com/proveedores/precio-del-trigo/';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 ControlLosMaitenes';
let cache = null, cacheTs = 0;
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });

// ¿El robots.txt deja leer /proveedores/precio-del-trigo/ a cualquier agente? (reglas de "User-agent: *")
async function permitido() {
  try {
    const r = await fetch('https://www.carozzicorp.com/robots.txt', { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(6000) });
    if (!r.ok) return { ok: true, nota: 'sin robots.txt (' + r.status + ')' };
    const t = await r.text(), ruta = '/proveedores/precio-del-trigo/';
    let aplica = false, dis = [], allow = [];
    for (const l of t.split(/\r?\n/)) {
      const m = /^\s*([A-Za-z-]+)\s*:\s*(.*?)\s*(#.*)?$/.exec(l); if (!m) continue;
      const k = m[1].toLowerCase(), v = m[2];
      if (k === 'user-agent') aplica = v === '*';
      else if (aplica && k === 'disallow' && v) dis.push(v);
      else if (aplica && k === 'allow' && v) allow.push(v);
    }
    const largo = l => l.filter(p => ruta.startsWith(p.replace(/\*.*$/, ''))).reduce((a, p) => Math.max(a, p.length), -1);
    const d = largo(dis), a = largo(allow);
    return d > a ? { ok: false } : { ok: true };
  } catch (e) { return { ok: true, nota: 'robots.txt no respondió' }; }
}

const texto = html => html
  .replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
  .replace(/<(br|\/p|\/div|\/tr|\/li|\/h\d|\/table)\b[^>]*>/gi, '\n').replace(/<\/t[dh]>/gi, ' | ').replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#36;|&dollar;/g, '$').replace(/&aacute;/g, 'á').replace(/&eacute;/g, 'é').replace(/&iacute;/g, 'í').replace(/&oacute;/g, 'ó').replace(/&uacute;/g, 'ú').replace(/&ntilde;/g, 'ñ').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
  .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();

export const config = { path: '/api/carozzi' };

export default async function handler() {
  if (cache && Date.now() - cacheTs < 3600000) return json(cache);
  const p = await permitido();
  if (!p.ok) return json({ ok: false, bloqueado: 'robots', error: 'La página de Carozzi no permite leerla en automático (robots.txt)', url: URL_PAG });
  try {
    const r = await fetch(URL_PAG, { headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'es-CL,es;q=0.9' }, signal: AbortSignal.timeout(9000) });
    if (!r.ok) return json({ ok: false, error: 'La página de Carozzi respondió ' + r.status, estado: r.status, url: URL_PAG }, 502);
    const t = texto(await r.text());
    // Solo la parte de precios (desde "Precio del Trigo" hasta el pie)
    const i = t.search(/Precio\s+(del\s+)?Trigo/i), parte = (i >= 0 ? t.slice(i) : t).slice(0, 15000);
    const resp = { ok: true, url: URL_PAG, texto: parte, largo: parte.length, ts: Date.now() };
    cache = resp; cacheTs = Date.now();
    return json(resp);
  } catch (e) {
    return json({ ok: false, error: 'No se pudo leer la página de Carozzi: ' + (e.message || e), url: URL_PAG }, 502);
  }
}
