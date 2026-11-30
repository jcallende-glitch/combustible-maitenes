// Netlify Function (v2): /api/bolsa?id=trigo|maiz|canola|soya|diesel|brent|gas — indicadores de bolsa para 📈 Mercados.
// Para cada instrumento entrega el precio actual (contrato continuo), los contratos futuros de los próximos 18 meses
// (curva) y la historia mensual de 5 años (cierres), ya convertidos a una unidad útil (US$/t, US$/litro…).
// Fuente: cotizaciones de las bolsas (CME, ICE, NYMEX; con ~10 minutos de retraso) leídas desde Yahoo Finance, como
// /api/trigo. No necesita clave. Caché de 3 horas por instrumento.
// ?id=maiz&fecha=AAAA-MM-DD: cierre del contrato continuo ese día (o el último día hábil antes), para registros con fecha pasada.
// ?id=maiz&promedios=1&desde=AAAA-MM: promedio mensual de los cierres diarios desde ese mes (para precios que son promedios del mes).

export const config = { path: '/api/bolsa' };

const BU_TRIGO = 36.7437, BU_MAIZ = 39.3680, BU_SOYA = 36.7437, GALON = 3.78541;
export const INSTR = {
  trigo: { nombre: 'Trigo HRW Kansas City (CME)', cont: 'KE=F', raiz: 'KE', bolsa: 'CBT', meses: [3, 5, 7, 9, 12], conv: v => v / 100 * BU_TRIGO, unidad: 'US$/t', orig: '¢/bushel' },
  maiz: { nombre: 'Maíz Chicago (CME)', cont: 'ZC=F', raiz: 'ZC', bolsa: 'CBT', meses: [3, 5, 7, 9, 12], conv: v => v / 100 * BU_MAIZ, unidad: 'US$/t', orig: '¢/bushel' },
  soya: { nombre: 'Soya Chicago (CME)', cont: 'ZS=F', raiz: 'ZS', bolsa: 'CBT', meses: [1, 3, 5, 7, 8, 9, 11], conv: v => v / 100 * BU_SOYA, unidad: 'US$/t', orig: '¢/bushel' },
  canola: { nombre: 'Canola ICE (Winnipeg)', cont: 'RS=F', raiz: 'RS', bolsa: 'NYB', meses: [1, 3, 5, 7, 11], conv: v => v, unidad: 'CAD/t', orig: 'CAD/t' },
  diesel: { nombre: 'Diésel ULSD Nueva York (NYMEX)', cont: 'HO=F', raiz: 'HO', bolsa: 'NYM', meses: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], conv: v => v / GALON, unidad: 'US$/litro', orig: 'US$/galón' },
  brent: { nombre: 'Petróleo Brent (ICE)', cont: 'BZ=F', raiz: null, conv: v => v, unidad: 'US$/barril', orig: 'US$/barril' },
  azucar: { nombre: 'Azúcar N°11 (ICE)', cont: 'SB=F', raiz: 'SB', bolsa: 'NYB', meses: [3, 5, 7, 10], conv: v => v * 22.0462, unidad: 'US$/t', orig: '¢/libra' },
  gas: { nombre: 'Gas natural Henry Hub (NYMEX)', cont: 'NG=F', raiz: 'NG', bolsa: 'NYM', meses: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], conv: v => v, unidad: 'US$/MMBtu', orig: 'US$/MMBtu' },
};
const LETRAS = 'FGHJKMNQUVXZ';   // enero … diciembre
const cache = {};
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
const r2 = v => Math.round(v * 1000) / 1000;

