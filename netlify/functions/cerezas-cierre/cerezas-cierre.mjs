// Netlify Scheduled Function: cierre diario de Cerezas. Corre cada hora (a los 5 minutos) y, desde la hora de cierre
// configurada en la app (Configuración → Envío automático; por defecto 16:00, hora de Chile), manda el registro
// completo del día por correo y WhatsApp si hay pesadas subidas a la app después del último envío. Si un celular sube
// más tarde, en la vuelta siguiente se manda otra vez con todo. Si el último envío ya tenía todo, no hace nada.
// Lecturas de Firestore: 1 por vuelta antes de la hora de cierre; después, 3 por vuelta; y si hay algo nuevo, además
// una por cada pesada del día.
import { fsGet, fsContarDia, fsPesadasDia, diaChile, horaLocalChile, armarInforme, enviarInforme, guardarEstado, datosResumen, guardarResumen } from '../cerezas-informe/informe.mjs';

export const config = { schedule: '5 * * * *' };

export default async function handler() {
  try {
    const cfg = await fsGet('config/cerezas'), ci = (cfg && cfg.informe) || {};
    if (ci.cierre === false || (!(Array.isArray(ci.correos) && ci.correos.length) && !ci.wsp)) return;
    const horaCierre = Number(ci.horaCierre) >= 1 && Number(ci.horaCierre) <= 23 ? Number(ci.horaCierre) : 16;
    if (horaLocalChile() < horaCierre) return;
    const dia = diaChile(), estado = (await fsGet('config/cerezas_envio')) || {};
    const n = await fsContarDia(dia);
    if (!n) return;
    if (estado.dia === dia && (estado.nTotal || estado.n || 0) >= n) { console.log(`Cierre ${dia}: el último envío ya tenía las ${n} pesadas`); return; }
    const pesadas = await fsPesadasDia(dia);
    await guardarResumen(dia, pesadas);
    const extra = await datosResumen(dia, cfg).catch(() => null);
    const inf = armarInforme({ dia, pesadas, motivo: 'cierre', extra });
    const res = await enviarInforme(inf, ci);
    const r = await guardarEstado(inf, res, { por: 'Cierre automático', alias: '', dispositivo: '', motivo: 'cierre' });
    console.log(`Cierre ${dia}: ${inf.n} pesadas, ${inf.kg} kg · ${r.algunoOk ? 'enviado' : 'no se pudo enviar'} ${r.errores}`);
  } catch (e) {
    console.error('Cierre Cerezas:', e.message);
  }
}
