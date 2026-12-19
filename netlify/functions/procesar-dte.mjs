// Netlify Function en segundo plano: ⚙️ Proceso automático de las facturas y guías recibidas.
// JC, 19-12-2026: "hay muchas etapas para lograr tener las facturas con toda su información en la app; con la búsqueda
// automática del robot y/o manual solicitada, debe automáticamente hacer todos los procesos".
//
// Lo lanza el reloj (procesar-dte-reloj.mjs, cada 15 minutos) cuando el robot terminó una revisión, hay paquetes en el
// buzón o alguien lo pidió; o la app (▶ Procesar ahora, con PIN). No depende de que alguien abra la app.
// Pasos, en orden:
//   1. Buzón del robot → facturas y guías en la app (con su XML guardado), igual que hace la app al abrirse.
//   2. Forma de pago del XML (contado/crédito, plazo, vencimiento) de los que aún no la tienen leída.
//   3. Si el XML dice crédito con vencimiento y el pago no está definido → queda a crédito con ese vencimiento.
//   4. Revisión con IA de los documentos que tienen algo por completar (a qué corresponde, qué hacer, recepción, pago,
//      cuenta, alertas), con el historial del proveedor y el plan de cuentas.
//   5. Lo seguro se aplica solo (si _robot.autoAplicar no es false): cuenta contable, solo contabilidad, recepción y
//      pago a crédito cuando la IA tiene confianza alta (o la cuenta es la habitual del proveedor). Nunca ingresa a
//      bodega ni mueve stock. Queda marcado en el documento (auto) para revisarlo.
//   6. Facturas sin XML nuevas → pide al robot buscarlas en el SII (una vez al día) y, cuando el robot termina,
//      devuelve la revisión mensual a como estaba.
// Estado en dte_recibidos/_proceso. Variables: ANTHROPIC_API_KEY (la de siempre), ADMIN_PIN opcional.
import crypto from 'node:crypto';
import { parsearDtesXmlInv, pagoDeXmlInv, tagInv, normRutDte, HERRAMIENTA_REVISAR_DTE, PROMPT_REVISAR_DTE, firmaReloj } from '../lib/dte-comun.mjs';

export const config = { path: '/api/procesar-dte', background: true };

const PROYECTO = 'inventario-los-maitenes-aa79c';
const KEY = 'AIzaSyCNp1RaGDdZfc63jZ4hxXUjUwr9xRZxMsw'; // clave web pública de Firebase (la misma de la app y del robot)
const BASE = `https://firestore.googleapis.com/v1/projects/${PROYECTO}/databases/(default)/documents`;
const PINES_URL = 'https://firestore.googleapis.com/v1/projects/combustible-los-maitenes/databases/(default)/documents/config/pines?key=AIzaSyAVsios3N97MQVPJLC94qEOXGJNmKzK9RI';
const MODELO = 'claude-sonnet-5-5';
const POR = 'Proceso automático';
const MAX_IA = 48, LOTE_IA = 6, DIAS_RECIENTES = 75;

// ── Firestore REST ──
const enc = v => v === null || v === undefined ? { nullValue: null } : typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'number' ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v })
  : Array.isArray(v) ? { arrayValue: { values: v.map(enc) } } : typeof v === 'object' ? { mapValue: { fields: Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, enc(x)])) } } : { stringValue: String(v) };
const dec = v => !v ? null : 'stringValue' in v ? v.stringValue : 'integerValue' in v ? Number(v.integerValue) : 'doubleValue' in v ? v.doubleValue : 'booleanValue' in v ? v.booleanValue : 'nullValue' in v ? null
  : 'timestampValue' in v ? Date.parse(v.timestampValue) : 'arrayValue' in v ? (v.arrayValue.values || []).map(dec) : 'mapValue' in v ? decF(v.mapValue.fields) : null;
