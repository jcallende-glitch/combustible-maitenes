// Netlify Scheduled Function: vigila al robot SII del computador (motor = pc).
// Corre cada hora, a los 20 minutos. Si ya pasó 1 hora desde un horario del robot (o 45 minutos desde un
// "Actualizar ahora") y el computador no revisó, avisa por WhatsApp con CallMeBot, al mismo teléfono y con la
// misma clave que guarda la app en dte_recibidos/_robot (wspTel, wspKey). Mientras siga sin revisar, avisa una
// sola vez por día. Cuando el computador vuelve a revisar, avisa que volvió.
// Se apaga desde la app (Contabilidad → Configuración → Aviso por WhatsApp), que guarda wspApagado = false.
// Firestore: 1 lectura por vuelta; escribe solo cuando avisa.

export const config = { schedule: '20 * * * *' };

const PROYECTO = 'inventario-los-maitenes-aa79c';
const KEY = 'AIzaSyCNp1RaGDdZfc63jZ4hxXUjUwr9xRZxMsw'; // clave web pública de Firebase (la misma de la app y del robot)
const DOC = `https://firestore.googleapis.com/v1/projects/${PROYECTO}/databases/(default)/documents/dte_recibidos/_robot`;
const ZONA = 'America/Santiago';
const HORARIOS_DEF = '08:00,13:00,18:00';
const MARGEN_HORARIO = 60 * 60000, MARGEN_PEDIDO = 45 * 60000;

const dec = f => {
  const o = {};
  for (const [k, v] of Object.entries(f || {})) o[k] = 'stringValue' in v ? v.stringValue : 'booleanValue' in v ? v.booleanValue : 'integerValue' in v ? Number(v.integerValue) : 'doubleValue' in v ? v.doubleValue : null;
  return o;
};
const enc = v => typeof v === 'number' ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }) : typeof v === 'boolean' ? { booleanValue: v } : { stringValue: String(v ?? '') };

// Fecha y hora de Chile de un instante
export function chile(t) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: ZONA, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(t)).map(x => [x.type, x.value]));
  return { dia: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour}:${p.minute}`, min: +p.hour * 60 + +p.minute, seg: +p.second };
}
export function cuandoTxt(t, ahora = Date.now()) {
  const a = chile(t);
  if (a.dia === chile(ahora).dia) return 'hoy a las ' + a.hm;
  if (a.dia === chile(ahora - 86400000).dia) return 'ayer a las ' + a.hm;
  return `el ${a.dia.slice(8)}-${a.dia.slice(5, 7)} a las ${a.hm}`;
}
// Última señal de vida del robot del computador
export const ultimaSenal = r => Math.max(r.ultimaEjecucion || 0, r.ultimoIntento || 0, r.inicioTs || 0, r.histUltimoIntento || 0, r.histTs || 0);

// ¿Hay un horario (o un "Actualizar ahora") que el computador debió atender y no atendió?
export function pendiente(r, ahora = Date.now()) {
  const c = chile(ahora), medianoche = ahora - (c.min * 60 + c.seg) * 1000 - (ahora % 1000);
  let debe = 0, motivo = '';
  for (const h of String(r.horarios || HORARIOS_DEF).split(',')) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(h.trim()); if (!m) continue;
    const t = medianoche + (+m[1] * 60 + +m[2]) * 60000;
    if (t + MARGEN_HORARIO <= ahora && t > debe) { debe = t; motivo = `a las ${m[1].padStart(2, '0')}:${m[2]}`; }
  }
  const s = r.solicitudTs || 0;
  if (s && s > (r.solicitudAtendidaTs || 0) && s + MARGEN_PEDIDO <= ahora && ahora - s < 86400000 && s > debe) { debe = s; motivo = `el "Actualizar ahora" que se pidió ${cuandoTxt(s, ahora)}`; }
  const ult = ultimaSenal(r);
  if (!debe || debe <= (r.motorTs || 0) || ult >= debe) return { ok: true, ult };
  return { ok: false, debe, motivo, ult };
}

async function wsp(tel, clave, texto) {
  try {
    const res = await fetch(`https://api.callmebot.com/whatsapp.php?phone=${tel}&text=${encodeURIComponent(texto)}&apikey=${encodeURIComponent(clave)}`, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) console.error('CallMeBot respondió', res.status);
    return res.ok;
  } catch (e) { console.error('CallMeBot:', e.message); return false; }
}
async function guardar(datos) {
  const fields = Object.fromEntries(Object.entries(datos).map(([k, v]) => [k, enc(v)]));
  const mask = Object.keys(datos).map(k => '&updateMask.fieldPaths=' + encodeURIComponent(k)).join('');
  const res = await fetch(`${DOC}?key=${KEY}${mask}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fields }), signal: AbortSignal.timeout(8000) });
  if (!res.ok) console.error('Firestore al guardar', res.status, (await res.text()).slice(0, 200));
}

export default async function handler() {
  try {
    const res = await fetch(`${DOC}?key=${KEY}`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) { console.error('Firestore', res.status); return; }
    const r = dec((await res.json()).fields);
    if (r.motor === 'nube' || r.pausado || r.wspApagado === false) return; // la nube y las pausas tienen sus propios avisos
    const tel = String(r.wspTel || '').replace(/\D/g, ''), clave = String(r.wspKey || '').trim();
    if (!tel || !clave) return;
    const ahora = Date.now(), e = pendiente(r, ahora);
    const pc = r.pc && r.pc !== 'nube' ? 'computador del robot (' + r.pc + ')' : 'computador del robot';
    if (e.ok) {
      if (r.pcAvisoTs && e.ult > r.pcAvisoTs) {
        await wsp(tel, clave, `✅ Robot SII: el ${pc} volvió a revisar ${cuandoTxt(e.ult, ahora)}. Todo normal.`);
        await guardar({ pcAvisoTs: 0, pcAvisoDe: '' });
      }
      return;
    }
    // Ya avisó hoy y el computador no ha dado señales desde entonces
    if (r.pcAvisoTs && e.ult <= r.pcAvisoTs && chile(r.pcAvisoTs).dia === chile(ahora).dia) return;
    const txt = `⚠️ Robot SII: el ${pc} no revisó ${e.motivo}.\nÚltima revisión: ${e.ult ? cuandoTxt(e.ult, ahora) : 'ninguna'}.\n`
      + 'Puede estar apagado (corte de luz), sin internet o suspendido. Préndelo con el botón de encendido: entra solo a Windows y el robot se pone al día.';
    if (await wsp(tel, clave, txt)) await guardar({ pcAvisoTs: ahora, pcAvisoDe: e.motivo });
    console.log('Aviso enviado:', e.motivo);
  } catch (err) {
    console.error('Vigía robot PC:', err.message);
  }
}
