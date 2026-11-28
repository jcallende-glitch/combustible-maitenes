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

// ─────────────── Pesadas ───────────────
export const COLS = ['id', 'dia', 'ts', 'numero', 'nombre', 'cod', 'cosecheroId', 'cuadrilla', 'cuartel', 'variedad', 'especie', 'envase', 'tara', 'bruto', 'neto', 'netoBalanza', 'pesador', 'balanza', 'dispositivo', 'anulada', 'obs', 'aviso'];
const NUMEROS = ['ts', 'numero', 'tara', 'bruto', 'neto'];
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
  linea(x1, y1, x2, y2, gris = 0.8, grosor = 0.5) { this.ops.push(`${n2(gris)} G ${n2(grosor)} w ${n2(x1)} ${n2(y1)} m ${n2(x2)} ${n2(y2)} l S`); }
  // Si no caben h puntos más en la página, salta a una nueva
  espacio(h) { if (this.y - h < this.m + 18) { this.nueva(); return true; } return false; }
  // Tabla con encabezado repetido en cada página. cols: [{ t, w, der }]; filas: { c: [...], estilo: 'grupo' | 'sub' | 'total' }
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
      if (f.estilo === 'grupo' && f.texto) this.texto(x0 + 3, this.y - alto + 5.5, f.texto, { size, bold: true, max: total - 6 });
      else { let x = x0; cols.forEach((c, i) => { const v = f.c[i]; if (v !== '' && v != null) this.texto(c.der ? x + c.w - 3 : x + 3, this.y - alto + 5.5, v, { size, bold, der: c.der, max: c.w - 6 }); x += c.w; }); }
      this.y -= alto;
      if (f.estilo === 'sub') { this.linea(x0, this.y + 1.5, x0 + total, this.y + 1.5, 0.6, 0.6); this.y -= 3; }
    });
    this.y -= 6;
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

