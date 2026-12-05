// Informe de Cerezas (lo usan /api/cerezas-informe y el cierre diario programado).
// Arma, sin librerías externas, el PDF del día (kilos por cosechero + detalle de cada entrega), el CSV de respaldo
// (mismo formato que "Guardar respaldo de este celular", se puede volver a subir a la app) y el resumen para el correo
// y el WhatsApp. Envía el correo con Brevo (clave en Netlify: BREVO_API_KEY y CEREZAS_REMITENTE) y el WhatsApp con
// CallMeBot (el mismo número de los avisos del combustible).

export const PROYECTO = 'combustible-los-maitenes';
const API_KEY = 'AIzaSyAVsios3N97MQVPJLC94qEOXGJNmKzK9RI';   // clave pública de Firebase (la misma de la app)
const FS = `https://firestore.googleapis.com/v1/projects/${PROYECTO}/databases/(default)/documents`;
const ZONA = 'America/Santiago';

export const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
const conTiempo = ms => (typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined);

// ─────────────── Fechas y números (hora de Chile) ───────────────
export const horaLocalChile = (t = Date.now()) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: ZONA, hour: '2-digit', hourCycle: 'h23' }).format(new Date(t)));
export const diaChile = (t = Date.now()) => new Intl.DateTimeFormat('en-CA', { timeZone: ZONA, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));
const horaChile = (t, seg) => new Date(t).toLocaleTimeString('es-CL', { timeZone: ZONA, hour: '2-digit', minute: '2-digit', second: seg ? '2-digit' : undefined, hourCycle: 'h23' });
const diaLargo = dia => { const [a, m, d] = dia.split('-'); return `${d}-${m}-${a}`; };
const kg = (v, dec = 2) => (Number(v) || 0).toLocaleString('es-CL', { minimumFractionDigits: dec, maximumFractionDigits: dec });
const gramos = v => v == null || v === '' || !isFinite(v) ? '' : (Math.round(Number(v) * 10000) / 10).toLocaleString('es-CL', { maximumFractionDigits: 1 }) + ' g';
const r2 = v => Math.round(v * 100) / 100;
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const cmpEs = (a, b) => String(a || '').localeCompare(String(b || ''), 'es', { numeric: true, sensitivity: 'base' });

// ─────────────── Firestore por REST (sin librerías) ───────────────
function desdeValor(v) {
  if (!v) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return Date.parse(v.timestampValue);
  if ('mapValue' in v) return desdeCampos(v.mapValue.fields || {});
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(desdeValor);
  return null;
}
const desdeCampos = f => Object.fromEntries(Object.entries(f || {}).map(([k, v]) => [k, desdeValor(v)]));
function aValor(v) {
  if (v == null) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(aValor) } };
  if (typeof v === 'object') return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, aValor(x)])) } };
  return { stringValue: String(v) };
}
export async function fsGet(ruta) {
  const r = await fetch(`${FS}/${ruta}?key=${API_KEY}`, { signal: conTiempo(6000) });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Firestore ${r.status} al leer ${ruta}`);
  return desdeCampos((await r.json()).fields);
}
export async function fsPatch(ruta, datos) {
  const mask = Object.keys(datos).map(k => 'updateMask.fieldPaths=' + encodeURIComponent(k)).join('&');
  const r = await fetch(`${FS}/${ruta}?key=${API_KEY}&${mask}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: Object.fromEntries(Object.entries(datos).map(([k, v]) => [k, aValor(v)])) }), signal: conTiempo(6000) });
  if (!r.ok) throw new Error(`Firestore ${r.status} al guardar ${ruta}`);
}
const filtroDia = dia => ({ from: [{ collectionId: 'cerezas_pesadas' }], where: { fieldFilter: { field: { fieldPath: 'dia' }, op: 'EQUAL', value: { stringValue: dia } } } });
export async function fsContarDia(dia) {
  const r = await fetch(`${FS}:runAggregationQuery?key=${API_KEY}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ structuredAggregationQuery: { structuredQuery: filtroDia(dia), aggregations: [{ alias: 'n', count: {} }] } }), signal: conTiempo(8000) });
  if (!r.ok) throw new Error(`Firestore ${r.status} al contar las pesadas`);
  const j = await r.json(), f = j && j[0] && j[0].result && j[0].result.aggregateFields;
  return f && f.n ? Number(desdeValor(f.n)) : 0;
}
export async function fsPesadasDia(dia) {
  const r = await fetch(`${FS}:runQuery?key=${API_KEY}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ structuredQuery: filtroDia(dia) }), signal: conTiempo(20000) });
  if (!r.ok) throw new Error(`Firestore ${r.status} al leer las pesadas`);
  return (await r.json()).filter(x => x.document).map(x => Object.assign({ id: x.document.name.split('/').pop() }, desdeCampos(x.document.fields)));
}

