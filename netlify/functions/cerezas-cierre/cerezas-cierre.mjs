// Netlify Scheduled Function: cierre diario de Cerezas, todos los días a las 00:30 UTC (21:30 en Chile con horario de
// verano, que es cuando se cosecha). Si quedaron pesadas del día subidas a la app después del último envío, manda el
// registro completo del día por correo y WhatsApp. Si el último envío ya tenía todo, no hace nada.
// Lecturas de Firestore: 3 si no hay nada que enviar; si hay, además una por cada pesada del día (una vez al día).
import { fsGet, fsContarDia, fsPesadasDia, diaChile, armarInforme, enviarInforme, guardarEstado } from '../cerezas-informe/informe.mjs';

export const config = { schedule: '30 0 * * *' };

export default async function handler() {
  try {
    const cfg = await fsGet('config/cerezas'), ci = (cfg && cfg.informe) || {};
    if (ci.cierre === false || (!(Array.isArray(ci.correos) && ci.correos.length) && !ci.wsp)) { console.log('Cierre: sin envío configurado'); return; }
    const dia = diaChile(), estado = (await fsGet('config/cerezas_envio')) || {};
    const n = await fsContarDia(dia);
    if (!n) { console.log(`Cierre ${dia}: sin pesadas`); return; }
    if (estado.dia === dia && (estado.n || 0) >= n) { console.log(`Cierre ${dia}: el último envío ya tenía las ${n} pesadas`); return; }
    const pesadas = await fsPesadasDia(dia);
    const inf = armarInforme({ dia, pesadas, motivo: 'cierre' });
    const res = await enviarInforme(inf, ci);
    const r = await guardarEstado(inf, res, { por: 'Cierre automático', alias: '', dispositivo: '', motivo: 'cierre' });
    console.log(`Cierre ${dia}: ${inf.n} pesadas, ${inf.kg} kg · ${r.algunoOk ? 'enviado' : 'no se pudo enviar'} ${r.errores}`);
  } catch (e) {
    console.error('Cierre Cerezas:', e.message);
  }
}
