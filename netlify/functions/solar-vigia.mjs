// Netlify Scheduled Function: vigila la planta solar con lo que guarda el robot FusionSolar del PC de la oficina
// (JC, 10-12-2026: "un aviso por WhatsApp si la planta reporta una alarma o se desconecta" → "sí").
// Corre cada hora a los 40 minutos (el robot lee FusionSolar a los :17). Avisa por WhatsApp con CallMeBot, al mismo
// teléfono y con la misma clave que guarda la app en dte_recibidos/_robot (wspTel, wspKey), cuando:
//   · FusionSolar tiene alarmas activas (avisa de nuevo si suben; avisa cuando quedan en cero),
//   · la planta aparece desconectada o con falla,
//   · la planta no genera habiendo sol (corte de luz de la red, desconexión o falla),
//   · un inversor casi no genera mientras el otro sí,
//   · el robot no pudo leer FusionSolar (clave, código) o lleva más de 4 horas sin datos de día.
// Cada problema se avisa una vez por día y se avisa cuando se arregla. Se apaga desde la app (Energía → Solar →
// "Avisarme por WhatsApp"), que guarda energia_fusionsolar/_avisos.activo = false.
// Firestore: 3 lecturas por vuelta; escribe solo cuando avisa.

export const config = { schedule: '40 * * * *' };

const APP = 'https://firestore.googleapis.com/v1/projects/combustible-los-maitenes/databases/(default)/documents';
const APP_KEY = 'AIzaSyAVsios3N97MQVPJLC94qEOXGJNmKzK9RI';
const INV = 'https://firestore.googleapis.com/v1/projects/inventario-los-maitenes-aa79c/databases/(default)/documents';
const INV_KEY = 'AIzaSyCNp1RaGDdZfc63jZ4hxXUjUwr9xRZxMsw'; // claves web públicas de Firebase (las mismas de la app)
const LL = [-36.83, -72.15], ZONA = 'America/Santiago';

const val = v => !v ? null : 'stringValue' in v ? v.stringValue : 'booleanValue' in v ? v.booleanValue : 'integerValue' in v ? Number(v.integerValue)
  : 'doubleValue' in v ? v.doubleValue : 'nullValue' in v ? null : 'mapValue' in v ? dec(v.mapValue.fields) : 'arrayValue' in v ? (v.arrayValue.values || []).map(val) : null;
const dec = f => Object.fromEntries(Object.entries(f || {}).map(([k, v]) => [k, val(v)]));
const enc = v => v === null || v === undefined ? { nullValue: null } : typeof v === 'boolean' ? { booleanValue: v }
  : typeof v === 'number' ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v })
  : typeof v === 'object' ? { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)])) } } : { stringValue: String(v) };

async function leer(base, key, ruta) {
  const r = await fetch(`${base}/${ruta}?key=${key}`, { signal: AbortSignal.timeout(8000) });
  if (r.status === 404) return {};
  if (!r.ok) throw new Error(`Firestore ${ruta} ${r.status}`);
  return dec((await r.json()).fields);
}
async function guardarAvisos(datos) {
  const mask = Object.keys(datos).map(k => '&updateMask.fieldPaths=' + encodeURIComponent(k)).join('');
  const r = await fetch(`${APP}/energia_fusionsolar/_avisos?key=${APP_KEY}${mask}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fields: Object.fromEntries(Object.entries(datos).map(([k, v]) => [k, enc(v)])) }), signal: AbortSignal.timeout(8000) });
  if (!r.ok) console.error('Firestore al guardar avisos', r.status, (await r.text()).slice(0, 200));
}
async function wsp(tel, clave, texto) {
  try {
    const r = await fetch(`https://api.callmebot.com/whatsapp.php?phone=${tel}&text=${encodeURIComponent(texto)}&apikey=${encodeURIComponent(clave)}`, { signal: AbortSignal.timeout(15000) });
    if (!r.ok) console.error('CallMeBot respondió', r.status);
    return r.ok;
  } catch (e) { console.error('CallMeBot:', e.message); return false; }
}
export function chile(t) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: ZONA, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(t)).map(x => [x.type, x.value]));
  return { dia: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour}:${p.minute}`, h: +p.hour, min: +p.hour * 60 + +p.minute };
}
// Radiación (W/m²) en el campo a la hora del último dato del robot: medida por satélite (GOES-19, vía Open-Meteo, cada
// 10 min, ~20 min de atraso); si no responde, la del modelo de Open-Meteo
async function solA(t) {
  const c = chile(t), q = `latitude=${LL[0]}&longitude=${LL[1]}&timezone=America%2FSantiago&past_days=1&forecast_days=1&hourly=shortwave_radiation`;
  for (const u of [`https://satellite-api.open-meteo.com/v1/archive?${q}&models=satellite_radiation_seamless`, `https://api.open-meteo.com/v1/forecast?${q}`]) {
    try {
      const j = await (await fetch(u, { signal: AbortSignal.timeout(8000) })).json();
      const i = (j.hourly.time || []).indexOf(`${c.dia}T${String(c.h + 1).padStart(2, '0')}:00`); // promedio de la hora anterior
      const v = i >= 0 ? j.hourly.shortwave_radiation[i] : null;
      if (v != null) return v;
    } catch (e) { }
  }
  return null;
}

