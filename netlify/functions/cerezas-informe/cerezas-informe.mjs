// Netlify Function (v2): /api/cerezas-informe — envía el registro acumulado del día de Cerezas.
// La llama el celular que acaba de subir registros (o un administrador con "Enviar ahora"), con las pesadas del día que
// ya tiene en memoria (así no se gastan lecturas extra de Firestore). Los destinatarios NO vienen del celular: se leen
// de config/cerezas → informe. Arma PDF + CSV, envía el correo (Brevo) y el resumen por WhatsApp (CallMeBot) y deja el
// resultado en config/cerezas_envio. El cierre del día lo hace netlify/functions/cerezas-cierre (cada hora desde la hora
// de cierre configurada).
//   GET  → { correoListo }  (si están puestas las claves del correo en Netlify)
//   POST { dia, cols, filas, motivo, por, alias, dispositivo, soloPdf }
import { json, fsGet, pesadasDeFilas, armarInforme, enviarInforme, guardarEstado, correoListo, datosResumen, guardarResumen } from './informe.mjs';

export const config = { path: '/api/cerezas-informe' };

export default async function handler(req) {
  if (req.method === 'GET') return json({ ok: true, correoListo: correoListo() });
  if (req.method !== 'POST') return json({ ok: false, error: 'Método no permitido' }, 405);
  let b;
  try { b = await req.json(); } catch (e) { return json({ ok: false, error: 'Datos inválidos' }, 400); }
  const dia = String(b.dia || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) return json({ ok: false, error: 'Falta el día' }, 400);
  if (Array.isArray(b.filas) && b.filas.length > 40000) return json({ ok: false, error: 'Demasiadas pesadas en un envío' }, 413);
  const pesadas = pesadasDeFilas(b.cols, b.filas, dia);
  const motivo = ['auto', 'manual', 'salida'].includes(b.motivo) ? b.motivo : 'auto';
  const por = String(b.por || '').slice(0, 60), alias = String(b.alias || '').slice(0, 60), dispositivo = String(b.dispositivo || '').slice(0, 60);

  // Solo el PDF, para compartirlo desde el celular (WhatsApp, correo, etc.)
  if (b.soloPdf) {
    const cfg = await fsGet('config/cerezas').catch(() => null);
    const [extra] = await Promise.all([datosResumen(dia, cfg, b).catch(() => null), guardarResumen(dia, pesadas)]);
    const inf = armarInforme({ dia, pesadas, por, alias, motivo: 'manual', extra });
    return new Response(inf.pdf, { headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${inf.nombrePdf}"`, 'Cache-Control': 'no-store' } });
  }

  try {
    const [cfg, estado] = await Promise.all([fsGet('config/cerezas'), fsGet('config/cerezas_envio')]);
    const ci = (cfg && cfg.informe) || {};
    const resumenGuardado = guardarResumen(dia, pesadas);   // acumulado por hora para comparar los días siguientes
    if (!(Array.isArray(ci.correos) && ci.correos.length) && !ci.wsp) return json({ ok: false, error: 'No hay destinatarios configurados (Configuración → Envío automático)' });
    // Dos celulares que suben casi al mismo tiempo: solo envía el primero
    if (motivo !== 'manual' && estado && estado.ultimo && Date.now() - estado.ultimo < 120000 && estado.dia === dia && (estado.nTotal || estado.n || 0) >= pesadas.length) return json({ ok: false, omitido: true, error: 'Ya se envió hace menos de 2 minutos' });
    const extra = await datosResumen(dia, cfg, b).catch(() => null);
    const inf = armarInforme({ dia, pesadas, por, alias, motivo, extra });
    const res = await enviarInforme(inf, ci);
    await resumenGuardado;
    const { algunoOk, errores } = await guardarEstado(inf, res, { por, alias, dispositivo, motivo });
    return json({ ok: algunoOk, n: inf.n, kg: inf.kg, correo: res.correo, wsp: res.wsp, correos: res.correos, error: errores });
  } catch (e) {
    return json({ ok: false, error: e.message }, 502);
  }
}