async function fsQuery(q, ms = 6000) {
  const r = await fetch(`${FS}:runQuery?key=${API_KEY}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ structuredQuery: q }), signal: conTiempo(ms) });
  if (!r.ok) throw new Error(`Firestore ${r.status}`);
  return (await r.json()).filter(x => x.document).map(x => Object.assign({ id: x.document.name.split('/').pop() }, desdeCampos(x.document.fields)));
}
const igualDia = (col, dia) => ({ from: [{ collectionId: col }], where: { fieldFilter: { field: { fieldPath: 'dia' }, op: 'EQUAL', value: { stringValue: dia } } } });

// ─────────────── Resumen: promedio por persona, balanzas y faltas ───────────────
const minutoChile = t => { const [h, m] = new Intl.DateTimeFormat('en-GB', { timeZone: ZONA, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(t)).split(':').map(Number); return h * 60 + m; };
// Acumulado del día por hora (kilos, entregas y personas distintas hasta el final de cada hora), para comparar los días
// siguientes "a la misma hora". Se guarda en cerezas_resumen/{dia} con cada informe.
export function acumuladoPorHora(pesadas) {
  const ps = pesadas.filter(p => !p.anulada && p.ts).sort((a, b) => a.ts - b.ts), porHora = {}, vistos = new Set();
  let kgA = 0, nA = 0, i = 0;
  for (let h = 0; h < 24; h++) {
    while (i < ps.length && minutoChile(ps[i].ts) < (h + 1) * 60) { kgA += Number(ps[i].neto) || 0; nA++; vistos.add(ps[i].cosecheroId || ps[i].cod || ps[i].nombre); i++; }
    if (nA) porHora[String(h)] = { kg: r2(kgA), n: nA, personas: vistos.size };
  }
  return porHora;
}
// Valor acumulado de un día anterior a la misma hora (minuto del día), interpolando entre horas
function aLaHora(porHora, min) {
  const h = Math.floor(min / 60), frac = (min % 60) / 60, a = porHora[String(h - 1)] || ultimoAntes(porHora, h - 1), b = porHora[String(h)] || a;
  if (!b && !a) return null;
  const A = a || { kg: 0, n: 0, personas: 0 }, B = b || A;
  return { kg: A.kg + (B.kg - A.kg) * frac, personas: A.personas + (B.personas - A.personas) * frac, n: (A.n || 0) + ((B.n || 0) - (A.n || 0)) * frac };
}
// ── 🔮 Estimación del cierre (JC, 05-12-2026: "según lo cosechado hasta ese momento, cuántos bins y kilos saldrían hasta las
//    12:30, 13:30 y 14:00, como terminó la cosecha"; "debería considerar cómo baja la producción más tarde: algunos se van, otros se
//    ponen más lentos; puede sacar estimaciones de días anteriores"). Ritmo de la última hora de cada celular (hasta su última
//    subida: así se suma lo que pesó y todavía no sube) × lo que rindió, desde esta misma hora hasta cada hora, la última hora de
//    cosecha en los días anteriores (hasta 7). Sin días anteriores, el mismo ritmo. El mismo cálculo está en cerezas.html y en el informe. ──
const ESTIM_DEF = ['12:30', '13:30', '14:00'];
const hm2min = s => { const m = /^(\d{1,2})(?:[:.h](\d{2}))?$/.exec(String(s == null ? '' : s).trim()); return m && Number(m[1]) < 24 && Number(m[2] || 0) < 60 ? Number(m[1]) * 60 + Number(m[2] || 0) : null; };
const horasEstim = v => { const l = (Array.isArray(v) ? v : ESTIM_DEF).map(String).filter(s => hm2min(s) != null); return l.length ? l : ESTIM_DEF; };
export function estimarCierre({ ps, ahora, minDe, aLa, subidas, horas, hist, llen }) {
  const minA = minDe(ahora), obj = horas.map(h => ({ h, min: hm2min(h) })).filter(o => o.min != null && o.min > minA).sort((a, b) => a.min - b.min);
  const ok = ps.filter(p => !p.anulada && p.ts && p.ts <= ahora); if (!ok.length || !obj.length) return null;
  if (ahora - Math.min(...ok.map(p => p.ts)) < 20 * 60000) return { temprano: true };
  const H1 = 3600000, porD = new Map(); ok.forEach(p => { const k = p.dispositivo || p.balanza || p.pesador || '?'; if (!porD.has(k)) porD.set(k, []); porD.get(k).push(p); });
  let kgB = 0, nB = 0, rK = 0, rN = 0, pK = 0, pN = 0;
  porD.forEach((l, k) => {
    const kgD = l.reduce((a, p) => a + (Number(p.neto) || 0), 0), ult = Math.max(...l.map(p => p.ts)), ini = Math.min(...l.map(p => p.ts)), sub = Number(subidas && subidas.get(k)) || 0;
    // Si ese celular partió hace menos de una hora, la ventana parte un llenado de bandeja antes de su primera entrega
    const hasta = Math.min(ahora, Math.max(ult, sub)), w0 = hasta - H1 < ini ? ini - (llen > 0 ? llen : 25) * 60000 : hasta - H1, hs = Math.max(hasta - w0, 15 * 60000) / H1;
    const w = l.filter(p => p.ts > hasta - H1), rk = w.reduce((a, p) => a + (Number(p.neto) || 0), 0) / hs, rn = w.length / hs, falta = (ahora - hasta) / H1;
    kgB += kgD; nB += l.length; rK += rk; rN += rn; pK += rk * falta; pN += rn * falta;
  });
  const cero = { kg: 0, n: 0 };
  const H = (hist || []).filter(h => h && h.porHora).sort((a, b) => a.dia < b.dia ? 1 : -1).map(h => {
    const a = aLa(h.porHora, minA), b = aLa(h.porHora, minA - 60) || cero; if (!a) return null; const rk = a.kg - b.kg, rn = (a.n || 0) - (b.n || 0); if (!(rk > 0) || !(rn > 0)) return null;
    return { dia: h.dia, f: obj.map(o => { const t = aLa(h.porHora, o.min) || a; return { k: Math.max(0, t.kg - a.kg) / rk, n: Math.max(0, (t.n || 0) - (a.n || 0)) / rn }; }) };
  }).filter(Boolean).slice(0, 7);
  const prom = l => l.reduce((x, y) => x + y, 0) / l.length, kA = kgB + pK, nA = nB + pN;
  const filas = obj.map((o, i) => { const hrs = (o.min - minA) / 60, mk = H.length ? prom(H.map(h => h.f[i].k)) : hrs, mn = H.length ? prom(H.map(h => h.f[i].n)) : hrs;
    return { h: o.h, min: o.min, kg: kA + rK * mk, n: Math.round(nA + rN * mn), kgLin: kA + rK * hrs, nLin: Math.round(nA + rN * hrs), factor: hrs ? mk / hrs : 1 }; });
  return { filas, rK, rN, pK, pN, kgB, nB, nHist: H.length, dias: H.map(h => h.dia) };
}
// Lo que se sabe de cada celular: hasta su última subida (o hasta que se vio en línea sin nada pendiente)
function subidasDe(celulares, dia, diaDe) {
  const m = new Map(); (celulares || []).forEach(c => { if (!c || !c.id) return; const hoy = t => t && diaDe(Number(t)) === dia ? Number(t) : 0; m.set(c.id, Math.max(hoy(c.ultimaSubida), Number(c.pendientes) ? 0 : hoy(c.visto))); }); return m;
}
const txtRitmo = f => { const d = (1 - f) * 100; return Math.abs(d) < 1 ? 'se mantuvo' : (d > 0 ? 'bajó ' : 'subió ') + Math.round(Math.abs(d)) + ' %'; };
function ultimoAntes(porHora, h) { for (let k = h; k >= 0; k--) if (porHora[String(k)]) return porHora[String(k)]; return null; }
// Llenado de bandeja y kg por hora cosechada del día (mismo cálculo que el informe y Reportes), para el tablero de la temporada
function metricasTiempo(ps, pausa = 60) {
  const porC = new Map(), gaps = [], por = [];
  ps.slice().sort((a, b) => (a.ts || 0) - (b.ts || 0)).forEach(p => { const k = p.cosecheroId || p.cod || p.nombre; if (!porC.has(k)) porC.set(k, []); porC.get(k).push(p); });
  porC.forEach(l => { const g = []; l.forEach((p, i) => { if (i) { const v = ((p.ts || 0) - (l[i - 1].ts || 0)) / 60000; if (v >= 0 && v <= pausa) g.push(v); } }); gaps.push(...g); por.push({ n: l.length, kg: l.reduce((a, p) => a + (Number(p.neto) || 0), 0), g }); });
  const prom = l => l.length ? l.reduce((a, b) => a + b, 0) / l.length : null, llenado = prom(gaps);
  let h = 0, kgH = 0; por.forEach(x => { const m = prom(x.g) ?? llenado; if (m) { h += x.n * m / 60; kgH += x.kg; } });
  return { llenado, kgHora: h ? kgH / h : null };
}
export async function guardarResumen(dia, pesadas, pausa) {
  const ps = pesadas.filter(p => !p.anulada);
  if (!ps.length) return;
  try {
    const prev = await fsGet('cerezas_resumen/' + dia);
    if (prev && (prev.n || 0) > ps.length) return;   // un celular con menos datos no pisa lo que ya estaba
    await fsPatch('cerezas_resumen/' + dia, { dia, n: ps.length, kg: r2(ps.reduce((a, p) => a + (Number(p.neto) || 0), 0)), personas: new Set(ps.map(p => p.cosecheroId || p.cod || p.nombre)).size, porHora: acumuladoPorHora(ps), ...(m => ({ llenado: m.llenado == null ? null : r2(m.llenado), kgHora: m.kgHora == null ? null : r2(m.kgHora) }))(metricasTiempo(ps, Number(pausa) || 60)), ts: Date.now() });
  } catch (e) { console.warn('guardarResumen', e.message); }
}
// Lo que el informe necesita además de las pesadas: sobrepesos y avisos de escalera del día, días anteriores y ajustes
// cliente (opcional): { sp: [...], esc: [...] } lo que ya tiene el celular que envía (sobrepesos y avisos de escalera del
// día); se junta con lo que se lee de Firestore, así el informe no depende solo de esa lectura.
export async function datosResumen(dia, cfg, cliente) {
  const [sp, cos, cels, hist] = await Promise.all([
    fsQuery(igualDia('cerezas_sobrepesos', dia), 8000).catch(e => { console.warn('sobrepesos', e.message); return null; }),
    fsQuery({ from: [{ collectionId: 'cerezas_cosecheros' }], select: { fields: ['nombre', 'numero', 'cuadrilla', 'avisosEscalera', 'escalera', 'codigo'].map(fieldPath => ({ fieldPath })) } }, 8000).catch(e => { console.warn('cosecheros', e.message); return null; }),
    fsQuery({ from: [{ collectionId: 'cerezas_celulares' }] }, 8000).catch(e => { console.warn('celulares', e.message); return null; }),
    fsQuery({ from: [{ collectionId: 'cerezas_resumen' }], where: { fieldFilter: { field: { fieldPath: 'dia' }, op: 'LESS_THAN', value: { stringValue: dia } } }, orderBy: [{ field: { fieldPath: 'dia' }, direction: 'DESCENDING' }], limit: 14 }, 8000).catch(e => { console.warn('resumen', e.message); return null; }),
  ]);
  const cl = cliente || {}, txt = v => v == null ? '' : String(v).slice(0, 120), num = v => (v == null || v === '' || !isFinite(Number(v))) ? null : Number(v);
  const spCli = Array.isArray(cl.sp) ? cl.sp.slice(0, 3000).filter(x => x && x.dia === dia).map(x => ({ id: txt(x.id), tipo: txt(x.tipo), dia, ts: num(x.ts), cod: txt(x.cod), cosecheroId: txt(x.cosecheroId), nombre: txt(x.nombre), numero: num(x.numero), cuadrilla: txt(x.cuadrilla) })) : null;
  let sobrepesos = sp;
  if (spCli) { const m = new Map((sp || []).map(x => [x.id, x])); spCli.forEach(x => { if (x.id && !m.has(x.id)) m.set(x.id, x); }); sobrepesos = [...m.values()]; }
  // Avisos de escalera del día, en una sola lista (de Firestore y del celular, sin repetir)
  const esc = new Map(), clave = a => `${a.cosecheroId}|${a.ts}|${a.tipo}`;
  (cos || []).forEach(c => (Array.isArray(c.avisosEscalera) ? c.avisosEscalera : []).filter(a => a && (a.dia === dia || (a.ts && diaChile(a.ts) === dia))).forEach(a => { const x = { cosecheroId: c.id, nombre: c.nombre, numero: c.numero, cuadrilla: c.cuadrilla, tipo: a.tipo, ts: a.ts }; esc.set(clave(x), x); }));
  if (Array.isArray(cl.esc)) cl.esc.slice(0, 3000).filter(a => a && a.dia === dia).forEach(a => { const x = { cosecheroId: txt(a.cosecheroId), nombre: txt(a.nombre), numero: num(a.numero), cuadrilla: txt(a.cuadrilla), tipo: txt(a.tipo), ts: num(a.ts) }; if (!esc.has(clave(x))) esc.set(clave(x), x); });
  // Celulares: lo de Firestore, más lo que manda el celular que envía (su última subida es la más reciente)
  let celulares = cels ? cels.slice() : null;
  if (cl.dispositivo && num(cl.miSubida)) {
    celulares = celulares || []; const yo = celulares.find(c => c.id === cl.dispositivo);
    if (yo) { if (!(Number(yo.ultimaSubida) >= num(cl.miSubida))) { yo.ultimaSubida = num(cl.miSubida); yo.pendientes = num(cl.miPend) || 0; } }
    else celulares.push({ id: txt(cl.dispositivo), alias: txt(cl.alias), pesador: txt(cl.por), ultimaSubida: num(cl.miSubida), pendientes: num(cl.miPend) || 0, dia });
  }
  // Para ordenar la lista: escalera y tarjeta de cada cosechero, cuadrillas (contratista) y el orden elegido
  const infoCos = {}; (cos || []).forEach(c => { if (c && c.id) infoCos[c.id] = { escalera: num(c.escalera), codigo: txt(c.codigo) }; });
  return { sobrepesos, escaleras: cos == null && !Array.isArray(cl.esc) ? null : [...esc.values()], historial: hist, ajustes: (cfg && cfg.ajustes) || {}, celulares,
    infoCos, cuadrillas: (cfg && Array.isArray(cfg.cuadrillas)) ? cfg.cuadrillas : [], orden: (cfg && cfg.informe && cfg.informe.orden) || 'num' };
}

// ─────────────── Pesadas ───────────────
export const COLS = ['id', 'dia', 'ts', 'numero', 'nombre', 'cod', 'cosecheroId', 'cuadrilla', 'cuartel', 'variedad', 'especie', 'envase', 'tara', 'bruto', 'neto', 'netoBalanza', 'pesador', 'balanza', 'dispositivo', 'anulada', 'obs', 'aviso', 'sobrepeso', 'desbloqueo'];
const NUMEROS = ['ts', 'numero', 'tara', 'bruto', 'neto', 'sobrepeso'];
export function limpiarPesada(o) {
  const p = {};
  COLS.forEach(k => {
    const v = o[k];
    if (NUMEROS.includes(k)) { const n = v == null || v === '' ? null : Number(v); p[k] = isFinite(n) ? n : null; }
    else if (k === 'netoBalanza' || k === 'anulada') p[k] = v === true || v === 'true';
    else p[k] = v == null ? '' : String(v).slice(0, k === 'obs' ? 600 : 120);
  });
  return p;
}
// Desde lo que manda la app: { cols: [...], filas: [[...], ...] }
export function pesadasDeFilas(cols, filas, dia) {
  if (!Array.isArray(cols) || !Array.isArray(filas)) return [];
  return filas.filter(Array.isArray).map(f => { const o = {}; cols.forEach((k, i) => { o[k] = f[i]; }); return limpiarPesada(o); })
    .filter(p => p.id && p.dia === dia && p.ts && p.neto != null);
}

// ─────────────── PDF mínimo (Helvetica, A4) ───────────────
const W_REG = [278,278,355,556,556,889,667,222,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,222,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
const W_BOLD = [278,333,474,556,556,889,722,278,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,278,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];
const WIN = { '€': 0x80, '‚': 0x82, '„': 0x84, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97 };
const ANCHO_ESP = { '…': 1000, '–': 556, '—': 1000, '•': 350, '°': 400, 'º': 365, 'ª': 370, '¿': 611, '¡': 333, '·': 278, ' ': 278 };
// Texto a la codificación de Helvetica (WinAnsi): tildes y ñ quedan; emojis y otros signos se omiten
function aWin(t) {
  let s = '';
  for (const ch of String(t == null ? '' : t)) {
    const c = ch.codePointAt(0);
    if (c >= 32 && c <= 126) s += ch;
    else if (c === 0xA0) s += ' ';
    else if (c > 0xA0 && c <= 0xFF) s += String.fromCharCode(c);
    else if (WIN[ch]) s += String.fromCharCode(WIN[ch]);
    else if (c < 32) s += ' ';
    else { const b = ch.normalize('NFD')[0], bc = b.codePointAt(0); if (bc >= 32 && bc <= 126) s += b; }
  }
  return s;
}
function ancho(t, bold, size) {
  const tabla = bold ? W_BOLD : W_REG; let w = 0;
  for (const ch of String(t)) {
    const c = ch.codePointAt(0);
    if (c >= 32 && c <= 126) w += tabla[c - 32];
    else if (ANCHO_ESP[ch]) w += ANCHO_ESP[ch];
    else { const b = ch.normalize('NFD')[0].codePointAt(0); w += b >= 32 && b <= 126 ? tabla[b - 32] : 556; }
  }
  return w * size / 1000;
}
function recortar(t, max, bold, size) {
  t = String(t == null ? '' : t);
  if (ancho(t, bold, size) <= max) return t;
  while (t.length > 1 && ancho(t + '…', bold, size) > max) t = t.slice(0, -1);
  return t.trimEnd() + '…';
}
const cadenaPdf = t => '(' + aWin(t).replace(/[\\()]/g, m => '\\' + m) + ')';
const n2 = v => (Math.round(v * 100) / 100).toString();

class Pdf {
  constructor() { this.paginas = []; this.alto = 841.89; this.anchoPag = 595.28; this.m = 36; this.nueva(); }
  nueva() { this.ops = []; this.paginas.push(this.ops); this.y = this.alto - this.m; }
  texto(x, y, t, o = {}) {
    const size = o.size || 9, bold = !!o.bold, t0 = String(t == null ? '' : t).replace(/→/g, '->');
    let s = o.max ? recortar(t0, o.max, bold, size) : t0;
    if (o.der) x -= ancho(s, bold, size);
    const col = o.color || [0, 0, 0];
    this.ops.push(`${col.map(n2).join(' ')} rg BT /${bold ? 'F2' : 'F1'} ${size} Tf ${n2(x)} ${n2(y)} Td ${cadenaPdf(s)} Tj ET`);
  }
  rect(x, y, w, h, gris) { this.ops.push(`${n2(gris)} g ${n2(x)} ${n2(y)} ${n2(w)} ${n2(h)} re f`); }
  rectColor(x, y, w, h, col) { this.ops.push(`${col.map(n2).join(' ')} rg ${n2(x)} ${n2(y)} ${n2(w)} ${n2(h)} re f`); }
  linea(x1, y1, x2, y2, gris = 0.8, grosor = 0.5) { this.ops.push(`${n2(gris)} G ${n2(grosor)} w ${n2(x1)} ${n2(y1)} m ${n2(x2)} ${n2(y2)} l S`); }
  // Si no caben h puntos más en la página, salta a una nueva
  espacio(h) { if (this.y - h < this.m + 18) { this.nueva(); return true; } return false; }
  // Tabla con encabezado repetido en cada página. cols: [{ t, w, der }]; filas: { c: [...], estilo: 'grupo' | 'sub' | 'total', rojo }
  tabla(cols, filas, o = {}) {
    const size = o.size || 8.5, alto = size + 5.5, x0 = this.m;
    const enc = () => {
      this.rect(x0, this.y - alto + 2, cols.reduce((a, c) => a + c.w, 0), alto, 0.88);
      let x = x0; cols.forEach(c => { this.texto(c.der ? x + c.w - 3 : x + 3, this.y - alto + 5.5, c.t, { size, bold: true, der: c.der, max: c.w - 6 }); x += c.w; });
      this.y -= alto;
    };
    this.espacio(alto * 3); enc();
    filas.forEach(f => {
      if (this.espacio(alto)) enc();
      const total = cols.reduce((a, c) => a + c.w, 0), bold = !!f.estilo;
      if (f.estilo === 'grupo') this.rect(x0, this.y - alto + 2, total, alto, 0.95);
      if (f.estilo === 'total') this.rect(x0, this.y - alto + 2, total, alto, 0.9);
      if (f.rojo) this.rectColor(x0, this.y - alto + 2, total, alto, [0.99, 0.91, 0.91]);
      if (f.estilo === 'grupo' && f.texto) this.texto(x0 + 3, this.y - alto + 5.5, f.texto, { size, bold: true, max: total - 6 });
      else { let x = x0; cols.forEach((c, i) => { const v = f.c[i]; if (v !== '' && v != null) this.texto(c.der ? x + c.w - 3 : x + 3, this.y - alto + 5.5, v, { size, bold: bold || !!f.rojo, der: c.der, max: c.w - 6, color: f.rojo ? [0.69, 0.11, 0.11] : undefined }); x += c.w; }); }
      this.y -= alto;
      if (f.estilo === 'sub') { this.linea(x0, this.y + 1.5, x0 + total, this.y + 1.5, 0.6, 0.6); this.y -= 3; }
    });
    this.y -= 6;
  }
  // Párrafo que se corta en varias líneas si no cabe en el ancho
  parrafo(t, o = {}) {
    const size = o.size || 9, max = o.max || (this.anchoPag - 2 * this.m), bold = !!o.bold, lineas = [];
    let l = '';
    String(t || '').split(/\s+/).forEach(p => { const c = l ? l + ' ' + p : p; if (ancho(c, bold, size) > max && l) { lineas.push(l); l = p; } else l = c; });
    if (l) lineas.push(l);
    lineas.forEach((x, i) => { if (i) this.y -= size + 3; this.texto(this.m, this.y, x, Object.assign({}, o, { max: undefined })); });
  }
  titulo(t, size = 11) { this.espacio(size + 30); this.y -= size + 4; this.texto(this.m, this.y, t, { size, bold: true, color: [0.55, 0.07, 0.17] }); this.y -= 8; }
  bytes(pie) {
    const N = this.paginas.length, objs = [];
    objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
    objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
    objs[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
    const kids = [];
    this.paginas.forEach((ops, i) => {
      const pg = 5 + i * 2, ct = pg + 1; kids.push(`${pg} 0 R`);
      const t = aWin(pie(i + 1, N)), x = this.anchoPag - this.m - ancho(t, false, 7);
      const contenido = ops.join('\n') + `\n0.45 0.45 0.45 rg BT /F1 7 Tf ${n2(x)} 20 Td ${cadenaPdf(pie(i + 1, N))} Tj ET`;
      objs[pg] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${this.anchoPag} ${this.alto}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${ct} 0 R >>`;
      objs[ct] = `<< /Length ${contenido.length} >>\nstream\n${contenido}\nendstream`;
    });
    objs[2] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${N} >>`;
    let out = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n'; const off = [];
    for (let i = 1; i < objs.length; i++) { off[i] = out.length; out += `${i} 0 obj\n${objs[i]}\nendobj\n`; }
    const xref = out.length;
    out += `xref\n0 ${objs.length}\n0000000000 65535 f \n` + off.slice(1).map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('');
    out += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, 'latin1');
  }
}

// ─────────────── Informe ───────────────
const COLS_CSV = ['id', 'dia', 'hora', 'ts', 'numero', 'nombre', 'cod', 'cosecheroId', 'cuadrilla', 'cuartel', 'variedad', 'especie', 'envase', 'tara', 'bruto', 'neto', 'netoBalanza', 'pesador', 'balanza', 'subida', 'anulada', 'obs', 'aviso'];
const celdaCsv = v => { const t = v == null ? '' : String(v); return /[;"\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
const MOTIVOS = { auto: 'envío automático', manual: 'envío manual', cierre: 'cierre del día', salida: 'al salir un pesador' };

export function armarInforme({ dia, pesadas, por, alias, motivo, ahora = Date.now(), extra }) {
  const todas = pesadas.slice().sort((a, b) => (a.ts || 0) - (b.ts || 0)), ps = todas.filter(p => !p.anulada);
  const conObs = todas.filter(p => p.anulada || p.obs || p.aviso);
  const totKg = r2(ps.reduce((a, p) => a + (Number(p.neto) || 0), 0));
  const llave = p => p.cosecheroId || p.cod || p.nombre;
  const porCos = new Map(), porCua = new Map(), porPes = new Map();
  ps.forEach(p => {
    const k = llave(p);
    if (!porCos.has(k)) porCos.set(k, { id: p.cosecheroId || '', cod: p.cod || '', numero: p.numero, nombre: p.nombre, cuadrilla: p.cuadrilla, n: 0, kg: 0, ps: [] });
    const c = porCos.get(k); c.n++; c.kg += Number(p.neto) || 0; c.ps.push(p); if (p.numero) c.numero = p.numero; if (p.cuadrilla) c.cuadrilla = p.cuadrilla;
    const kc = (p.cuartel || 'Sin cuartel') + '|' + (p.variedad || '');
    if (!porCua.has(kc)) porCua.set(kc, { cuartel: p.cuartel || 'Sin cuartel', variedad: p.variedad || '', n: 0, kg: 0 });
    const u = porCua.get(kc); u.n++; u.kg += Number(p.neto) || 0;
    const kp = p.pesador || '—';
    if (!porPes.has(kp)) porPes.set(kp, { pesador: kp, n: 0, kg: 0 });
    const w = porPes.get(kp); w.n++; w.kg += Number(p.neto) || 0;
  });
  // Orden de la lista (Configuración → Envío automático → "Ordenar cosecheros por"; pedido de JC, 03-12-2026)
  const ORDENES = { num: 'N° de cosechero', kgDesc: 'kilos, de más a menos', kgAsc: 'kilos, de menos a más', alfa: 'orden alfabético', contratista: 'contratista', tarjeta: 'N° de tarjeta', escalera: 'N° de escalera' };
  const ex0 = extra || {}, orden = ORDENES[ex0.orden] ? ex0.orden : 'num', infoC = ex0.infoCos || {}, nrm = v => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  const contratistaDe = cu => { const q = (ex0.cuadrillas || []).find(x => x && nrm(x.nombre) === nrm(cu)); return q ? (q.contratista || (q.tipo === 'contratista' ? q.nombre : '')) || '' : ''; };
  const numTarj = cod => { const s = String(cod || '').trim(), m = /^LM-(\d+)$/i.exec(s); if (m) return 'M-' + m[1]; const n = /(\d{5})\s*$/.exec(s); return n ? n[1] : ''; };
  const tarjDe = c => numTarj((infoC[c.id] && infoC[c.id].codigo) || c.cod), escDe = c => Number(infoC[c.id] && infoC[c.id].escalera) || 0;
  const clTarj = c => { const t = tarjDe(c); if (!t) return 9e9; const m = /^M-(\d+)$/.exec(t); return m ? 1e6 + Number(m[1]) : Number(t); };
  const porNum = (a, b) => (a.numero || 1e9) - (b.numero || 1e9) || cmpEs(a.nombre, b.nombre);
  const cmpOrden = { kgDesc: (a, b) => b.kg - a.kg || porNum(a, b), kgAsc: (a, b) => a.kg - b.kg || porNum(a, b), alfa: (a, b) => cmpEs(a.nombre, b.nombre) || (a.numero || 1e9) - (b.numero || 1e9),
    contratista: (a, b) => { const ca = contratistaDe(a.cuadrilla), cb = contratistaDe(b.cuadrilla); return (!ca) - (!cb) || cmpEs(ca, cb) || cmpEs(a.cuadrilla || '', b.cuadrilla || '') || porNum(a, b); },
    tarjeta: (a, b) => clTarj(a) - clTarj(b) || porNum(a, b), escalera: (a, b) => (escDe(a) || 1e9) - (escDe(b) || 1e9) || porNum(a, b) }[orden] || porNum;
  const cos = [...porCos.values()].sort(cmpOrden);
  const datoOrden = c => orden === 'tarjeta' ? (tarjDe(c) || 'sin tarjeta') : orden === 'escalera' ? (escDe(c) ? 'esc. ' + escDe(c) : 'sin escalera') : '';
  // Filas de grupo por contratista (con personas y kilos) antes de su gente
  const conGrupos = (lista, fila, grupo) => { const out = []; lista.forEach((c, i) => { if (orden === 'contratista' && (i === 0 || contratistaDe(lista[i - 1].cuadrilla) !== contratistaDe(c.cuadrilla))) { const ct = contratistaDe(c.cuadrilla), gr = lista.filter(y => contratistaDe(y.cuadrilla) === ct); out.push(grupo(`${ct ? 'Contratista ' + ct : 'Sin contratista'} · ${gr.length} ${gr.length === 1 ? 'persona' : 'personas'} · ${kg(gr.reduce((a, y) => a + y.kg, 0))} kg`)); } out.push(fila(c)); }); return out; };
  const cua = [...porCua.values()].sort((a, b) => cmpEs(a.cuartel, b.cuartel));
  const pes = [...porPes.values()].sort((a, b) => cmpEs(a.pesador, b.pesador));
  const celulares = new Set(ps.map(p => p.dispositivo).filter(Boolean)).size;
  const hhmm = horaChile(ahora), fecha = diaLargo(dia), cierre = motivo === 'cierre';
  const envia = cierre ? 'el cierre automático del día' : [por, alias].filter(Boolean).join(' · ') || 'la app';
  const etiqueta = c => (c.numero ? '#' + c.numero + ' · ' : '') + (c.nombre || '');

  // ── Resumen (pedido de JC, 01-12-2026): promedio por persona (y contra los días anteriores a la misma hora),
  //    kilos y % por balanza, y faltas por tipo marcadas en cada persona ──
  const ex = extra || {}, prom = cos.length ? totKg / cos.length : 0, minAhora = minutoChile(ahora);
  const hist = (ex.historial || []).filter(h => h && h.porHora && h.dia < dia).map(h => { const v = aLaHora(h.porHora, minAhora); return v && v.personas > 0 ? { dia: h.dia, prom: v.kg / v.personas } : null; }).filter(Boolean);
  const promHist = hist.length ? hist.reduce((a, h) => a + h.prom, 0) / hist.length : null;
  const difHist = promHist ? (prom - promHist) / promHist * 100 : null;
  const pctTxt = v => (v >= 0 ? '+' : '') + v.toLocaleString('es-CL', { maximumFractionDigits: 1 }) + '%';
  const txtComp = !ps.length ? '' : promHist != null ? `${pctTxt(difHist)} frente al promedio de ${hist.length} ${hist.length === 1 ? 'día anterior' : 'días anteriores'} a la misma hora (${kg(promHist, 1)} kg por persona)` : 'Todavía no hay días anteriores para comparar a esta hora (se guardan desde hoy).';
  // Cada balanza va con su celular: se agrupa por celular (si las balanzas no tienen nombre propio, todas se llaman igual)
  const porBal = new Map();
  ps.forEach(p => { const k = p.dispositivo || p.balanza || p.pesador || 'sin balanza'; if (!porBal.has(k)) porBal.set(k, { nombres: new Set(), n: 0, kg: 0, pesadores: new Set() }); const b = porBal.get(k); b.n++; b.kg += Number(p.neto) || 0; if (p.pesador) b.pesadores.add(p.pesador); if (p.balanza) b.nombres.add(p.balanza); });
  const bal = [...porBal.values()].map(b => Object.assign(b, { nom: [...b.nombres].join(' / ') || 'Balanza' })).sort((a, b) => b.kg - a.kg);
  bal.forEach(b => { b.balanza = bal.filter(x => x.nom === b.nom).length > 1 ? `${b.nom} · ${[...b.pesadores].join(', ') || 'celular'}` : b.nom; });
  // Faltas por persona
  const aj = ex.ajustes || {}, spCfg = aj.sobrepeso || {}, castigoEn = spCfg.castigoEn == null ? 3 : Number(spCfg.castigoEn) || 0, castigoPct = spCfg.castigoPct == null ? 50 : Number(spCfg.castigoPct) || 0;
  const fal = new Map(), falDe = (k, nombre, numero, cuadrilla) => { if (!fal.has(k)) fal.set(k, { nombre: nombre || '', numero: numero || '', cuadrilla: cuadrilla || '', sp: 0, tiempo: 0, huerto: 0, carro: 0, desb: 0, rap: 0 }); const f = fal.get(k); if (!f.nombre && nombre) f.nombre = nombre; if (!f.numero && numero) f.numero = numero; if (!f.cuadrilla && cuadrilla) f.cuadrilla = cuadrilla; return f; };
  const infoCos = k => { const c = porCos.get(k); return c ? [c.nombre, c.numero, c.cuadrilla] : []; };
  (ex.sobrepesos || []).filter(x => x.tipo !== 'perdon' && x.dia === dia).forEach(x => { const k = x.cosecheroId || x.cod; falDe(k, ...(infoCos(k).length ? infoCos(k) : [x.nombre])).sp++; });
  const spPes = new Map(); ps.forEach(p => { const v = Number(p.sobrepeso) || 0; if (v > 0) spPes.set(llave(p), (spPes.get(llave(p)) || 0) + v); });
  spPes.forEach((v, k) => { const c = porCos.get(k), f = falDe(k, c && c.nombre, c && c.numero, c && c.cuadrilla); if (v > f.sp) f.sp = v; });
  ps.filter(p => /antes de tiempo/.test(p.aviso || '')).forEach(p => { falDe(llave(p), p.nombre, p.numero, p.cuadrilla).tiempo++; });
  ps.filter(p => p.desbloqueo).forEach(p => { falDe(llave(p), p.nombre, p.numero, p.cuadrilla).desb++; });   // tiempo desbloqueado con causa: se informa, no es falta
  (ex.escaleras || []).forEach(a => { const f = falDe(a.cosecheroId, a.nombre, a.numero, a.cuadrilla); if (a.tipo === 'carro') f.carro++; else f.huerto++; });
  // Entregas a menos de X min de la anterior de la misma persona (todas las balanzas), aunque el tiempo mínimo esté apagado
  const tCfg = aj.tiempo || {}, X = tCfg.alertaMin == null ? 10 : Number(tCfg.alertaMin) || 0, rapidas = [], gapDe = new Map(), rapSet = new Set();
  cos.forEach(c => c.ps.forEach((p, i) => { if (!i) return; const ant = c.ps[i - 1], gap = ((p.ts || 0) - (ant.ts || 0)) / 60000; gapDe.set(p, gap); if (X > 0 && gap < X) { rapidas.push({ c, p, ant, gap }); rapSet.add(p); falDe(llave(p), c.nombre, c.numero, c.cuadrilla).rap++; } }));
  const fmtMinI = m => (Math.round(m * 10) / 10).toLocaleString('es-CL', { maximumFractionDigits: 1 });
  // Indicadores generales (pedido de JC, 02-12-2026): kilos del día, promedio por persona, llenado de bandeja (minutos entre
  // entregas de cada persona; las pausas largas no cuentan) y kilos por bandeja
  const pausa = Number(tCfg.maxMin) || 60, gapsOk = [...gapDe.values()].filter(g => g >= 0 && g <= pausa);
  const llenado = gapsOk.length ? gapsOk.reduce((a, g) => a + g, 0) / gapsOk.length : null, kgBandeja = ps.length ? totKg / ps.length : 0;
  // Kg por hora cosechada (JC, 03-12-2026: "no toda la gente trabaja el día completo en las mismas horas"): horas de cada
  // persona = sus entregas × su llenado de bandeja (sin pausas de más de "maxMin"); con una sola entrega, el llenado de todos.
  cos.forEach(c => { const g = c.ps.slice(1).map(p => gapDe.get(p)).filter(v => v != null && v >= 0 && v <= pausa), m = g.length ? g.reduce((a, b) => a + b, 0) / g.length : llenado; c.horas = m ? c.n * m / 60 : 0; c.kgh = c.horas ? c.kg / c.horas : null; });
  const hTot = cos.reduce((a, c) => a + c.horas, 0), kgHora = hTot ? cos.filter(c => c.horas).reduce((a, c) => a + c.kg, 0) / hTot : null;
  const fKgh = v => v != null ? kg(v, 1) : '—';
  // Bins del día (JC, 03-12-2026: "cada bin tiene 24 bandejas; arriba en el resumen cuántos bins llevamos al día, por ejemplo
  // 9 bins completos y un bin con 10 bandejas, para tener claro que no se nos queden bins ni bandejas en el huerto al terminar")
  const bpb = (v => v >= 1 && v <= 100 ? Math.round(v) : 24)(Number(aj.bandejasPorBin)), binsC = Math.floor(ps.length / bpb), bandS = ps.length % bpb;
  const txtBins = `${binsC} ${binsC === 1 ? 'bin completo' : 'bins completos'}${bandS ? ` y 1 con ${bandS} ${bandS === 1 ? 'bandeja' : 'bandejas'}` : ''} (${ps.length} bandejas, bins de ${bpb})`;
  // 🔮 Estimación del cierre (solo en los informes de hoy, antes de la última hora)
  const E = !cierre && dia === diaChile(ahora) && ps.length ? estimarCierre({ ps, ahora, minDe: minutoChile, aLa: aLaHora, subidas: subidasDe(ex.celulares, dia, diaChile), horas: horasEstim(aj.estimHoras), hist: (ex.historial || []).filter(h => h && h.porHora && h.dia < dia), llen: llenado }) : null;
  const EF = E && E.filas ? E.filas : null, binsE = n => { const c = Math.floor(n / bpb), r = n % bpb; return r ? `${c} bins + ${r} band.` : `${c} bins`; }, kg0 = v => kg(v, 0);
  const txtEstim = EF ? EF.map(f => `${f.h} ≈ ${kg0(f.kg)} kg (${binsE(f.n)})`).join(' · ') : '';
  const notaEstim = EF ? `ritmo de la última hora ${kg0(E.rK)} kg/h${E.nHist ? `; en ${E.nHist} ${E.nHist === 1 ? 'día anterior' : 'días anteriores'}, desde esta hora hasta las ${EF[EF.length - 1].h} el ritmo ${txtRitmo(EF[EF.length - 1].factor)} (sin bajar serían ${kg0(EF[EF.length - 1].kgLin)} kg)` : '; sin días anteriores, se supone el mismo ritmo'}${E.pK >= 1 ? `; incluye ≈ ${kg0(E.pK)} kg pesados y aún no subidos` : ''}` : '';
  const KPIS = [['Kilos cosechados', kg(totKg) + ' kg'], ['Promedio por persona', ps.length ? kg(prom, 1) + ' kg' : '—'], ['Llenado de bandeja', llenado != null ? fmtMinI(llenado) + ' min' : '—'], ['Kg por bandeja', ps.length ? kg(kgBandeja, 2) + ' kg' : '—'], ['Kg por hora cosechada', kgHora != null ? kg(kgHora, 1) + ' kg' : '—']];
  const txtKpis = `${kg(totKg)} kg cosechados · ${kg(prom, 1)} kg por persona · llenado de bandeja ${llenado != null ? fmtMinI(llenado) + ' min' : '—'} · ${kg(kgBandeja, 2)} kg por bandeja · ${fKgh(kgHora)} kg por hora cosechada`;
  const faltas = [...fal.entries()].map(([k, f]) => Object.assign({ k, castigo: castigoEn > 0 && castigoPct > 0 && f.sp >= castigoEn }, f)).sort((a, b) => (Number(a.numero) || 1e9) - (Number(b.numero) || 1e9) || cmpEs(a.nombre, b.nombre));
  const totF = faltas.reduce((t, f) => ({ sp: t.sp + f.sp, tiempo: t.tiempo + f.tiempo, huerto: t.huerto + f.huerto, carro: t.carro + f.carro, desb: t.desb + f.desb, rap: t.rap + f.rap, castigo: t.castigo + (f.castigo ? 1 : 0) }), { sp: 0, tiempo: 0, huerto: 0, carro: 0, desb: 0, rap: 0, castigo: 0 });
  const nF = totF.sp + totF.tiempo + totF.huerto + totF.carro + totF.rap, sinDatosSp = ex.sobrepesos == null, sinDatosEsc = ex.escaleras == null;
  const plural = (n, a, b) => `${n} ${n === 1 ? a : b}`;
  const tiposF = [totF.sp ? plural(totF.sp, 'sobrepeso', 'sobrepesos') : '', totF.tiempo ? plural(totF.tiempo, 'entrega antes de tiempo', 'entregas antes de tiempo') : '', totF.huerto ? plural(totF.huerto, 'escalera botada en el huerto', 'escaleras botadas en el huerto') : '', totF.carro ? plural(totF.carro, 'escalera no subida al carro', 'escaleras no subidas al carro') : '', totF.rap ? plural(totF.rap, `entrega a menos de ${X} min de la anterior`, `entregas a menos de ${X} min de la anterior`) : ''].filter(Boolean);
  const conF = faltas.filter(f => f.sp + f.tiempo + f.huerto + f.carro + f.rap > 0), conFalta = conF.length;   // los tiempos desbloqueados con causa no son falta
  const txtFaltas = (nF ? `${plural(nF, 'falta', 'faltas')} de ${plural(conFalta, 'persona', 'personas')}: ${tiposF.join(', ')}${totF.castigo ? ` · ${plural(totF.castigo, 'persona', 'personas')} con castigo de tiempo (+${castigoPct}%)` : ''}` : 'Sin faltas registradas.')
    + (totF.desb ? ` · ${plural(totF.desb, 'tiempo desbloqueado', 'tiempos desbloqueados')} con causa (ver observaciones)` : '');
  const marca = f => [f.sp ? 'S' + f.sp : '', f.tiempo ? 'T' + f.tiempo : '', f.huerto ? 'H' + f.huerto : '', f.carro ? 'C' + f.carro : '', f.rap ? 'R' + f.rap : '', f.desb ? 'D' + f.desb : '', f.castigo ? '+' + castigoPct + '%' : ''].filter(Boolean).join(' ');
  const marcaDe = k => { const f = fal.get(k); return f ? marca(Object.assign({ castigo: castigoEn > 0 && castigoPct > 0 && f.sp >= castigoEn }, f)) : ''; };
  // Última subida de cada celular y cuántos minutos antes de este informe (pedido de JC, 02-12-2026)
  const dispHoy = new Set(todas.map(p => p.dispositivo).filter(Boolean));
  const txtMin = m => m < 1 ? 'menos de 1 min' : m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + (m % 60) + ' min';
  const cels = dia !== diaChile(ahora) ? [] : (ex.celulares || []).filter(c => c && ((c.dia === dia && (Number(c.cargasHoy) > 0 || c.balanza || c.balanzaAsignada)) || dispHoy.has(c.id)))
    .map(c => { const sub = c.ultimaSubida && diaChile(Number(c.ultimaSubida)) === dia ? Number(c.ultimaSubida) : 0; return { nombre: c.alias || c.modelo || 'Celular', pesador: c.pesador || '', sub, min: sub ? Math.max(0, Math.round((ahora - sub) / 60000)) : null, pend: Number(c.pendientes) || 0 }; })
    .sort((a, b) => cmpEs(a.pesador || a.nombre, b.pesador || b.nombre));
  const lineaCel = c => `${c.pesador || c.nombre}${c.pesador && c.nombre !== 'Celular' ? ' (' + c.nombre + ')' : ''}: ${c.sub ? `subió a las ${horaChile(c.sub)}, ${txtMin(c.min)} antes de este informe` : 'no ha subido hoy'} · ${c.pend ? c.pend + ' por subir' : 'nada pendiente'}`;
  const LEYENDA = `S = sobrepeso · T = entrega antes de tiempo · H = escalera botada en el huerto · C = escalera no subida al carro${X > 0 && totF.rap ? ` · R = entrega a menos de ${X} min de la anterior` : ''}${totF.desb ? ' · D = tiempo desbloqueado con causa (no es falta)' : ''}${castigoPct ? ` · +${castigoPct}% = castigo de tiempo` : ''}`;

  // PDF
  const pdf = new Pdf();
  pdf.y -= 10; pdf.texto(pdf.m, pdf.y, 'Cerezas · Los Maitenes', { size: 16, bold: true, color: [0.55, 0.07, 0.17] });
  pdf.y -= 18; pdf.texto(pdf.m, pdf.y, `Registro del día ${fecha}` + (cierre ? ' · cierre del día' : ''), { size: 12, bold: true });
  pdf.y -= 13; pdf.texto(pdf.m, pdf.y, `Acumulado hasta las ${hhmm}: todo lo subido a la app por los celulares. Generado por ${envia}${cierre ? '' : ` (${MOTIVOS[motivo] || motivo})`}.`, { size: 8, color: [0.35, 0.35, 0.35], max: 523 });
  pdf.y -= 36;
  KPIS.forEach(([t, v], i) => {
    const W5 = 528 / KPIS.length, x = pdf.m + i * W5; pdf.rect(x, pdf.y - 8, W5 - 8, 32, 0.94);
    pdf.texto(x + 7, pdf.y + 12, t, { size: 7.5, color: [0.35, 0.35, 0.35], max: W5 - 14 }); pdf.texto(x + 7, pdf.y - 2, v, { size: 13, bold: true, max: W5 - 14 });
  });
  pdf.y -= 22; pdf.texto(pdf.m, pdf.y, `${ps.length} entregas · ${cos.length} cosecheros · ${celulares} ${celulares === 1 ? 'celular' : 'celulares'} · llenado de bandeja = minutos entre entregas de cada persona (no cuenta pausas de más de ${pausa} min)`, { size: 7.5, color: [0.35, 0.35, 0.35], max: 523 });
  if (ps.length) { pdf.y -= 14; pdf.texto(pdf.m, pdf.y, 'Bins: ' + txtBins, { size: 10, bold: true }); }
  if (EF) {
    pdf.y -= 14; pdf.texto(pdf.m, pdf.y, 'Estimación:', { size: 9.5, bold: true });
    EF.forEach((f, i) => { if (i) pdf.y -= 12; pdf.texto(pdf.m + 64, pdf.y, `hasta las ${f.h}${i === EF.length - 1 ? ' (término)' : ''}: ~ ${kg0(f.kg)} kg · ${binsE(f.n)} (${f.n} bandejas)`, { size: 9.5, bold: i === EF.length - 1, max: 455 }); });
    const pal = notaEstim.replace(/≈/g, '~').split(' '), lin = [''];
    pal.forEach(w => { if ((lin[lin.length - 1] + ' ' + w).length > 140) lin.push(w); else lin[lin.length - 1] = (lin[lin.length - 1] + ' ' + w).trim(); });
    lin.forEach((l, i) => { pdf.y -= 10; pdf.texto(pdf.m, pdf.y, i ? l : l.charAt(0).toUpperCase() + l.slice(1), { size: 7.5, color: [0.35, 0.35, 0.35], max: 523 }); });
  }
  if (cels.length) {
    pdf.y -= 15; pdf.texto(pdf.m, pdf.y, `Última subida de cada celular (informe de las ${hhmm}):`, { size: 9, bold: true });
    cels.forEach(c => { pdf.y -= 11.5; pdf.texto(pdf.m + 8, pdf.y, lineaCel(c), { size: 8.5, bold: !c.sub || c.pend > 0, color: !c.sub || c.pend > 0 || c.min > 30 ? [0.7, 0.1, 0.1] : [0.15, 0.15, 0.15], max: 515 }); });
    pdf.y -= 11; pdf.texto(pdf.m + 8, pdf.y, 'Lo que un celular pesó después de su última subida todavía no está en este informe.', { size: 7.5, color: [0.35, 0.35, 0.35], max: 515 });
    pdf.y -= 4;
  }
  pdf.y -= 8;
  if (!ps.length) { pdf.titulo('Sin pesadas'); pdf.y -= 6; pdf.texto(pdf.m, pdf.y, 'Todavía no hay pesadas subidas a la app este día.', { size: 9 }); }
  else {
    pdf.titulo(`Resumen hasta las ${hhmm}`);
    pdf.y -= 4; pdf.texto(pdf.m, pdf.y, `Promedio por persona: ${kg(prom, 1)} kg`, { size: 12, bold: true });
    pdf.texto(pdf.m + 260, pdf.y, `(${cos.length} personas · ${(ps.length / cos.length).toLocaleString('es-CL', { maximumFractionDigits: 1 })} entregas c/u · ${kg(totKg / ps.length, 2)} kg por entrega)`, { size: 8, color: [0.35, 0.35, 0.35], max: 263 });
    pdf.y -= 13; pdf.parrafo(txtComp, { size: 8.5, color: difHist == null ? [0.35, 0.35, 0.35] : difHist >= 0 ? [0.1, 0.45, 0.2] : [0.7, 0.1, 0.1] });
    if (hist.length) { pdf.y -= 11; pdf.texto(pdf.m, pdf.y, 'Días anteriores a esta hora: ' + hist.slice(0, 7).map(h => `${diaLargo(h.dia).slice(0, 5)} ${kg(h.prom, 1)} kg`).join(' · '), { size: 7.5, color: [0.35, 0.35, 0.35], max: 523 }); }
    pdf.y -= 6;
    pdf.titulo('Por balanza', 10);
    pdf.tabla([{ t: 'Balanza', w: 120 }, { t: 'Pesador', w: 170 }, { t: 'Entregas', w: 60, der: true }, { t: 'Kilos netos', w: 93, der: true }, { t: '% del total', w: 80, der: true }],
      bal.map(b => ({ c: [b.balanza, [...b.pesadores].join(', '), String(b.n), kg(b.kg), totKg ? (b.kg / totKg * 100).toLocaleString('es-CL', { maximumFractionDigits: 1 }) + '%' : ''] })).concat([{ c: ['Total', '', String(ps.length), kg(totKg), '100%'], estilo: 'total' }]));
    pdf.titulo('Faltas', 10);
    pdf.y -= 2; pdf.parrafo(txtFaltas, { size: 9, bold: !!nF, color: nF ? [0.7, 0.1, 0.1] : [0.1, 0.45, 0.2] });
    if (sinDatosSp || sinDatosEsc) { pdf.y -= 11; pdf.texto(pdf.m, pdf.y, `(No se pudieron leer ${[sinDatosSp ? 'los sobrepesos' : '', sinDatosEsc ? 'los avisos de escalera' : ''].filter(Boolean).join(' ni ')} para este informe.)`, { size: 7.5, color: [0.35, 0.35, 0.35] }); }
    pdf.y -= 8;
    if (conF.length) pdf.tabla([{ t: 'N°', w: 28, der: true }, { t: 'Nombre y apellido', w: 132 }, { t: 'Cuadrilla', w: 66 }, { t: 'Sobrepeso', w: 50, der: true }, { t: 'Antes de t.', w: 52, der: true }, { t: `< ${X} min`, w: 50, der: true }, { t: 'Esc. huerto', w: 50, der: true }, { t: 'Esc. carro', w: 47, der: true }, { t: 'Castigo', w: 48 }],
      conF.map(f => ({ c: [f.numero ? String(f.numero) : '', f.nombre, f.cuadrilla || '', f.sp ? String(f.sp) : '', f.tiempo ? String(f.tiempo) : '', f.rap ? String(f.rap) : '', f.huerto ? String(f.huerto) : '', f.carro ? String(f.carro) : '', f.castigo ? '+' + castigoPct + '%' : ''] })), { size: 8 });
    if (rapidas.length) {
      pdf.titulo(`Entregas a menos de ${X} min de la anterior (${rapidas.length})`, 10);
      pdf.tabla([{ t: 'N°', w: 30, der: true }, { t: 'Nombre y apellido', w: 160 }, { t: 'Anterior', w: 125 }, { t: 'Esta entrega', w: 125 }, { t: 'Minutos', w: 40, der: true }, { t: 'Kilos', w: 43, der: true }],
        rapidas.map(x => ({ c: [x.c.numero ? String(x.c.numero) : '', x.c.nombre || '', horaChile(x.ant.ts) + (x.ant.pesador ? ' · ' + x.ant.pesador : ''), horaChile(x.p.ts) + (x.p.pesador ? ' · ' + x.p.pesador : ''), fmtMinI(x.gap), kg(x.p.neto)] })), { size: 8 });
    }
    pdf.titulo('Por cuartel');
    pdf.tabla([{ t: 'Cuartel', w: 200 }, { t: 'Variedad', w: 160 }, { t: 'Entregas', w: 70, der: true }, { t: 'Kilos netos', w: 93, der: true }],
      cua.map(u => ({ c: [u.cuartel, u.variedad, String(u.n), kg(u.kg)] })).concat([{ c: ['Total', '', String(ps.length), kg(totKg)], estilo: 'total' }]));
    pdf.titulo(`Kilos por cosechero (ordenado por ${ORDENES[orden]})`);
    if (nF || totF.desb) { pdf.y -= 2; pdf.parrafo('Faltas: ' + LEYENDA, { size: 7, color: [0.35, 0.35, 0.35] }); pdf.y -= 8; }
    pdf.tabla([{ t: 'N°', w: 34, der: true }, { t: 'Nombre y apellido', w: 170 }, { t: 'Cuadrilla', w: 72 }, { t: 'Entregas', w: 50, der: true }, { t: 'Kilos netos', w: 66, der: true }, { t: 'Kg/hora', w: 51, der: true }, { t: 'Faltas', w: 80 }],
      conGrupos(cos, c => ({ c: [c.numero ? String(c.numero) : '', c.nombre + (datoOrden(c) ? ' · ' + datoOrden(c) : ''), c.cuadrilla || '', String(c.n), kg(c.kg), fKgh(c.kgh), marcaDe(llave(c.ps[0]))] }), t => ({ c: [], estilo: 'grupo', texto: t })).concat([{ c: ['', 'Total', '', String(ps.length), kg(totKg), fKgh(kgHora), nF ? String(nF) : ''], estilo: 'total' }]));
    pdf.nueva();
    pdf.titulo('Detalle de cada entrega, por cosechero');
    pdf.y -= 2; pdf.texto(pdf.m, pdf.y, `"Desde ant." = minutos desde su entrega anterior (cualquier balanza).${X > 0 ? ` En rojo: a menos de ${X} min de la anterior.` : ''}`, { size: 7.5, color: X > 0 && rapidas.length ? [0.69, 0.11, 0.11] : [0.35, 0.35, 0.35], max: 523 }); pdf.y -= 8;
    const filas = [];
    cos.forEach(c => {
      filas.push({ estilo: 'grupo', texto: etiqueta(c) + (c.cuadrilla ? ' · cuadrilla ' + c.cuadrilla : '') });
      c.ps.forEach(p => filas.push({ c: [horaChile(p.ts, true) + (p.obs ? ' *' : '') + (p.aviso ? ' !' : ''), p.cuartel || '', p.envase || '', kg(p.bruto), gramos(p.tara), kg(p.neto), gapDe.has(p) ? fmtMinI(gapDe.get(p)) : '', p.pesador || ''], rojo: rapSet.has(p) }));
      filas.push({ c: ['', '', `${c.n} ${c.n === 1 ? 'entrega' : 'entregas'}`, '', '', kg(c.kg), '', ''], estilo: 'sub' });
    });
    pdf.tabla([{ t: 'Hora', w: 52 }, { t: 'Cuartel', w: 95 }, { t: 'Envase', w: 80 }, { t: 'Bruto kg', w: 55, der: true }, { t: 'Tara', w: 48, der: true }, { t: 'Neto kg', w: 55, der: true }, { t: 'Desde ant.', w: 50, der: true }, { t: 'Pesador', w: 88 }], filas, { size: 8 });
  }
  if (conObs.length) {
    pdf.titulo('Observaciones: correcciones, anuladas, tiempos desbloqueados y entregas antes de tiempo');
    pdf.y -= 2; pdf.texto(pdf.m, pdf.y, '* = con observación · ! = antes del tiempo mínimo (o tiempo desbloqueado, con su causa). Las anuladas no suman en ningún total.', { size: 7.5, color: [0.35, 0.35, 0.35] }); pdf.y -= 8;
    pdf.tabla([{ t: 'Hora', w: 45 }, { t: 'Cosechero', w: 120 }, { t: 'Neto kg', w: 50, der: true }, { t: 'Estado', w: 50 }, { t: 'Detalle', w: 258 }],
      conObs.map(p => ({ c: [horaChile(p.ts), p.nombre || '', kg(p.neto), p.anulada ? 'anulada' : 'válida', [p.obs, p.aviso].filter(Boolean).join(' · ')] })), { size: 7.5 });
  }
  const pdfBuf = pdf.bytes((i, n) => `Cerezas Los Maitenes · ${fecha} · generado ${hhmm} · página ${i} de ${n}`);

  // CSV de respaldo (se puede subir en Configuración → Respaldos → Subir respaldo de un celular)
  const coma = v => v == null ? '' : String(v).replace('.', ',');
  const csv = '﻿' + COLS_CSV.join(';') + '\n' + todas.map(p => COLS_CSV.map(k => k === 'hora' ? horaChile(p.ts, true) : k === 'subida' ? 'sí' : k === 'anulada' ? (p.anulada ? 'sí' : '') : ['tara', 'bruto', 'neto'].includes(k) ? coma(p[k]) : p[k]).map(celdaCsv).join(';')).join('\n');

  // Correo
  const td = 'padding:4px 8px;border-bottom:1px solid #eee', th = 'padding:5px 8px;background:#f3ece6;text-align:left', der = ';text-align:right';
  const filaH = (cs, b) => `<tr>${cs.map((v, i) => `<td style="${td}${typeof v === 'object' ? der : ''}${b ? ';font-weight:bold' : ''}">${esc(typeof v === 'object' ? v.n : v)}</td>`).join('')}</tr>`;
  const tablaH = (cab, filas) => `<table style="border-collapse:collapse;font-size:13px;margin:6px 0 16px">${'<tr>' + cab.map(c => `<th style="${th}${c.startsWith('>') ? der : ''}">${esc(c.replace(/^>/, ''))}</th>`).join('') + '</tr>'}${filas.join('')}</table>`;
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;color:#222;max-width:680px">
<h2 style="color:#8c1230;margin:0 0 4px">🍒 Cerezas · ${esc(fecha)}${cierre ? ' · cierre del día' : ''}</h2>
<div style="color:#666;font-size:13px;margin-bottom:12px">Registro acumulado hasta las ${esc(hhmm)} (todo lo subido a la app por los celulares). Generado por ${esc(envia)}.</div>
${cels.length ? `<div style="font-size:13px;margin-bottom:12px"><b>📱 Última subida de cada celular:</b><br>${cels.map(c => `<span style="color:${!c.sub || c.pend > 0 || c.min > 30 ? '#b01c1c' : '#222'}">${esc(lineaCel(c))}</span>`).join('<br>')}</div>` : ''}
<table style="border-collapse:separate;border-spacing:6px 0;margin:0 -6px 6px"><tr>${KPIS.map(([t, v]) => `<td style="background:#f3efeb;border-radius:8px;padding:8px 12px;vertical-align:top"><div style="font-size:11px;color:#666">${esc(t)}</div><div style="font-size:17px;font-weight:bold">${esc(v)}</div></td>`).join('')}</tr></table>
${ps.length ? `<div style="font-size:15px;font-weight:bold;margin:2px 0 4px">📦 Bins: ${esc(txtBins)}</div>` : ''}${EF ? `<div style="font-size:14px;font-weight:bold;margin:2px 0 0">🔮 Estimación: ${esc(txtEstim)}</div><div style="font-size:12px;color:#666;margin-bottom:4px">${esc(notaEstim.charAt(0).toUpperCase() + notaEstim.slice(1))}</div>` : ''}<div style="font-size:12px;color:#666;margin-bottom:14px">${ps.length} entregas · ${cos.length} cosecheros · ${celulares} ${celulares === 1 ? 'celular' : 'celulares'} · llenado de bandeja = minutos entre entregas de cada persona (sin pausas de más de ${pausa} min)</div>
${ps.length ? `<div style="background:#f7f3ef;border-radius:8px;padding:10px 12px;margin-bottom:14px;font-size:14px"><b>Promedio por persona: ${esc(kg(prom, 1))} kg</b> <span style="color:#666;font-size:12px">(${cos.length} personas)</span><br><span style="color:${difHist == null ? '#666' : difHist >= 0 ? '#1a7a33' : '#b01c1c'}">${esc(txtComp)}</span><br>
<b>Por balanza:</b> ${bal.map(b => `${esc(b.balanza)} ${esc(kg(b.kg, 1))} kg (${totKg ? (b.kg / totKg * 100).toLocaleString('es-CL', { maximumFractionDigits: 1 }) : 0}%)`).join(' · ')}<br>
<b style="color:${nF ? '#b01c1c' : '#1a7a33'}">${esc(txtFaltas)}</b></div>
${conF.length ? `<b>Personas con faltas</b>${tablaH(['>N°', 'Nombre y apellido', 'Cuadrilla', '>Sobrepeso', '>Antes de tiempo', `>Menos de ${X} min`, '>Esc. huerto', '>Esc. carro', 'Castigo'], conF.map(f => filaH([{ n: f.numero || '' }, f.nombre, f.cuadrilla || '', { n: f.sp || '' }, { n: f.tiempo || '' }, { n: f.rap || '' }, { n: f.huerto || '' }, { n: f.carro || '' }, f.castigo ? '+' + castigoPct + '%' : ''])))}` : ''}
${rapidas.length ? `<b>Entregas a menos de ${esc(X)} min de la anterior (${rapidas.length})</b>${tablaH(['>N°', 'Nombre y apellido', 'Anterior', 'Esta entrega', '>Minutos', '>Kilos'], rapidas.map(x => filaH([{ n: x.c.numero || '' }, x.c.nombre || '', horaChile(x.ant.ts) + (x.ant.pesador ? ' · ' + x.ant.pesador : ''), horaChile(x.p.ts) + (x.p.pesador ? ' · ' + x.p.pesador : ''), { n: fmtMinI(x.gap) }, { n: kg(x.p.neto) }])))}` : ''}
<b>Por cuartel</b>${tablaH(['Cuartel', 'Variedad', '>Entregas', '>Kilos netos'], cua.map(u => filaH([u.cuartel, u.variedad, { n: u.n }, { n: kg(u.kg) }])))}
${conObs.length ? `<div style="font-size:13px;margin:-8px 0 12px;color:#8a5a00">${conObs.filter(p => p.anulada).length} anuladas, ${conObs.filter(p => p.obs && !p.anulada).length} corregidas y ${conObs.filter(p => p.aviso).length} antes de tiempo: el detalle está al final del PDF.</div>` : ''}
<b>Kilos por cosechero</b> <span style="color:#666;font-size:12px">(ordenado por ${esc(ORDENES[orden])})</span>${tablaH(['>N°', 'Nombre y apellido', 'Cuadrilla', '>Entregas', '>Kilos netos', '>Kg/hora', 'Faltas'], conGrupos(cos, c => filaH([{ n: c.numero || '' }, c.nombre + (datoOrden(c) ? ' · ' + datoOrden(c) : ''), c.cuadrilla || '', { n: c.n }, { n: kg(c.kg) }, { n: fKgh(c.kgh) }, marcaDe(llave(c.ps[0]))]), t => `<tr><td colspan="7" style="background:#f6f2ee;padding:4px 6px;font-weight:bold">${esc(t)}</td></tr>`).concat([filaH(['', 'Total', '', { n: ps.length }, { n: kg(totKg) }, { n: fKgh(kgHora) }, nF ? String(nF) : ''], true)]))}${nF ? `<div style="color:#666;font-size:12px;margin:-10px 0 14px">Faltas: ${esc(LEYENDA)}</div>` : ''}` : '<p>Todavía no hay pesadas subidas a la app este día.</p>'}
<div style="color:#666;font-size:12px;border-top:1px solid #ddd;padding-top:8px">Adjuntos: <b>PDF</b> con el detalle de cada entrega de cada cosechero y <b>CSV</b> de respaldo (se abre en Excel). Si alguna vez se perdieran registros, ese CSV se puede volver a subir en Cerezas → Configuración → Respaldos → "Subir respaldo de un celular", sin duplicar nada.<br>Cada correo trae todo el día hasta esa hora: el último del día es el completo.</div></div>`;
  const texto = `Cerezas ${fecha}${cierre ? ' (cierre del día)' : ''} - acumulado hasta las ${hhmm}\n${txtKpis}${ps.length ? '\nBins: ' + txtBins : ''}${EF ? '\nEstimación: ' + txtEstim + ' (' + notaEstim + ')' : ''}\n${ps.length} entregas · ${cos.length} cosecheros\n` + (cels.length ? 'Última subida de cada celular:\n' + cels.map(lineaCel).join('\n') + '\n' : '') + (ps.length ? `Promedio por persona: ${kg(prom, 1)} kg · ${txtComp}\nPor balanza: ${bal.map(b => `${b.balanza} ${kg(b.kg, 1)} kg (${totKg ? (b.kg / totKg * 100).toLocaleString('es-CL', { maximumFractionDigits: 1 }) : 0}%)`).join(' · ')}\n${txtFaltas}\n` : '') + '\n' + cos.map(c => `${etiqueta(c)}: ${c.n} entregas, ${kg(c.kg)} kg${marcaDe(llave(c.ps[0])) ? ' · faltas ' + marcaDe(llave(c.ps[0])) : ''}`).join('\n');

  // WhatsApp (texto corto)
  const [, mes, d] = dia.split('-');
  let wsp = `🍒 Cerezas ${d}-${mes}${cierre ? ' · cierre del día' : ' · ' + hhmm}\n${kg(totKg)} kg cosechados · ${ps.length} entregas · ${cos.length} cosecheros` + (ps.length ? `\n📊 ${kg(prom, 1)} kg por persona · llenado de bandeja ${llenado != null ? fmtMinI(llenado) + ' min' : '—'} · ${kg(kgBandeja, 2)} kg por bandeja · ${fKgh(kgHora)} kg por hora cosechada\n📦 Bins: ${txtBins}` : '') + (EF ? `\n🔮 Estimado: ${txtEstim}${E.nHist ? ` (bajando como en ${E.nHist} ${E.nHist === 1 ? 'día anterior' : 'días anteriores'})` : ''}` : '');
  if (cels.length) wsp += '\n📱 ' + cels.map(c => `${c.pesador || c.nombre}: ${c.sub ? `subió ${horaChile(c.sub)} (${txtMin(c.min)} antes)` : 'no ha subido hoy'}${c.pend ? `, ${c.pend} por subir` : ''}`).join(' · ');
  if (ps.length) {
    wsp += `\n👤 Promedio por persona: ${kg(prom, 1)} kg` + (difHist != null ? ` (${pctTxt(difHist)} vs ${hist.length === 1 ? 'el día anterior' : 'días anteriores'} a esta hora)` : '');
    wsp += '\n⚖️ ' + bal.map(b => `${b.balanza}: ${kg(b.kg, 1)} kg (${totKg ? (b.kg / totKg * 100).toLocaleString('es-CL', { maximumFractionDigits: 0 }) : 0}%)`).join(' · ');
    wsp += `\n⚠️ ${txtFaltas}` + (sinDatosSp || sinDatosEsc ? ` (no se pudieron leer ${[sinDatosSp ? 'los avisos de sobrepeso' : '', sinDatosEsc ? 'los de escalera' : ''].filter(Boolean).join(' ni ')})` : '');
    if (conF.length) wsp += '\n' + conF.slice(0, 10).map(f => `${f.numero ? '#' + f.numero + ' ' : ''}${f.nombre}: ${marca(f)}`).join('\n') + (conF.length > 10 ? `\n(+${conF.length - 10} más en el PDF)` : '') + `\n(${LEYENDA})`;
    if (rapidas.length) wsp += `\n⏱️ A menos de ${X} min de la anterior:\n` + rapidas.slice(0, 10).map(x => `${x.c.numero ? '#' + x.c.numero + ' ' : ''}${x.c.nombre}: ${horaChile(x.ant.ts)} → ${horaChile(x.p.ts)} (${fmtMinI(x.gap)} min)`).join('\n') + (rapidas.length > 10 ? `\n(+${rapidas.length - 10} más en el PDF)` : '');
  }
  if (cua.length) wsp += '\n' + cua.slice(0, 8).map(u => `${u.cuartel}${u.variedad ? ' ' + u.variedad : ''}: ${kg(u.kg, 1)} kg`).join('\n') + (cua.length > 8 ? `\n(+${cua.length - 8} cuarteles más)` : '');

  const base = `cerezas_${dia}_${hhmm.replace(':', '')}`;
  return {
    dia, n: ps.length, nTotal: todas.length, kg: totKg, estimacion: EF ? EF.map(f => ({ h: f.h, kg: r2(f.kg), bandejas: f.n })) : null, cosecheros: cos.length, celulares, hhmm, prom: r2(prom), llenado: llenado == null ? null : r2(llenado), kgBandeja: r2(kgBandeja), kgHora: kgHora == null ? null : r2(kgHora), binsCompletos: binsC, bandejasSueltas: bandS, promHist: promHist == null ? null : r2(promHist), faltas: nF,
    asunto: `🍒 Cerezas ${fecha}${cierre ? ' · cierre del día' : ' · hasta las ' + hhmm}: ${kg(totKg)} kg, ${ps.length} entregas`,
    html, texto, wsp, pdf: pdfBuf, nombrePdf: base + '.pdf', csv: Buffer.from(csv, 'utf8'), nombreCsv: base + '_respaldo.csv',
  };
}