const decF = f => Object.fromEntries(Object.entries(f || {}).map(([k, v]) => [k, dec(v)]));
const idDe = name => String(name || '').split('/').pop();
async function fsGet(col, id) {
  const r = await fetch(`${BASE}/${col}/${encodeURIComponent(id)}?key=${KEY}`);
  if (r.status === 404) return null; if (!r.ok) throw new Error(`Firestore GET ${col}/${id}: ${r.status}`);
  const j = await r.json(); return { id, ...decF(j.fields) };
}
// merge = true: solo los campos dados (los demás quedan); false: reemplaza el documento entero
async function fsSet(col, id, obj, merge = true) {
  const mask = merge ? Object.keys(obj).map(k => 'updateMask.fieldPaths=' + encodeURIComponent(k)).join('&') : '';
  const r = await fetch(`${BASE}/${col}/${encodeURIComponent(id)}?key=${KEY}${mask ? '&' + mask : ''}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: enc(obj).mapValue.fields }) });
  if (!r.ok) throw new Error(`Firestore PATCH ${col}/${id}: ${r.status} ${(await r.text()).slice(0, 200)}`);
}
async function fsDel(col, id) { await fetch(`${BASE}/${col}/${encodeURIComponent(id)}?key=${KEY}`, { method: 'DELETE' }).catch(() => {}); }
async function fsQuery(sq) {
  const r = await fetch(`${BASE}:runQuery?key=${KEY}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ structuredQuery: { from: [{ collectionId: 'dte_recibidos' }], ...sq } }) });
  if (!r.ok) throw new Error(`Firestore query: ${r.status} ${(await r.text()).slice(0, 200)}`);
  return (await r.json()).filter(x => x.document).map(x => ({ id: idDe(x.document.name), ...decF(x.document.fields) }));
}
const campo = (f, op, v) => ({ fieldFilter: { field: { fieldPath: f }, op, value: enc(v) } });

// ── Seguridad: el reloj firma con la clave de la IA; la app manda el PIN ──
async function pinValido(pin, adminPin) {
  if (!pin) return false;
  if (adminPin && pin === adminPin) return true;
  try { const r = await fetch(PINES_URL); if (!r.ok) return false; const j = await r.json(); return Object.values(j.fields || {}).some(f => f && f.stringValue === pin); } catch (e) { return false; }
}