// Revisa el estado y devuelve los problemas activos: { clave: texto }
export function problemas(E, ahora, rad) {
  const P = {}, kwp = E.kwp || 420, c = chile(ahora), fresco = E.ts && ahora - E.ts < 100 * 60000;
  if (E.ok === false) P.robot = `El robot de FusionSolar no pudo leer la página${E.codigo === 'CLAVE' ? ' (usuario o clave: revisa config.txt en el PC de la oficina)' : E.codigo === 'CODIGO' ? ' (pide un código: entra una vez con probar-fusionsolar.bat en el PC de la oficina)' : ''}: ${E.error || ''}`;
  else if (E.ts && ahora - E.ts > 4 * 3600000 && c.h >= 8 && c.h <= 21) P.robot = `El robot de FusionSolar no envía datos desde ${chile(E.ts).dia === c.dia ? 'las ' + chile(E.ts).hm : 'el ' + chile(E.ts).dia.slice(8) + '-' + chile(E.ts).dia.slice(5, 7)}. El PC de la oficina puede estar apagado (corte de luz) o sin internet.`;
  if (E.ok === false || !fresco) return P; // sin datos frescos no se juzga la planta
  const a = E.alarmas;
  if (a && a.total > 0) P.alarmas = `FusionSolar tiene ${a.total} alarma${a.total === 1 ? '' : 's'} activa${a.total === 1 ? '' : 's'} (${[['criticas', 'crítica'], ['mayores', 'mayor'], ['menores', 'menor'], ['advertencias', 'advertencia']].filter(([k]) => a[k]).map(([k, t]) => a[k] + ' ' + t + (a[k] > 1 ? (t.endsWith('r') ? 'es' : 's') : '')).join(', ')}). Mira el detalle en la app FusionSolar.`;
  if (E.plantStatus && E.plantStatus !== 'connected') P.planta = `FusionSolar muestra la planta ${E.plantStatus === 'disconnected' ? 'DESCONECTADA' : E.plantStatus === 'faulty' ? 'CON FALLA' : E.plantStatus}.`;
  if (rad != null && rad >= 300 && E.potenciaKw != null && E.potenciaKw < 0.03 * kwp) P.sinGenerar = `La planta está generando solo ${E.potenciaKw} kW con buen sol (${Math.round(rad)} W/m²). Puede ser un corte de luz de la red (los inversores se apagan solos), una desconexión o una falla.`;
  const I = (E.inversores || []).filter(i => i.kw != null);
  if (I.length >= 2) {
    const max = Math.max(...I.map(i => i.kw)), caido = I.find(i => i.kw < 0.1 * max);
    if (caido && max >= 30) P.inversor = `El ${caido.nombre || 'inversor'} casi no genera (${caido.kw} kW) mientras el otro da ${max} kW${caido.estado ? ' · estado: ' + caido.estado : ''}.`;
  }
  return P;
}

export default async function handler() {
  try {
    const [E, A, R] = await Promise.all([leer(APP, APP_KEY, 'energia_fusionsolar/_estado'), leer(APP, APP_KEY, 'energia_fusionsolar/_avisos'), leer(INV, INV_KEY, 'dte_recibidos/_robot')]);
    if (A.activo === false || !E.ts) return;
    const tel = String(R.wspTel || '').replace(/\D/g, ''), clave = String(R.wspKey || '').trim();
    if (!tel || !clave) return;
    const ahora = Date.now(), hoy = chile(ahora).dia;
    const rad = E.potenciaKw != null && E.potenciaKw < 0.03 * (E.kwp || 420) ? await solA(E.ts) : null;
    const P = problemas(E, ahora, rad), prev = A.activos || {}, nuevos = {}, lineas = [];
    for (const [k, t] of Object.entries(P)) {
      const antes = prev[k];
      // Una vez por día por problema; las alarmas, además, cuando suben
      const repetir = !antes || chile(antes.ts).dia !== hoy || (k === 'alarmas' && (E.alarmas.total || 0) > (antes.n || 0));
      nuevos[k] = repetir ? { ts: ahora, n: k === 'alarmas' ? E.alarmas.total : 0 } : antes;
      if (repetir) lineas.push('⚠️ ' + t);
    }
    const NOMBRE = { robot: 'el robot de FusionSolar volvió a leer la página', alarmas: 'FusionSolar ya no tiene alarmas activas', planta: 'la planta volvió a aparecer conectada', sinGenerar: `la planta volvió a generar (${E.potenciaKw} kW)`, inversor: 'los dos inversores están generando' };
    const resueltos = Object.keys(prev).filter(k => !P[k] && prev[k]);
    for (const k of resueltos) lineas.push('✅ Solar: ' + (NOMBRE[k] || k + ' resuelto') + '.');
    if (!lineas.length) return;
    const txt = `☀️ Planta solar Los Maitenes\n${lineas.join('\n')}`;
    if (await wsp(tel, clave, txt)) await guardarAvisos({ activos: nuevos, ultimoAviso: ahora, ultimoTexto: txt.slice(0, 900) });
    console.log('Aviso solar:', lineas.join(' | '));
  } catch (err) {
    console.error('Vigía solar:', err.message);
  }
}