async function chart(simbolo, rango, intervalo, periodo) {
  const q = periodo ? `period1=${periodo[0]}&period2=${periodo[1]}&interval=${intervalo}` : `range=${rango}&interval=${intervalo}`;
  const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(simbolo)}?${q}`, { headers: { 'User-Agent': 'Mozilla/5.0 (ControlLosMaitenes)', Accept: 'application/json' }, signal: AbortSignal.timeout(6000) });
  if (!r.ok) throw new Error(`${simbolo}: respuesta ${r.status}`);
  const j = await r.json(), res = j && j.chart && j.chart.result && j.chart.result[0];
  if (!res || !res.meta || !(res.meta.regularMarketPrice > 0)) throw new Error(`${simbolo}: sin precio`);
  return res;
}

export default async function handler(req) {
  const id = new URL(req.url).searchParams.get('id') || '', I = INSTR[id];
  if (!I) return json({ ok: false, error: 'Instrumento desconocido' }, 400);
  const sp = new URL(req.url).searchParams, fecha = sp.get('fecha') || '';
  if (sp.get('promedios')) {
    const desde = sp.get('desde') || '';
    if (!/^\d{4}-\d{2}$/.test(desde)) return json({ ok: false, error: 'Indica desde=AAAA-MM' }, 400);
    const k = id + '|prom|' + desde; if (cache[k] && Date.now() - cache[k].ts < 3 * 3600000) return json(cache[k]);
    try {
      const h = await chart(I.cont, '', '1d', [Math.floor(new Date(desde + '-01T00:00:00Z').getTime() / 1000), Math.floor(Date.now() / 1000)]);
      const ts = h.timestamp || [], c = ((h.indicators || {}).quote || [{}])[0].close || [], suma = {};
      ts.forEach((t, i) => { if (!(c[i] > 0)) return; const m = new Date(t * 1000).toISOString().slice(0, 7); (suma[m] = suma[m] || [0, 0])[0] += c[i]; suma[m][1]++; });
      const meses = Object.fromEntries(Object.entries(suma).map(([m, [a, n]]) => [m, r2(I.conv(a / n))]));
      const resp = { ok: true, id, nombre: I.nombre, unidad: I.unidad, meses, fuente: `${I.nombre}, promedio mensual de cierres (Yahoo Finance)`, ts: Date.now() };
      cache[k] = resp; return json(resp);
    } catch (e) { return json({ ok: false, error: e.message }, 502); }
  }
  if (fecha) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return json({ ok: false, error: 'Fecha no válida' }, 400);
    const k = id + '|' + fecha; if (cache[k]) return json(cache[k]);
    try {
      const t = Math.floor(new Date(fecha + 'T23:59:59Z').getTime() / 1000), h = await chart(I.cont, '', '1d', [t - 12 * 86400, t]);
      const ts = h.timestamp || [], c = ((h.indicators || {}).quote || [{}])[0].close || [];
      let i = ts.length - 1; while (i >= 0 && !(c[i] > 0)) i--;
      if (i < 0) return json({ ok: false, error: 'Sin cierre para esa fecha' }, 404);
      const resp = { ok: true, id, nombre: I.nombre, unidad: I.unidad, fecha: new Date(ts[i] * 1000).toISOString().slice(0, 10), valor: r2(I.conv(c[i])), orig: c[i], fuente: `${I.nombre}, cierre (Yahoo Finance)` };
      cache[k] = resp; return json(resp);
    } catch (e) { return json({ ok: false, error: e.message }, 502); }
  }
  if (cache[id] && Date.now() - cache[id].ts < 3 * 3600000) return json(cache[id]);
  try {
    // Precio actual e historia mensual de 5 años (contrato continuo)
    const h = await chart(I.cont, '5y', '1mo'), m = h.meta;
    const t = h.timestamp || [], c = ((h.indicators || {}).quote || [{}])[0].close || [];
    const historia = t.map((ts, i) => ({ mes: new Date(ts * 1000).toISOString().slice(0, 7), valor: c[i] > 0 ? r2(I.conv(c[i])) : null })).filter(x => x.valor != null);
    const frente = { valor: r2(I.conv(m.regularMarketPrice)), orig: m.regularMarketPrice, fecha: new Date((m.regularMarketTime || 0) * 1000).toISOString().slice(0, 10) };
    // Curva de futuros de los próximos 18 meses
    const contratos = [];
    if (I.raiz) {
      const hoy = new Date(), lista = [];
      for (let i = 0; i < 18; i++) {
        const d = new Date(hoy.getFullYear(), hoy.getMonth() + i, 1), mm = d.getMonth() + 1;
        if (I.meses.includes(mm)) lista.push({ mes: `${d.getFullYear()}-${String(mm).padStart(2, '0')}`, simbolo: `${I.raiz}${LETRAS[mm - 1]}${String(d.getFullYear()).slice(2)}.${I.bolsa}` });
      }
      const res = await Promise.allSettled(lista.map(x => chart(x.simbolo, '5d', '1d')));
      res.forEach((r, i) => { if (r.status === 'fulfilled') { const mt = r.value.meta; contratos.push({ mes: lista[i].mes, simbolo: lista[i].simbolo, valor: r2(I.conv(mt.regularMarketPrice)), orig: mt.regularMarketPrice, fecha: new Date((mt.regularMarketTime || 0) * 1000).toISOString().slice(0, 10) }); } });
    }
    const resp = { ok: true, id, nombre: I.nombre, unidad: I.unidad, orig: I.orig, frente, contratos, historia, fuente: `${I.nombre}, vía Yahoo Finance (~10 min de retraso)`, ts: Date.now() };
    cache[id] = resp;
    return json(resp);
  } catch (e) {
    return json({ ok: false, error: e.message }, 502);
  }
}
