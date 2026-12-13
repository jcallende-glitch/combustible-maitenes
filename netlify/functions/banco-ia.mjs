// Netlify Background Function (v2): /api/banco-ia — 🏦 Libro de banco: la IA revisa los movimientos de la cartola que la app
// no pudo conciliar sola y sugiere con qué se relaciona cada uno (pagos ya registrados, facturas por pagar o una cuenta del plan).
// JC, 12-12-2026: "también le deberíamos meter la opción de análisis con IA para detectar las relaciones".
// Corre en segundo plano (hasta 15 min): responde 202 al tiro y deja el resultado en Firestore (proyecto inventario,
// banco_movs/_ia: estado, sugerencias). La app lo escucha, revisa cada sugerencia contra sus datos (montos, ids) y la muestra
// en el movimiento para que JC la acepte o no. La IA nunca concilia sola.
// Variables de entorno (Netlify): ANTHROPIC_API_KEY (la misma de la lectura de documentos), ADMIN_PIN opcional.
// Seguridad: solo corre si el PIN existe en config/pines (proyecto combustible) o es ADMIN_PIN.

export const config = { path: '/api/banco-ia', background: true };

const PINES_URL = 'https://firestore.googleapis.com/v1/projects/combustible-los-maitenes/databases/(default)/documents/config/pines?key=AIzaSyAVsios3N97MQVPJLC94qEOXGJNmKzK9RI';
const DOC_URL = 'https://firestore.googleapis.com/v1/projects/inventario-los-maitenes-aa79c/databases/(default)/documents/banco_movs/_ia';
const KEY_INV = 'AIzaSyCNp1RaGDdZfc63jZ4hxXUjUwr9xRZxMsw';
const MODELO = 'claude-sonnet-5-5';

const HERRAMIENTA = {
  name: 'sugerir_conciliacion',
  description: 'Entrega, para cada movimiento de la cartola, con qué se relaciona.',
  input_schema: {
    type: 'object',
    properties: {
      sugerencias: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            movimiento: { type: 'string', description: 'id del movimiento (de "movimientos")' },
            tipo: { type: 'string', enum: ['pagos_registrados', 'facturas', 'cuenta', 'ninguna'] },
            pagos: { type: 'array', items: { type: 'string' }, description: 'ids de "pagos_registrados" (solo si tipo = pagos_registrados)' },
            facturas: { type: 'array', items: { type: 'string' }, description: 'ids de "facturas_por_pagar" (solo si tipo = facturas)' },
            cuenta: { type: 'string', description: 'código de la cuenta del plan (solo si tipo = cuenta)' },
            nota: { type: 'string', description: 'nota corta para la contabilidad, por ejemplo "Previred noviembre" o "cobro factura 123 Carozzi"' },
            confianza: { type: 'string', enum: ['alta', 'media', 'baja'] },
            motivo: { type: 'string', description: 'por qué, en una frase corta en español de Chile' },
          },
          required: ['movimiento', 'tipo', 'confianza', 'motivo'],
        },
      },
    },
    required: ['sugerencias'],
  },
};

const PROMPT = `Eres asistente contable de una empresa agrícola chilena (Agrícola La Reserva, campo Los Maitenes, Ñuble). Recibes los movimientos de la cartola de su cuenta corriente en el Banco de Chile que la app no pudo conciliar sola, y además: las facturas de proveedores por pagar (con su saldo), los pagos ya registrados en la app que todavía no se ligan a un movimiento del banco, el plan de cuentas y ejemplos de movimientos ya conciliados.

Para CADA movimiento sugiere con qué se relaciona. Llama UNA vez a la herramienta sugerir_conciliacion con todas las sugerencias:
- pagos_registrados: el cargo corresponde a uno o más pagos ya registrados (la suma de los montos debe ser igual al cargo, con ±2 pesos).
- facturas: el cargo paga una o más facturas por pagar, completas o con abono (la suma de los saldos debe cubrir el cargo). Si es un abono, indica las facturas del proveedor a las que se abona: la app reparte el monto desde la que vence primero. Si la glosa trae N° de factura, úsalos.
- cuenta: no hay factura. Por ejemplo: sueldos o anticipos (glosas con nombres de personas o "REMUNERACIONES"), Previred (leyes sociales), Tesorería o SII (F29 e impuestos), cuotas de créditos o leasing, comisiones e intereses del banco, traspasos entre cuentas propias, cobros de clientes en los abonos (Carozzi, Agrichile, Orafti/Beneo, Alifrut, Curimapu, compradores de cereza…). Usa el código del plan de cuentas que corresponda; si dudas entre dos, elige la más probable y dilo en el motivo.
- ninguna: si no hay forma razonable de saberlo.

Cómo cruzar: monto exacto; RUT (si el movimiento trae rut_destinatario, destinatario y mensaje, vienen del detalle de transferencias del banco: el RUT del destinatario es la señal más fuerte; si es otro RUT puede ser una empresa relacionada, un factoring o el dueño, y el nombre puede venir abreviado o distinto a la razón social; la glosa también puede traer el RUT sin puntos ni dígito verificador); nombre o abreviatura de la razón social (el banco corta los nombres); N° de factura o de operación; y fechas (un pago suele ser el mismo día o pocos días después de registrado, y después de la fecha de la factura). Aprende de los ejemplos ya conciliados: la misma glosa suele ir al mismo destino. Usa solo ids que vengan en los datos; no inventes. Confianza "alta" solo si el monto calza exacto y además hay otra señal (RUT, nombre, N° o fecha).`;