export function armarInforme({ dia, pesadas, por, alias, motivo, ahora = Date.now() }) {
  const todas = pesadas.slice().sort((a, b) => (a.ts || 0) - (b.ts || 0)), ps = todas.filter(p => !p.anulada);
  const conObs = todas.filter(p => p.anulada || p.obs || p.aviso);
  const totKg = r2(ps.reduce((a, p) => a + (Number(p.neto) || 0), 0));
  const llave = p => p.cosecheroId || p.cod || p.nombre;
  const porCos = new Map(), porCua = new Map(), porPes = new Map();
  ps.forEach(p => {
    const k = llave(p);
    if (!porCos.has(k)) porCos.set(k, { numero: p.numero, nombre: p.nombre, cuadrilla: p.cuadrilla, n: 0, kg: 0, ps: [] });
    const c = porCos.get(k); c.n++; c.kg += Number(p.neto) || 0; c.ps.push(p); if (p.numero) c.numero = p.numero; if (p.cuadrilla) c.cuadrilla = p.cuadrilla;
    const kc = (p.cuartel || 'Sin cuartel') + '|' + (p.variedad || '');
    if (!porCua.has(kc)) porCua.set(kc, { cuartel: p.cuartel || 'Sin cuartel', variedad: p.variedad || '', n: 0, kg: 0 });
    const u = porCua.get(kc); u.n++; u.kg += Number(p.neto) || 0;
    const kp = p.pesador || '—';
    if (!porPes.has(kp)) porPes.set(kp, { pesador: kp, n: 0, kg: 0 });
    const w = porPes.get(kp); w.n++; w.kg += Number(p.neto) || 0;
  });
  const cos = [...porCos.values()].sort((a, b) => (a.numero || 1e9) - (b.numero || 1e9) || cmpEs(a.nombre, b.nombre));
  const cua = [...porCua.values()].sort((a, b) => cmpEs(a.cuartel, b.cuartel));
  const pes = [...porPes.values()].sort((a, b) => cmpEs(a.pesador, b.pesador));
  const celulares = new Set(ps.map(p => p.dispositivo).filter(Boolean)).size;
  const hhmm = horaChile(ahora), fecha = diaLargo(dia), cierre = motivo === 'cierre';
  const envia = cierre ? 'el cierre automático del día' : [por, alias].filter(Boolean).join(' · ') || 'la app';
  const etiqueta = c => (c.numero ? '#' + c.numero + ' · ' : '') + (c.nombre || '');

  // PDF
  const pdf = new Pdf();
  pdf.y -= 10; pdf.texto(pdf.m, pdf.y, 'Cerezas · Los Maitenes', { size: 16, bold: true, color: [0.55, 0.07, 0.17] });
  pdf.y -= 18; pdf.texto(pdf.m, pdf.y, `Registro del día ${fecha}` + (cierre ? ' · cierre del día' : ''), { size: 12, bold: true });
  pdf.y -= 13; pdf.texto(pdf.m, pdf.y, `Acumulado hasta las ${hhmm}: todo lo subido a la app por los celulares. Generado por ${envia}${cierre ? '' : ` (${MOTIVOS[motivo] || motivo})`}.`, { size: 8, color: [0.35, 0.35, 0.35], max: 523 });
  pdf.y -= 36;
  [['Kilos netos', kg(totKg)], ['Entregas', String(ps.length)], ['Cosecheros', String(cos.length)], ['Celulares', String(celulares)]].forEach(([t, v], i) => {
    const x = pdf.m + i * 132; pdf.rect(x, pdf.y - 8, 124, 32, 0.94);
    pdf.texto(x + 8, pdf.y + 12, t, { size: 7.5, color: [0.35, 0.35, 0.35] }); pdf.texto(x + 8, pdf.y - 2, v, { size: 13, bold: true });
  });
  pdf.y -= 22;
  if (!ps.length) { pdf.titulo('Sin pesadas'); pdf.y -= 6; pdf.texto(pdf.m, pdf.y, 'Todavía no hay pesadas subidas a la app este día.', { size: 9 }); }
  else {
    pdf.titulo('Por cuartel');
    pdf.tabla([{ t: 'Cuartel', w: 200 }, { t: 'Variedad', w: 160 }, { t: 'Entregas', w: 70, der: true }, { t: 'Kilos netos', w: 93, der: true }],
      cua.map(u => ({ c: [u.cuartel, u.variedad, String(u.n), kg(u.kg)] })).concat([{ c: ['Total', '', String(ps.length), kg(totKg)], estilo: 'total' }]));
    pdf.titulo('Por pesador');
    pdf.tabla([{ t: 'Pesador', w: 360 }, { t: 'Entregas', w: 70, der: true }, { t: 'Kilos netos', w: 93, der: true }],
      pes.map(w => ({ c: [w.pesador, String(w.n), kg(w.kg)] })));
    pdf.titulo('Kilos por cosechero');
    pdf.tabla([{ t: 'N°', w: 40, der: true }, { t: 'Nombre y apellido', w: 230 }, { t: 'Cuadrilla', w: 90 }, { t: 'Entregas', w: 70, der: true }, { t: 'Kilos netos', w: 93, der: true }],
      cos.map(c => ({ c: [c.numero ? String(c.numero) : '', c.nombre, c.cuadrilla || '', String(c.n), kg(c.kg)] })).concat([{ c: ['', 'Total', '', String(ps.length), kg(totKg)], estilo: 'total' }]));
    pdf.nueva();
    pdf.titulo('Detalle de cada entrega, por cosechero');
    const filas = [];
    cos.forEach(c => {
      filas.push({ estilo: 'grupo', texto: etiqueta(c) + (c.cuadrilla ? ' · cuadrilla ' + c.cuadrilla : '') });
      c.ps.forEach(p => filas.push({ c: [horaChile(p.ts, true) + (p.obs ? ' *' : '') + (p.aviso ? ' !' : ''), p.cuartel || '', p.envase || '', kg(p.bruto), gramos(p.tara), kg(p.neto), p.pesador || ''] }));
      filas.push({ c: ['', '', `${c.n} ${c.n === 1 ? 'entrega' : 'entregas'}`, '', '', kg(c.kg), ''], estilo: 'sub' });
    });
    pdf.tabla([{ t: 'Hora', w: 52 }, { t: 'Cuartel', w: 110 }, { t: 'Envase', w: 90 }, { t: 'Bruto kg', w: 58, der: true }, { t: 'Tara', w: 52, der: true }, { t: 'Neto kg', w: 58, der: true }, { t: 'Pesador', w: 103 }], filas, { size: 8 });
  }
  if (conObs.length) {
    pdf.titulo('Observaciones: correcciones, anuladas y entregas antes de tiempo');
    pdf.y -= 2; pdf.texto(pdf.m, pdf.y, '* = corregida · ! = antes del tiempo mínimo. Las anuladas no suman en ningún total.', { size: 7.5, color: [0.35, 0.35, 0.35] }); pdf.y -= 8;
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
<div style="font-size:15px;margin-bottom:14px"><b>${esc(kg(totKg))} kg netos</b> · ${ps.length} entregas · ${cos.length} cosecheros · ${celulares} ${celulares === 1 ? 'celular' : 'celulares'}</div>
${ps.length ? `<b>Por cuartel</b>${tablaH(['Cuartel', 'Variedad', '>Entregas', '>Kilos netos'], cua.map(u => filaH([u.cuartel, u.variedad, { n: u.n }, { n: kg(u.kg) }])))}
${conObs.length ? `<div style="font-size:13px;margin:-8px 0 12px;color:#8a5a00">${conObs.filter(p => p.anulada).length} anuladas, ${conObs.filter(p => p.obs && !p.anulada).length} corregidas y ${conObs.filter(p => p.aviso).length} antes de tiempo: el detalle está al final del PDF.</div>` : ''}
<b>Kilos por cosechero</b>${tablaH(['>N°', 'Nombre y apellido', 'Cuadrilla', '>Entregas', '>Kilos netos'], cos.map(c => filaH([{ n: c.numero || '' }, c.nombre, c.cuadrilla || '', { n: c.n }, { n: kg(c.kg) }])).concat([filaH(['', 'Total', '', { n: ps.length }, { n: kg(totKg) }], true)]))}` : '<p>Todavía no hay pesadas subidas a la app este día.</p>'}
<div style="color:#666;font-size:12px;border-top:1px solid #ddd;padding-top:8px">Adjuntos: <b>PDF</b> con el detalle de cada entrega de cada cosechero y <b>CSV</b> de respaldo (se abre en Excel). Si alguna vez se perdieran registros, ese CSV se puede volver a subir en Cerezas → Configuración → Respaldos → "Subir respaldo de un celular", sin duplicar nada.<br>Cada correo trae todo el día hasta esa hora: el último del día es el completo.</div></div>`;
  const texto = `Cerezas ${fecha}${cierre ? ' (cierre del día)' : ''} - acumulado hasta las ${hhmm}\n${kg(totKg)} kg netos · ${ps.length} entregas · ${cos.length} cosecheros\n\n` + cos.map(c => `${etiqueta(c)}: ${c.n} entregas, ${kg(c.kg)} kg`).join('\n');

  // WhatsApp (texto corto)
  const [, mes, d] = dia.split('-');
  let wsp = `🍒 Cerezas ${d}-${mes}${cierre ? ' · cierre del día' : ' · ' + hhmm}\n${kg(totKg)} kg netos · ${ps.length} entregas · ${cos.length} cosecheros`;
  if (cua.length) wsp += '\n' + cua.slice(0, 8).map(u => `${u.cuartel}${u.variedad ? ' ' + u.variedad : ''}: ${kg(u.kg, 1)} kg`).join('\n') + (cua.length > 8 ? `\n(+${cua.length - 8} cuarteles más)` : '');

  const base = `cerezas_${dia}_${hhmm.replace(':', '')}`;
  return {
    dia, n: ps.length, nTotal: todas.length, kg: totKg, cosecheros: cos.length, celulares, hhmm,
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