// ── Lógica de documentos (la misma idea que index.html) ──
const DTE_INGRESABLES = [33, 34, 43, 46, 52], DTE_NOTAS = [56, 61];
const esFactura = d => [33, 34, 46].includes(d.tipo);
const esPagable = d => ![52, 50, 56, 61].includes(d.tipo) || (d.tipo === 56 && (d.manual || !!d.enlazadaDe));
const esCodificable = d => d.tipo !== 52 && d.tipo !== 50;
function grupo(d) {
  const e = d.estado || 'pendiente';
  if (e === 'ingresado' || e === 'porrecibir') return 'ingresado';
  if (d.combustibleLitros && e === 'pendiente') return 'ingresado';
  if (e === 'ignorado') return 'ignorado';
  if (DTE_NOTAS.includes(d.tipo)) return 'notas';
  if (!DTE_INGRESABLES.includes(d.tipo)) return 'ignorado';
  return 'pendientes';
}
const ABREV = { 33: 'Factura', 34: 'Factura exenta', 43: 'Liquidación', 46: 'Factura compra', 52: 'Guía', 56: 'N. débito', 61: 'N. crédito' };
const isoMas = (iso, n) => { const t = new Date(String(iso).slice(0, 10) + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const parseIso = s => { s = String(s || '').trim(); if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s; const m = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(s); return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : ''; };
function sugPagoXml(d) {
  const p = d.pagoXml; if (!p || !esPagable(d)) return null;
  const cu = p.cuotas || [];
  const vence = parseIso(p.vence) || (cu.length ? parseIso(cu[cu.length - 1].fecha) : '') || (p.dias > 0 && d.fecha ? isoMas(d.fecha, p.dias) : '');
  if (p.forma === '2' || (!p.forma && vence)) return { forma: 'credito', vence };
  if (p.forma === '1') return { forma: 'contado' };
  return null;
}
const guiasDeFactura = (d, docs) => docs.filter(g => g.tipo === 52 && normRutDte(g.rutEmisor) === normRutDte(d.rutEmisor) && (g.facturaId === d.id || (d.refs || []).some(r => String(r.tipo) === '52' && Number(r.folio) === Number(g.folio))));
const tieneFactura = (g, docs) => !!g.facturaId || docs.some(x => esFactura(x) && normRutDte(x.rutEmisor) === normRutDte(g.rutEmisor) && (x.refs || []).some(r => String(r.tipo) === '52' && Number(r.folio) === Number(g.folio)));
function guiasQueSuman(d, docs) {
  if (!esFactura(d)) return [];
  const objN = Math.round(d.neto || 0), objT = Math.round(d.total || 0), desde = isoMas(d.fecha || new Date().toISOString().slice(0, 10), -75);
  const libres = docs.filter(g => g.tipo === 52 && !g.sinFactura && normRutDte(g.rutEmisor) === normRutDte(d.rutEmisor) && !tieneFactura(g, docs) && ((g.neto || 0) > 0 || (g.total || 0) > 0) && (!d.fecha || !g.fecha || (g.fecha <= d.fecha && g.fecha >= desde)))
    .sort((a, b) => String(b.fecha || '').localeCompare(String(a.fecha || ''))).slice(0, 14);
  let mejor = null;
  for (let m = 1; m < (1 << libres.length); m++) {
    let sn = 0, st = 0, k = 0;
    for (let i = 0; i < libres.length; i++) if (m & (1 << i)) { sn += Math.round(libres[i].neto || 0); st += Math.round(libres[i].total || 0); k++; }
    if (((objN && Math.abs(sn - objN) <= 2) || (objT && Math.abs(st - objT) <= 2)) && (!mejor || k < mejor.k)) mejor = { m, k };
  }
  return mejor ? libres.filter((g, i) => mejor.m & (1 << i)) : [];
}
// ¿Le falta algo que la IA pueda sugerir?
function faltaAlgo(d) {
  if (d.anterior || typeof d.tipo !== 'number' || d.buzon) return false;
  if (grupo(d) === 'pendientes') return true;
  if (esPagable(d) && !d.pago) return true;
  if (esCodificable(d) && !d.cuenta) return true;
  if (esFactura(d) && !d.recepcion && d.estado !== 'ingresado') return true;
  return false;
}
function payload(d, docs) {
  const prov = docs.filter(x => x.id !== d.id && typeof x.tipo === 'number' && normRutDte(x.rutEmisor) === normRutDte(d.rutEmisor))
    .sort((a, b) => String(b.fecha || '').localeCompare(String(a.fecha || ''))).slice(0, 6)
    .map(x => ({ tipo: ABREV[x.tipo] || x.tipo, folio: x.folio, fecha: x.fecha, total: x.total, decidido: { pendientes: 'sin decidir', ingresado: 'ingresado a bodega', ignorado: 'solo contabilidad', notas: 'nota' }[grupo(x)], cuenta: x.cuenta ? `${x.cuenta} ${x.cuentaNombre || ''}`.trim() : '', pago: x.pago || '', diasVence: x.vence && x.fecha ? Math.round((Date.parse(x.vence) - Date.parse(x.fecha)) / 864e5) : null, recepcion: x.recepcion || '', productos: (x.items || []).slice(0, 4).map(i => i.nombre) }));
  const fac = d.tipo === 52 ? docs.find(x => esFactura(x) && normRutDte(x.rutEmisor) === normRutDte(d.rutEmisor) && (d.facturaId === x.id || (x.refs || []).some(r => String(r.tipo) === '52' && Number(r.folio) === Number(d.folio)))) : null;
  return { id: d.id, tipo: ABREV[d.tipo] || String(d.tipo), folio: d.folio, fecha: d.fecha, proveedor: d.razonSocial || '', rut: d.rutEmisor, giro: d.giro || '', receptor: d.razonSocialReceptor || '',
    neto: d.neto || 0, iva: d.iva || 0, exento: d.exento || 0, total: d.total || 0, sinXml: !!d.sinXml, pagoXml: d.pagoXml || null, fchVencXml: d.fchVenc || '',
    referencias: (d.refs || []).slice(0, 8), detalle: (d.items || []).slice(0, 40).map(i => ({ nombre: i.nombre, cantidad: i.cantidad, unidad: i.unidad, precio: i.precio, monto: i.monto != null ? i.monto : i.montoItem })),
    guiasAsociadas: esFactura(d) ? guiasDeFactura(d, docs).map(g => ({ folio: g.folio, fecha: g.fecha, total: g.total, productos: (g.items || []).slice(0, 5).map(i => i.nombre) })) : [],
    guiasQueSumanElMonto: d.sinXml ? guiasQueSuman(d, docs).map(g => ({ folio: g.folio, fecha: g.fecha, total: g.total, productos: (g.items || []).slice(0, 5).map(i => i.nombre) })) : [],
    facturaDeEstaGuia: fac ? `N° ${fac.folio}` : '',
    yaDefinido: { queHacer: grupo(d) === 'pendientes' ? '' : grupo(d), recepcion: d.recepcion || '', pago: d.pago || '', vence: d.vence || '', cuenta: d.cuenta || '' },
    historialProveedor: prov };
}
async function revisarConIa(lote, docs, plan, apiKey, hoy) {
  const recorta = (v, n) => { const t = JSON.stringify(v); return t.length > n ? t.slice(0, n) + '…' : t; };
  const texto = PROMPT_REVISAR_DTE + '\n\nHoy: ' + hoy + '\n\nPlan de cuentas (código nombre):\n' + (plan.map(c => `${c.c} ${c.n}`).join('\n').slice(0, 16000) || '(no cargado: deja cuenta vacía)')
    + '\n\nDocumentos (JSON):\n' + lote.map(d => recorta(payload(d, docs), 9000)).join('\n\n');
  let msgs = [{ role: 'user', content: [{ type: 'text', text: texto }] }];
  for (let intento = 0; intento < 2; intento++) {
    const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: MODELO, max_tokens: 12000, thinking: { type: 'between_tools' }, tools: [HERRAMIENTA_REVISAR_DTE], tool_choice: { type: 'auto' }, messages: msgs }) });
    if (!r.ok) { let m = ''; try { const e = await r.json(); m = e && e.error && e.error.message || ''; } catch (e) {} throw new Error(`IA ${r.status}${m ? ': ' + m : ''}`); }
    const j = await r.json(), u = (j.content || []).find(b => b.type === 'tool_use' && b.name === 'revisar_documentos');
    if (u) return (u.input && u.input.documentos) || [];
    msgs = [...msgs, { role: 'assistant', content: j.content || [] }, { role: 'user', content: 'Entrega la revisión llamando a la herramienta revisar_documentos.' }];
  }
  return [];
}
const QH = ['bodega', 'solo_contabilidad', 'por_recibir', 'dudoso'], PAGOS = ['credito', 'cuenta', 'caja', 'dudoso'];
function limpiarRev(r, plan) {
  const cta = r.cuenta && plan.some(c => String(c.c) === String(r.cuenta)) ? String(r.cuenta) : '';
  const t = (s, n) => String(s == null ? '' : s).slice(0, n);
  return { ts: Date.now(), por: POR, resumen: t(r.resumen, 240), queHacer: QH.includes(r.que_hacer) ? r.que_hacer : 'dudoso', queHacerMotivo: t(r.que_hacer_motivo, 200),
    recepcion: ['recibida', 'despacho', 'no_aplica'].includes(r.recepcion) ? r.recepcion : '', pago: PAGOS.includes(r.pago) ? r.pago : 'dudoso', vence: /^\d{4}-\d{2}-\d{2}$/.test(r.vence || '') ? r.vence : '', pagoMotivo: t(r.pago_motivo, 200),
    cuenta: cta, cuentaMotivo: t(r.cuenta_motivo, 200) + (r.cuenta && !cta ? ` (sugirió ${t(r.cuenta, 20)}, que no está en el plan)` : ''), alertas: (r.alertas || []).map(a => t(a, 200)).slice(0, 6), confianza: ['alta', 'media', 'baja'].includes(r.confianza) ? r.confianza : 'media' };
}
// Lo seguro que se aplica solo. Nunca ingresa a bodega ni mueve stock.
function autoAplicable(d, rev, docs, plan) {
  const c = {}, campos = [];
  const habitual = (() => { const n = {}; docs.filter(x => x.id !== d.id && x.cuenta && normRutDte(x.rutEmisor) === normRutDte(d.rutEmisor)).forEach(x => { n[x.cuenta] = (n[x.cuenta] || 0) + 1; }); const e = Object.entries(n).sort((a, b) => b[1] - a[1])[0]; return e ? String(e[0]) : ''; })();
  if (esCodificable(d) && !d.cuenta && rev.cuenta && (rev.confianza === 'alta' || rev.cuenta === habitual)) {
    const p = plan.find(x => String(x.c) === rev.cuenta); c.cuenta = rev.cuenta; c.cuentaNombre = (p && p.n) || ''; c.codificadoPor = POR; c.codificadoTs = Date.now(); campos.push('cuenta');
  }
  if (rev.confianza === 'alta' && grupo(d) === 'pendientes' && rev.queHacer === 'solo_contabilidad') {
    c.estado = 'ignorado'; c.marcadoPor = POR; c.marcadoTs = Date.now(); campos.push('solo contabilidad');
  }
  if (rev.confianza === 'alta' && esFactura(d) && !d.recepcion && d.estado !== 'ingresado' && (rev.recepcion === 'recibida' || rev.recepcion === 'despacho') && rev.queHacer !== 'por_recibir') {
    c.recepcion = rev.recepcion; c.recepcionPor = POR; c.recepcionTs = Date.now(); campos.push('recepción');
  }
  if (rev.confianza === 'alta' && esPagable(d) && !d.pago && rev.pago === 'credito') {
    Object.assign(c, { pago: 'credito', vence: rev.vence || '', pagoPor: POR, pagoTs: Date.now(), pagoDetalle: '', pagada: false, fechaPago: 0, pagadoPor: '', rendida: false }); campos.push('pago');
  }
  return { c, campos };
}

