// Netlify Scheduled Function: reloj del ⚙️ Proceso automático de facturas y guías (ver procesar-dte.mjs).
// Cada 15 minutos mira, con 3 lecturas de Firestore, si hay algo que hacer: el robot terminó una revisión que el
// proceso no ha visto, hay paquetes en el buzón, alguien pidió procesar desde la app, o pasaron más de 6 horas
// (entre 7 y 22 h). Si hay, lanza la función en segundo plano (que puede tardar varios minutos).
import { firmaReloj } from '../lib/dte-comun.mjs';

export const config = { schedule: '*/15 * * * *' };

const KEY = 'AIzaSyCNp1RaGDdZfc63jZ4hxXUjUwr9xRZxMsw';
const BASE = 'https://firestore.googleapis.com/v1/projects/inventario-los-maitenes-aa79c/databases/(default)/documents';
const num = v => v ? Number(v.integerValue ?? v.doubleValue ?? 0) : 0;
async function leer(id) { const r = await fetch(`${BASE}/dte_recibidos/${id}?key=${KEY}`); return r.ok ? ((await r.json()).fields || {}) : {}; }

export default async () => {
  const env = k => ((globalThis.Netlify && Netlify.env.get(k)) || process.env[k] || '').trim();
  const secreto = env('ANTHROPIC_API_KEY'); if (!secreto) { console.log('sin ANTHROPIC_API_KEY'); return; }
  const [robot, proc] = await Promise.all([leer('_robot'), leer('_proceso')]);
  let buzon = false;
  try {
    const r = await fetch(`${BASE}:runQuery?key=${KEY}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ structuredQuery: { from: [{ collectionId: 'dte_recibidos' }], where: { fieldFilter: { field: { fieldPath: 'buzon' }, op: 'EQUAL', value: { booleanValue: true } } }, limit: 1 } }) });
    buzon = r.ok && (await r.json()).some(x => x.document);
  } catch (e) {}
  const ahora = Date.now(), ult = num(proc.ultimoTs), enCurso = proc.enCurso && proc.enCurso.booleanValue && ahora - num(proc.enCursoTs) < 14 * 60000;
  const hora = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Santiago', hour: '2-digit', hourCycle: 'h23' }).format(ahora));
  const motivo = buzon ? 'buzón' : num(robot.ultimaEjecucion) > num(proc.robotVisto) ? 'el robot revisó el SII' : num(proc.pedidoTs) > ult ? 'pedido desde la app' : (ahora - ult > 6 * 3600e3 && hora >= 7 && hora <= 22) ? 'revisión periódica' : '';
  if (!motivo || enCurso) return;
  const base = (process.env.URL || 'https://combustiblelosmaitenes.netlify.app').replace(/\/$/, '');
  const r = await fetch(`${base}/api/procesar-dte`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ firma: firmaReloj(secreto, Math.floor(ahora / 60000)), motivo }) }).catch(e => ({ ok: false, status: e.message }));
  console.log('procesar-dte lanzado:', motivo, r.status);
};
