// netlify/functions/shelly-control.js
//
// Proxy server-side para encender/apagar la bomba "Petróleo" vía Shelly Cloud.
// La app (index.html) le pega a ESTA función en vez de llamar directo a Shelly
// Cloud desde el navegador (CORS) y así la Auth Key no queda en el navegador.
//
// Variables de entorno en Netlify (Site configuration → Environment variables):
//   SHELLY_AUTH_KEY  = clave «Authorization cloud key» de la app Shelly (Ajustes de usuario)
//   SHELLY_SERVER    = servidor que aparece junto a esa clave (ej. shelly-275-eu.shelly.cloud)
//   SHELLY_DEVICE_ID = id del Shelly de la bomba (opcional)
// Si no están, se usan los valores de abajo como respaldo.
// La clave vive solo en Netlify (SHELLY_AUTH_KEY). Ya no hay clave escrita en el código.
const SHELLY_AUTH_KEY_FALLBACK = '';
// ─── Núcleo común (igual en shelly-control.js y shelly-status.js) ───────────
// Shelly declaró «deprecated» la API v1 (/device/...) y ya una vez (jul-2024)
// dejó de aceptar la clave en el cuerpo del pedido. Por eso se prueban, en orden,
// tres formas de llamar con la misma clave: v1 con la clave en el cuerpo (la de
// siempre), v1 con la clave en la URL y la API v2. La que funcione se recuerda.
// Si las tres rechazan la clave, el problema es la clave o el servidor de la
// cuenta (no la forma de llamar), y la respuesta lo dice con todo el detalle.
const crypto = require('crypto');
const SHELLY_SERVER = (process.env.SHELLY_SERVER || 'https://shelly-275-eu.shelly.cloud').trim().replace(/\/+$/, '').replace(/^(?!https?:\/\/)/, 'https://');
const SHELLY_DEVICE_ID = (process.env.SHELLY_DEVICE_ID || 'd885acf0b964').trim();
const METODOS = ['v1_cuerpo', 'v1_url', 'v2'];
let metodoBueno = null; // se recuerda mientras la función siga activa
const esperar = ms => new Promise(r => setTimeout(r, ms));
const esLimite = m => /max_req|limit|http_429|TOO_MANY/i.test(m || '');
const esAuth = m => /invalid_header|invalid_token|invalid_auth|unauthori|http_401|http_403|AUTH/i.test(m || '');
const esOffline = m => /offline/i.test(m || '');

function claveActual() {
  const k = String(process.env.SHELLY_AUTH_KEY || SHELLY_AUTH_KEY_FALLBACK).trim();
  return { k, fuente: process.env.SHELLY_AUTH_KEY ? 'netlify' : 'falta', huella: crypto.createHash('sha256').update(k).digest('hex').slice(0, 8), largo: k.length };
}
function tapar(txt, k) { txt = String(txt || ''); if (k) txt = txt.split(k).join('***'); return txt.slice(0, 220); }

async function llamar(url, opts, ms = 5000) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { ...opts, signal: ctl.signal });
    const text = await r.text(); let data = null; try { data = JSON.parse(text); } catch (e) {}
    return { status: r.status, ok: r.ok, data, text };
  } catch (e) { return { status: 0, ok: false, data: null, text: '', red: e.name === 'AbortError' ? 'timeout' : 'red: ' + e.message }; }
  finally { clearTimeout(t); }
}
function motivoDe(r) {
  if (r.red) return r.red;
  const d = r.data;
  if (d && d.errors && typeof d.errors === 'object') { const ks = Object.keys(d.errors); if (ks.length) return ks.join(','); }
  if (d && d.error) return String(d.error);
  return 'http_' + r.status;
}
function rssiDe(st) { if (!st) return null; const w = st.wifi_sta || st.wifi || null; return w && w.rssi != null ? w.rssi : null; }

// accion = { tipo: 'control', on: true|false } o { tipo: 'status' }
async function pedir(metodo, accion, key) {
  const id = SHELLY_DEVICE_ID;
  if (metodo === 'v1_cuerpo' || metodo === 'v1_url') {
    const ruta = accion.tipo === 'control' ? '/device/relay/control' : '/device/status';
    const cmd = accion.tipo === 'control' ? { channel: '0', turn: accion.on ? 'on' : 'off' } : {};
    let url = SHELLY_SERVER + ruta, body;
    if (metodo === 'v1_cuerpo') body = new URLSearchParams({ id, ...cmd, auth_key: key }).toString();
    else { url += '?' + new URLSearchParams({ id, auth_key: key }).toString(); body = new URLSearchParams(cmd).toString(); }
    const r = await llamar(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
    if (r.ok && r.data && r.data.isok === true) {
      const dd = r.data.data || {};
      return { ok: true, online: accion.tipo === 'status' ? dd.online === true : true, rssi: rssiDe(dd.device_status) };
    }
    return { ok: false, motivo: motivoDe(r), http: r.status, cuerpo: tapar(r.text, key) };
  }
  // API v2: clave en la URL, cuerpo JSON
  const qs = '?auth_key=' + encodeURIComponent(key);
  if (accion.tipo === 'control') {
    const r = await llamar(SHELLY_SERVER + '/v2/devices/api/set/switch' + qs, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, channel: 0, on: !!accion.on }) });
    if (r.status === 200) return { ok: true, online: true };
    return { ok: false, motivo: motivoDe(r), http: r.status, cuerpo: tapar(r.text, key) };
  }
  const r = await llamar(SHELLY_SERVER + '/v2/devices/api/get' + qs, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: [id], select: ['status'] }) });
  if (r.ok && Array.isArray(r.data)) {
    const dv = r.data.find(x => x && x.id === id) || r.data[0];
    if (!dv) return { ok: false, motivo: 'DEVICE_NOT_FOUND', http: r.status, cuerpo: tapar(r.text, key) };
    return { ok: true, online: dv.online === 1 || dv.online === true, rssi: rssiDe(dv.status) };
  }
  return { ok: false, motivo: motivoDe(r), http: r.status, cuerpo: tapar(r.text, key) };
}