// ── El proceso ──
async function procesar(motivo) {
  const env = k => ((globalThis.Netlify && Netlify.env.get(k)) || process.env[k] || '').trim();
  const apiKey = env('ANTHROPIC_API_KEY'), ahora = Date.now(), hoy = new Date(ahora - 3 * 3600e3).toISOString().slice(0, 10);
  const R = { inicio: ahora, motivo, buzon: 0, nuevos: 0, completados: 0, pagoXml: 0, creditoXml: 0, ia: 0, autoDocs: 0, autoCampos: 0, xmlPedido: false, errores: [] };
  const err = (paso, e) => { console.error(paso, e); R.errores.push(`${paso}: ${String(e && e.message || e).slice(0, 160)}`); };
  const previo = await fsGet('dte_recibidos', '_proceso').catch(() => null) || {};
  if (previo.enCurso && ahora - (previo.enCursoTs || 0) < 14 * 60000) { console.log('ya hay un proceso en curso'); return; }
  await fsSet('dte_recibidos', '_proceso', { enCurso: true, enCursoTs: ahora, motivo });
  const robot = await fsGet('dte_recibidos', '_robot').catch(() => null) || {};
  const porId = new Map();
  try {
    // 1. Buzón del robot
    try {
      const buz = await fsQuery({ where: campo('buzon', 'EQUAL', true), limit: 30 });
      for (const b of buz) {
        const docs = parsearDtesXmlInv(b.xml || '');
        for (const d of docs) {
          const { xml, id, ...datos } = d;
          const actual = await fsGet('dte_recibidos', id).catch(() => null);
          if (actual && !actual.sinXml && (actual.items || []).length) continue;
          const base = { ...datos, origen: 'sii-auto', sinXml: false, actualizado: Date.now() };
          if (xml && xml.length < 900000) { try { await fsSet('docs_fotos', 'dte_' + id, { tipo: 'dte_xml', data: xml, ts: Date.now(), por: POR }, false); base.xmlId = 'dte_' + id; } catch (e) { err('xml ' + id, e); } }
          if (actual) { await fsSet('dte_recibidos', id, base); R.completados++; porId.set(id, { ...actual, ...base }); }
          else { const nuevo = { ...base, estado: 'pendiente', creado: Math.min(Date.now(), Number(b.ts) || Date.now()), por: POR }; await fsSet('dte_recibidos', id, nuevo, false); R.nuevos++; porId.set(id, { id, ...nuevo }); }
        }
        await fsDel('dte_recibidos', b.id); R.buzon++;
      }
    } catch (e) { err('buzón', e); }

    // Documentos recientes (los de los últimos días; con ellos también el historial de cada proveedor)
    const desdeTs = ahora - DIAS_RECIENTES * 86400e3;
    let docs = [];
    try { docs = (await fsQuery({ where: campo('creado', 'GREATER_THAN_OR_EQUAL', desdeTs), orderBy: [{ field: { fieldPath: 'creado' }, direction: 'DESCENDING' }], limit: 500 })).filter(d => !d.id.startsWith('_')); }
    catch (e) { err('leer documentos', e); }
    docs.forEach(d => { if (!porId.has(d.id)) porId.set(d.id, d); });
    docs = [...porId.values()].filter(d => !String(d.id).startsWith('_'));
    const upd = async (d, cambios) => { await fsSet('dte_recibidos', d.id, cambios); Object.assign(d, cambios); };

    // 2. Forma de pago del XML
    for (const d of docs.filter(d => d.xmlId && d.pagoXml == null && esPagable(d) && !d.anterior).slice(0, 80)) {
      try { const x = await fsGet('docs_fotos', d.xmlId); const idd = tagInv(String((x && x.data) || ''), 'IdDoc'); await upd(d, { pagoXml: idd ? pagoDeXmlInv(idd) : { forma: '' } }); R.pagoXml++; }
      catch (e) { err('pago XML ' + d.id, e); }
    }
    // 3. Crédito con vencimiento según el XML
    for (const d of docs.filter(d => !d.pago && !d.anterior)) {
      const s = sugPagoXml(d); if (!s || s.forma !== 'credito' || !s.vence) continue;
      try { await upd(d, { pago: 'credito', vence: s.vence, pagoPor: POR, pagoTs: Date.now(), pagoDetalle: '', pagada: false, fechaPago: 0, pagadoPor: '', rendida: false, auto: { ts: Date.now(), campos: [...new Set([...((d.auto && d.auto.campos) || []), 'pago (XML)'])] } }); R.creditoXml++; }
      catch (e) { err('crédito ' + d.id, e); }
    }

    // 4 y 5. Revisión con IA y lo seguro aplicado solo
    if (apiKey) {
      let plan = [];
      try { const p = await fsGet('dte_recibidos', '_plan_cuentas'); plan = ((p && p.cuentas) || []).map(c => ({ c: String(c.c), n: String(c.n || '') })); } catch (e) {}
      const cola = docs.filter(d => !d.iaRev && faltaAlgo(d)).sort((a, b) => (b.creado || 0) - (a.creado || 0)).slice(0, MAX_IA);
      const autoAplicar = robot.autoAplicar !== false;
      for (let i = 0; i < cola.length; i += LOTE_IA) {
        const lote = cola.slice(i, i + LOTE_IA);
        let res = [];
        try { res = await revisarConIa(lote, docs, plan, apiKey, hoy); } catch (e) { err('IA', e); if (/credit|saldo|billing|429|529|overloaded/i.test(String(e.message))) break; continue; }
        for (const r of res) {
          const d = lote.find(x => x.id === r.id); if (!d) continue;
          const rev = limpiarRev(r, plan); const cambios = { iaRev: rev };
          if (autoAplicar) { const a = autoAplicable(d, rev, docs, plan); if (a.campos.length) { Object.assign(cambios, a.c, { auto: { ts: Date.now(), campos: [...new Set([...((d.auto && d.auto.campos) || []), ...a.campos])] } }); R.autoDocs++; R.autoCampos += a.campos.length; } }
          try { await upd(d, cambios); R.ia++; } catch (e) { err('guardar revisión ' + d.id, e); }
        }
      }
    } else R.errores.push('Falta ANTHROPIC_API_KEY: sin revisión con IA');

    // 6. Facturas sin XML: pedir al robot que las busque en el SII (una vez al día) y cerrar la búsqueda anterior
    try {
      const mes = hoy.slice(0, 7), b = robot.xmlBuscar;
      if (b && !b.fin && (robot.ultimaEjecucion || 0) > b.ts && robot.profundaMes === mes && !robot.profundaEnCurso && !robot.enCurso) {
        await fsSet('dte_recibidos', '_robot', { xmlBuscar: { ...b, fin: Date.now() }, mensualDias: b.mensualDiasAntes != null ? b.mensualDiasAntes : 45, ...(b.cambiaDia ? { mensualDia: b.mensualDiaAntes != null ? b.mensualDiaAntes : 11 } : {}) });
        robot.xmlBuscar = { ...b, fin: Date.now() };
      }
      const piso = robot.desdeFecha || '2026-11-01', b2 = robot.xmlBuscar;
      const sin = docs.filter(d => d.sinXml && typeof d.tipo === 'number' && d.fecha && d.fecha >= piso);
      const nuevosSin = sin.filter(d => !b2 || !(b2.ids || []).includes(d.id));
      const libre = !b2 || (b2.fin && ahora - b2.fin > 20 * 3600e3) || (!b2.fin && ahora - b2.ts > 26 * 3600e3);
      const robotActivo = (robot.ultimaEjecucion || robot.motor) && !robot.pausado;
      if (nuevosSin.length && libre && robotActivo) {
        const min = sin.map(d => d.fecha).sort()[0];
        const dias = Math.min(180, Math.max(15, Math.ceil((ahora - Date.parse(min + 'T12:00:00')) / 86400e3) + 3));
        const hoyN = Number(hoy.slice(8, 10)), nDia = robot.mensualDia != null && robot.mensualDia !== '' ? parseInt(robot.mensualDia, 10) : 11;
        const cambiaDia = !(Number.isFinite(nDia) && nDia >= 1 && hoyN >= Math.min(28, nDia));
        const xb = { ts: ahora, por: POR, ids: sin.map(d => d.id).slice(0, 600), desde: min, dias, mensualDiasAntes: robot.mensualDias != null && robot.mensualDias !== '' && !(b2 && !b2.fin) ? robot.mensualDias : 45, cambiaDia, fin: 0, ...(cambiaDia ? { mensualDiaAntes: robot.mensualDia != null && robot.mensualDia !== '' ? robot.mensualDia : 11 } : {}) };
        await fsSet('dte_recibidos', '_robot', { profundaMes: '', profundaEnCurso: '', profundaAvance: '', mensualDias: dias, solicitudTs: ahora, solicitudPor: POR, xmlBuscar: xb, ...(cambiaDia ? { mensualDia: Math.min(28, hoyN) } : {}) });
        R.xmlPedido = true;
      }
    } catch (e) { err('búsqueda de XML', e); }
  } finally {
    const fin = Date.now();
    const resumen = { ...R, fin, duracion: Math.round((fin - ahora) / 1000) };
    await fsSet('dte_recibidos', '_proceso', { enCurso: false, enCursoTs: 0, ultimoTs: fin, robotVisto: robot.ultimaEjecucion || 0, ultimo: resumen, ...(R.nuevos || R.completados || R.creditoXml || R.ia || R.xmlPedido ? { ultimoConCambios: resumen } : {}) }).catch(e => console.error('estado', e));
  }
}

export default async (req) => {
  const env = k => ((globalThis.Netlify && Netlify.env.get(k)) || process.env[k] || '').trim();
  let b = {}; try { b = await req.json(); } catch (e) {}
  const secreto = env('ANTHROPIC_API_KEY'), min = Math.floor(Date.now() / 60000);
  const firmaOk = !!(secreto && b.firma && [min, min - 1, min - 2].some(m => { const f = firmaReloj(secreto, m); return f.length === String(b.firma).length && crypto.timingSafeEqual(Buffer.from(f), Buffer.from(String(b.firma))); }));
  if (!firmaOk && !(await pinValido(String(b.pin || '').trim(), env('ADMIN_PIN')))) { console.warn('procesar-dte: sin autorización'); return; }
  await procesar(firmaOk ? (b.motivo || 'reloj') : `pedido por ${String(b.usuario || 'la app').slice(0, 40)}`);
};