function aValor(v) {
  if (v == null) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(aValor) } };
  if (typeof v === 'object') return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, aValor(x)])) } };
  return { stringValue: String(v) };
}
async function guardar(datos) {
  const mask = Object.keys(datos).map(k => 'updateMask.fieldPaths=' + encodeURIComponent(k)).join('&');
  try {
    const r = await fetch(`${DOC_URL}?key=${KEY_INV}&${mask}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: Object.fromEntries(Object.entries(datos).map(([k, v]) => [k, aValor(v)])) }) });
    if (!r.ok) console.warn('banco-ia: Firestore', r.status, await r.text().catch(() => ''));
  } catch (e) { console.warn('banco-ia: Firestore', e.message); }
}
async function pinValido(pin, adminPin) {
  if (!pin) return false;
  if (adminPin && pin === adminPin) return true;
  try { const r = await fetch(PINES_URL); if (!r.ok) return false; const j = await r.json(); return Object.values(j.fields || {}).some(f => f && f.stringValue === pin); } catch (e) { return false; }
}
const txt = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);
export function limpiar(lista, ids) {
  const T = ['pagos_registrados', 'facturas', 'cuenta', 'ninguna'], C = ['alta', 'media', 'baja'];
  return (Array.isArray(lista) ? lista : []).filter(s => s && ids.has(String(s.movimiento))).slice(0, 120).map(s => ({
    movimiento: String(s.movimiento), tipo: T.includes(s.tipo) ? s.tipo : 'ninguna', confianza: C.includes(s.confianza) ? s.confianza : 'baja', motivo: txt(s.motivo, 400), nota: txt(s.nota, 120), cuenta: txt(s.cuenta, 20),
    pagos: (Array.isArray(s.pagos) ? s.pagos : []).slice(0, 20).map(x => txt(x, 80)), facturas: (Array.isArray(s.facturas) ? s.facturas : []).slice(0, 20).map(x => txt(x && x.id ? x.id : x, 80)),
  }));
}

export default async function handler(req) {
  if (req.method !== 'POST') return new Response('Método no permitido', { status: 405 });
  const env = k => ((globalThis.Netlify && Netlify.env.get(k)) || process.env[k] || '').trim();
  let b = {}; try { b = await req.json(); } catch (e) {}
  const ahora = Date.now(), por = txt(b.usuario, 60), datos = b.datos || {}, movs = Array.isArray(datos.movimientos) ? datos.movimientos : [];
  const fallo = msg => guardar({ estado: 'error', error: msg, fin: Date.now(), por });
  if (!(await pinValido(String(b.pin || '').trim(), env('ADMIN_PIN')))) { await fallo('PIN no válido para usar la IA'); return; }
  const apiKey = env('ANTHROPIC_API_KEY');
  if (!apiKey) { await fallo('Falta la clave de IA en Netlify (ANTHROPIC_API_KEY)'); return; }
  const json = JSON.stringify(datos);
  if (!movs.length) { await fallo('No llegaron movimientos'); return; }
  if (json.length > 400000) { await fallo('Demasiados datos: revisa un mes con menos movimientos pendientes'); return; }
  await guardar({ estado: 'en curso', inicio: ahora, fin: 0, error: '', por, n: movs.length, procesado: false });
  let msgs = [{ role: 'user', content: PROMPT + '\n\nDatos (JSON):\n' + json }];
  for (let intento = 0; intento < 2; intento++) {
    let r;
    try {
      r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: MODELO, max_tokens: 24000, thinking: { type: 'between_tools' }, tools: [HERRAMIENTA], tool_choice: { type: 'auto' }, messages: msgs }) });
    } catch (e) { await fallo('No se pudo contactar el servicio de IA'); return; }
    if (!r.ok) { let d = ''; try { const e = await r.json(); d = e && e.error && e.error.message ? ': ' + e.error.message : ''; } catch (e) {} await fallo('El servicio de IA respondió con error (' + r.status + ')' + d); return; }
    const j = await r.json(), u = (j.content || []).find(x => x.type === 'tool_use' && x.name === 'sugerir_conciliacion');
    if (u) {
      const sug = limpiar(u.input && u.input.sugerencias, new Set(movs.map(m => String(m.id))));
      await guardar({ estado: 'listo', fin: Date.now(), error: '', sugerencias: sug, procesado: false });
      return;
    }
    msgs = [...msgs, { role: 'assistant', content: j.content || [] }, { role: 'user', content: 'Entrega las sugerencias llamando a la herramienta sugerir_conciliacion.' }];
  }
  await fallo('La IA no entregó sugerencias');
}