async function ejecutar(accion) {
  const { k, fuente, huella, largo } = claveActual();
  if (!k) return { ok: false, motivo: 'clave_o_servidor', sinClave: true, intentos: [], servidor: SHELLY_SERVER, fuenteClave: fuente, huella: '', largo: 0, todosAuth: true };
  const orden = metodoBueno ? [metodoBueno, ...METODOS.filter(m => m !== metodoBueno)] : METODOS.slice();
  const intentos = []; const t0 = Date.now(); let reintentosLimite = 0;
  for (const m of orden) {
    if (intentos.length) await esperar(1100); // Shelly Cloud: 1 pedido por segundo
    if (Date.now() - t0 > 7500) break;
    let r = await pedir(m, accion, k);
    while (!r.ok && esLimite(r.motivo) && reintentosLimite < 2 && Date.now() - t0 < 7000) {
      reintentosLimite++; await esperar(1300); r = await pedir(m, accion, k);
    }
    intentos.push({ metodo: m, ok: r.ok, motivo: r.motivo || null, http: r.http != null ? r.http : null, cuerpo: r.cuerpo || null });
    if (r.ok) {
      metodoBueno = m;
      return { ok: true, metodo: m, online: r.online, rssi: r.rssi != null ? r.rssi : null, intentos, servidor: SHELLY_SERVER, fuenteClave: fuente, huella, largo };
    }
    if (esOffline(r.motivo)) break; // el Shelly está desconectado: otra forma de llamar no lo arregla
    if (esLimite(r.motivo)) break;
  }
  const todosAuth = intentos.length > 0 && intentos.every(x => esAuth(x.motivo));
  const limitada = intentos.length > 0 && intentos.every(x => esLimite(x.motivo));
  const primero = intentos.find(x => !esAuth(x.motivo)) || intentos[0] || {};
  return {
    ok: false, motivo: todosAuth ? 'clave_o_servidor' : (primero.motivo || 'desconocido'), todosAuth, limitada,
    intentos, servidor: SHELLY_SERVER, fuenteClave: fuente, huella, largo
  };
}
// Registro del diagnóstico en Firestore (config/shelly_diag_srv), para revisarlo a distancia sin
// depender de que alguien actualice la app. No incluye la clave (solo su huella).
const FS_DIAG = 'https://firestore.googleapis.com/v1/projects/combustible-los-maitenes/databases/(default)/documents/config/shelly_diag_srv';
const FS_KEY = 'AIzaSyAVsios3N97MQVPJLC94qEOXGJNmKzK9RI'; // clave pública de la app web (la misma del navegador)
let ultimoDiagEstado = 0, firmaDiagEstado = '';
function aValor(v) {
  if (v == null) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(aValor) } };
  if (typeof v === 'object') return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, aValor(x)])) } };
  return { stringValue: String(v) };
}
async function registrarDiag(campo, r) {
  try {
    if (campo === 'estado') {
      const firma = [r.ok, r.metodo, r.motivo, r.online].join('|');
      const normal = r.ok && r.metodo === 'v1_cuerpo';
      if (Date.now() - ultimoDiagEstado < (normal && firma === firmaDiagEstado ? 3600000 : 120000)) return;
      ultimoDiagEstado = Date.now(); firmaDiagEstado = firma;
    }
    const reg = JSON.parse(JSON.stringify({ ...r, ts: Date.now(), fecha: new Date().toISOString() }));
    const datos = { [campo]: reg, ultimo: reg };
    const mask = Object.keys(datos).map(k => 'updateMask.fieldPaths=' + encodeURIComponent(k)).join('&');
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 2500);
    await fetch(`${FS_DIAG}?key=${FS_KEY}&${mask}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: Object.fromEntries(Object.entries(datos).map(([k, v]) => [k, aValor(v)])) }), signal: ctl.signal }).catch(() => {});
    clearTimeout(t);
  } catch (e) {}
}
// ─────────────────────────────────────────────────────────────────────────────

exports.handler = async function (event) {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: JSON.stringify({ error: 'Método no permitido' }) };
  }
  let turn;
  try { turn = JSON.parse(event.body || '{}').turn; } catch (e) {
    return { statusCode: 400, body: JSON.stringify({ error: 'Body inválido' }) };
  }
  if (turn !== 'on' && turn !== 'off') {
    return { statusCode: 400, body: JSON.stringify({ error: 'Parámetro "turn" debe ser "on" u "off"' }) };
  }
  try {
    const r = await ejecutar({ tipo: 'control', on: turn === 'on' });
    await registrarDiag('control_' + turn, r);
    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      body: JSON.stringify({ success: r.ok, ...r })
    };
  } catch (e) {
    return { statusCode: 500, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ success: false, motivo: 'error_funcion', error: e.message }) };
  }
};