// ─────────────── Envío ───────────────
const CORREO_RE = /^[^\s@,;]+@[^\s@,;]+\.[a-z]{2,}$/i;
export const correosValidos = lista => [...new Set((Array.isArray(lista) ? lista : String(lista || '').split(/[\s,;]+/)).map(x => String(x || '').trim().toLowerCase()).filter(x => CORREO_RE.test(x)))].slice(0, 20);
export const correoListo = () => !!(process.env.BREVO_API_KEY && process.env.CEREZAS_REMITENTE);

function errorBrevo(status, j) {
  const m = String((j && (j.message || j.code)) || '');
  if (/ip/i.test(m) && /(unrecogni[sz]ed|authori[sz]ed|blocked|not allowed)/i.test(m)) return 'Brevo bloqueó la conexión desde Netlify: en Brevo entra a Configuración → Seguridad → IPs autorizadas y aprieta "Desactivar bloqueo"';
  if (status === 401 || /key not found|unauthori[sz]ed|invalid.*key/i.test(m)) return 'la clave de Brevo no sirve: revisa BREVO_API_KEY en Netlify';
  if (/sender/i.test(m)) return 'el remitente no está verificado en Brevo: revisa CEREZAS_REMITENTE en Netlify y que ese correo esté validado en Brevo (Remitentes)';
  if (/not.*activat|suspend/i.test(m)) return 'la cuenta de Brevo aún no está activada para enviar correos: ' + m;
  return `Brevo respondió ${status}${m ? ': ' + m : ''}`;
}
async function enviarCorreo(inf, correos) {
  const r = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST', signal: conTiempo(8000),
    headers: { 'api-key': process.env.BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      sender: { name: 'Cerezas Los Maitenes', email: process.env.CEREZAS_REMITENTE }, to: correos.map(email => ({ email })),
      subject: inf.asunto, htmlContent: inf.html, textContent: inf.texto,
      attachment: [{ name: inf.nombrePdf, content: inf.pdf.toString('base64') }, { name: inf.nombreCsv, content: inf.csv.toString('base64') }],
    }),
  });
  if (!r.ok) throw new Error(errorBrevo(r.status, await r.json().catch(() => null)));
}
async function enviarWsp(texto, tel, clave) {
  const r = await fetch(`https://api.callmebot.com/whatsapp.php?phone=${encodeURIComponent(tel)}&text=${encodeURIComponent(texto)}&apikey=${encodeURIComponent(clave)}`, { signal: conTiempo(8000) });
  const t = await r.text().catch(() => '');
  if (!r.ok || /apikey is invalid|error/i.test(t.replace(/<[^>]+>/g, ' ').slice(0, 2000)) && !/queued|sent/i.test(t)) throw new Error('CallMeBot no aceptó el mensaje' + (r.ok ? '' : ` (${r.status})`));
}
// Envía por los canales configurados en config/cerezas → informe. Devuelve el resultado de cada uno.
export async function enviarInforme(inf, cfgInforme) {
  const c = cfgInforme || {}, correos = correosValidos(c.correos), res = { correo: null, wsp: null, correos: correos.length };
  const tareas = [];
  if (correos.length) {
    if (!correoListo()) res.correo = { ok: false, error: 'falta configurar el correo en Netlify (BREVO_API_KEY y CEREZAS_REMITENTE)' };
    else tareas.push(enviarCorreo(inf, correos).then(() => { res.correo = { ok: true }; }, e => { res.correo = { ok: false, error: e.name === 'TimeoutError' ? 'Brevo no respondió a tiempo' : e.message }; }));
  }
  if (c.wsp && c.wspTel && c.wspKey) tareas.push(enviarWsp(inf.wsp, c.wspTel, c.wspKey).then(() => { res.wsp = { ok: true }; }, e => { res.wsp = { ok: false, error: e.name === 'TimeoutError' ? 'CallMeBot no respondió a tiempo' : e.message }; }));
  await Promise.all(tareas);
  return res;
}
// Deja el resultado en config/cerezas_envio (lo ven los administradores y lo usan los celulares para no repetir)
export async function guardarEstado(inf, res, extra) {
  const algunoOk = !!((res.correo && res.correo.ok) || (res.wsp && res.wsp.ok));
  const errores = [res.correo && !res.correo.ok ? 'Correo: ' + res.correo.error : '', res.wsp && !res.wsp.ok ? 'WhatsApp: ' + res.wsp.error : ''].filter(Boolean).join(' · ');
  const d = Object.assign({ intento: Date.now(), error: errores, reservado: 0, reservadoPor: '' }, extra || {});
  if (algunoOk) Object.assign(d, { ultimo: Date.now(), dia: inf.dia, n: inf.n, nTotal: inf.nTotal, kg: inf.kg, correoOk: !!(res.correo && res.correo.ok), wspOk: !!(res.wsp && res.wsp.ok), correos: res.correos });
  try { await fsPatch('config/cerezas_envio', d); } catch (e) { console.warn('guardarEstado', e.message); }
  return { algunoOk, errores };
}
