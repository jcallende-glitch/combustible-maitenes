// Netlify Background Function (v2): /api/avellana-mundo — "Perspectiva mundial" de la avellana.
// La IA (Claude, con búsqueda en internet) revisa noticias y datos recientes en una lista acotada de fuentes (Turquía,
// Italia, EE.UU., Georgia/Azerbaiyán, Chile, demanda, clima) y entrega un panorama estructurado: perspectiva para el
// precio, factores al alza o a la baja con fecha y fuente, precios de referencia y qué vigilar.
// Corre en segundo plano (hasta 15 min): responde 202 al tiro y deja el resultado en Firestore
// (proyecto inventario, flujo_caja/_avellana_mundo), que la app escucha.
// Variables de entorno (Netlify): ANTHROPIC_API_KEY (la misma de la lectura de documentos), ADMIN_PIN opcional.
// Seguridad: solo busca si el PIN existe en config/pines (proyecto combustible) o es ADMIN_PIN.

export const config = { path: '/api/avellana-mundo', background: true };

const MODELO = 'claude-sonnet-5-5';
const PINES_URL = 'https://firestore.googleapis.com/v1/projects/combustible-los-maitenes/databases/(default)/documents/config/pines?key=AIzaSyAVsios3N97MQVPJLC94qEOXGJNmKzK9RI';
const DOC_URL = 'https://firestore.googleapis.com/v1/projects/inventario-los-maitenes-aa79c/databases/(default)/documents/flujo_caja/_avellana_mundo';
const KEY_INV = 'AIzaSyCNp1RaGDdZfc63jZ4hxXUjUwr9xRZxMsw';
const MAX_BUSQUEDAS = 15, MAX_VUELTAS = 8;

// Fuentes por defecto (dominios). En la app se pueden cambiar; si la lista queda vacía se busca en toda la web.
// ODEPA no va: su sitio no permite acceso automatizado. Reuters tampoco: bloquea al buscador de la IA. Si otro sitio
// de la lista está bloqueado para la IA, se saca solo y se vuelve a intentar (queda anotado en "excluidas").
export const FUENTES_DEFECTO = [
  'kib.org.tr', 'tmo.gov.tr', 'giresuntb.org.tr', 'ordutb.org.tr', 'ekonomigazetesi.com', 'dunya.com', 'commodity-board.com', 'aa.com.tr', 'hurriyetdailynews.com', 'dailysabah.com',
  'nutfruit.org', 'fas.usda.gov', 'apps.fas.usda.gov', 'nass.usda.gov', 'oregonhazelnuts.org', 'expana.com', 'freshplaza.com', 'fruitnet.com', 'foodnavigator.com', 'confectionerynews.com',
  'ismeamercati.it', 'corriereortofrutticolo.it', 'bm.ge', 'georgiatoday.ge', 'report.az', 'azernews.az',
  'freshfruitportal.com', 'portalfruticola.com', 'redagricola.com', 'simfruit.cl', 'chilenut.cl', 'df.cl',
];
export const TEMAS = ['Turquía: cosecha', 'Turquía: precios y TMO', 'Turquía: exportaciones y lira', 'Italia', 'Estados Unidos', 'Georgia y Azerbaiyán', 'Chile y hemisferio sur', 'Demanda', 'Clima y próxima cosecha', 'Otro'];

const HERRAMIENTA = {
  name: 'entregar_panorama',
  description: 'Entrega el panorama mundial de la avellana, con fuentes, para el productor chileno.',
  input_schema: {
    type: 'object',
    properties: {
      resumen: { type: 'string', description: '3 a 6 frases en español de Chile: qué está pasando en el mundo y qué significa para el precio KİB sep–feb y la cosecha chilena de marzo.' },
      perspectiva: { type: 'string', enum: ['alza', 'baja', 'estable', 'incierta'], description: 'Hacia dónde apunta el precio de referencia en los próximos meses.' },
      confianza: { type: 'string', enum: ['alta', 'media', 'baja'] },
      factores: {
        type: 'array', description: 'Hechos concretos y recientes, uno por elemento, del más importante al menos importante (máximo 14).',
        items: {
          type: 'object',
          properties: {
            tema: { type: 'string', enum: TEMAS },
            efecto: { type: 'string', enum: ['alza', 'baja', 'neutro'], description: 'Efecto probable sobre el precio de la avellana.' },
            titulo: { type: 'string', description: 'Frase corta (máx. 12 palabras).' },
            detalle: { type: 'string', description: 'El dato con cifras, en 1 o 2 frases.' },
            fecha: { type: 'string', description: 'Fecha de la noticia o del dato, AAAA-MM-DD.' },
            fuente: { type: 'string', description: 'Nombre del medio u organismo.' },
            url: { type: 'string' },
          },
          required: ['tema', 'efecto', 'titulo', 'detalle', 'fuente'],
        },
      },
      precios: {
        type: 'array', description: 'Precios de referencia encontrados (pepa FOB, bolsas turcas, TMO, productor EE.UU./Italia/Chile).',
        items: {
          type: 'object',
          properties: {
            mercado: { type: 'string', description: 'Ej: "Pepa natural 11–13 mm FOB Estambul", "Bolsa de Giresun (con cáscara)", "TMO Giresun".' },
            valor: { type: 'number' }, moneda: { type: 'string', description: 'US$, €, TL, $' }, unidad: { type: 'string', description: 'kg, ton, lb…' },
            usd_kg: { type: 'number', description: 'Equivalente aproximado en US$/kg si se puede calcular; omitir si no.' },
            fecha: { type: 'string' }, fuente: { type: 'string' }, url: { type: 'string' }, nota: { type: 'string' },
          },
          required: ['mercado', 'valor', 'moneda', 'unidad', 'fuente'],
        },
      },
      vigilar: { type: 'array', items: { type: 'string' }, description: 'Próximos hitos o datos a seguir, con fecha aproximada (máx. 6).' },
      sin_novedad: { type: 'array', items: { type: 'string', enum: TEMAS }, description: 'Temas revisados sin novedades en el período.' },
    },
    required: ['resumen', 'perspectiva', 'confianza', 'factores'],
  },
};

const prompt = (hoy, dias, contexto, conLista) => `Eres analista del mercado mundial de la avellana y trabajas para un productor chileno (Agrícola Los Maitenes, Bulnes, Ñuble).
Vende su cosecha (marzo) a Agrichile con un contrato cuyo precio es el valor de las exportaciones de avellana sin cáscara de Turquía de septiembre a febrero (boletín KİB de marzo, US$/kg de pepa); Giffoni y TGL reciben 45% × 1,16 de esa referencia y las otras variedades 45% (Barcelona 40%).

Hoy es ${hoy}. Datos del KİB que ya tiene la app (no hace falta buscarlos de nuevo, úsalos para relacionar lo demás):
${contexto || 'sin datos'}

Tarea: busca en internet${conLista ? ', priorizando las fuentes permitidas,' : ''} noticias y datos publicados en los últimos ${dias} días que puedan mover el precio de la avellana en los próximos meses. Revisa al menos un dato por tema:
1. Turquía, cosecha: estimaciones oficiales y de los exportadores, calidad, existencias.
2. Turquía, precios: compra de TMO, bolsas de Giresun y Ordu (TL/kg con cáscara), pepa natural 11–13 y 13–15 mm FOB (€/kg o US$/kg).
3. Turquía, exportaciones y lira: volumen y valor de las exportaciones, tipo de cambio.
4. Italia (Piamonte, Lazio, Campania): cosecha y precios.
5. Estados Unidos (Oregón): cosecha y precio al productor.
6. Georgia y Azerbaiyán: cosecha y exportaciones.
7. Chile y hemisferio sur (Chile, Argentina, Australia): superficie, cosecha esperada, precios pagados por la industria.
8. Demanda: Ferrero y otros compradores, cacao y chocolate, consumo.
9. Clima y riesgos para la próxima cosecha turca (heladas de primavera, sequía), fletes y aranceles.

Reglas:
- Cada factor y cada precio con su fuente, su fecha y su enlace. No inventes cifras; si no encuentras algo, ponlo en sin_novedad.
- Prefiere datos de los últimos ${dias} días; si usas algo más antiguo, dilo en el detalle.
- Si conviertes liras o euros a dólares, di qué tipo de cambio usaste.
- Indica para cada factor si empuja el precio al alza, a la baja o es neutro, pensando en el promedio de exportaciones turcas sep–feb.
- Escribe en español de Chile, claro y breve, para alguien que no es experto en mercados.
Cuando termines, entrega todo usando la herramienta entregar_panorama (una sola vez).`;

// ─────────────── Firestore (REST) ───────────────
function aValor(v) {
  if (v == null) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(aValor) } };
  if (typeof v === 'object') return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, aValor(x)])) } };
  return { stringValue: String(v) };
}
function desdeValor(v) {
  if (!v) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('booleanValue' in v) return v.booleanValue;
  if ('mapValue' in v) return Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, desdeValor(x)]));
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(desdeValor);
  return null;
}
async function leerDoc() {
  try { const r = await fetch(`${DOC_URL}?key=${KEY_INV}`); if (!r.ok) return {}; const j = await r.json(); return Object.fromEntries(Object.entries(j.fields || {}).map(([k, v]) => [k, desdeValor(v)])); } catch (e) { return {}; }
}
async function guardar(datos) {
  const mask = Object.keys(datos).map(k => 'updateMask.fieldPaths=' + encodeURIComponent(k)).join('&');
  try {
    const r = await fetch(`${DOC_URL}?key=${KEY_INV}&${mask}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: Object.fromEntries(Object.entries(datos).map(([k, v]) => [k, aValor(v)])) }) });
    if (!r.ok) console.warn('avellana-mundo: Firestore', r.status, await r.text().catch(() => ''));
  } catch (e) { console.warn('avellana-mundo: Firestore', e.message); }
}
async function pinValido(pin, adminPin) {
  if (!pin) return false;
  if (adminPin && pin === adminPin) return true;
  try { const r = await fetch(PINES_URL); if (!r.ok) return false; const j = await r.json(); return Object.values(j.fields || {}).some(f => f && f.stringValue === pin); } catch (e) { return false; }
}

// ─────────────── Limpieza del resultado ───────────────
const txt = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);
const url = s => /^https?:\/\/[^\s"'<>]+$/i.test(String(s || '').trim()) ? String(s).trim().slice(0, 500) : '';
const fecha = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '').trim()) ? String(s).trim() : '';
export function limpiarPanorama(p) {
  const en = (v, l, d) => l.includes(v) ? v : d;
  return {
    resumen: txt(p.resumen, 1500), perspectiva: en(p.perspectiva, ['alza', 'baja', 'estable', 'incierta'], 'incierta'), confianza: en(p.confianza, ['alta', 'media', 'baja'], 'baja'),
    factores: (Array.isArray(p.factores) ? p.factores : []).slice(0, 16).map(f => ({ tema: en(f.tema, TEMAS, 'Otro'), efecto: en(f.efecto, ['alza', 'baja', 'neutro'], 'neutro'), titulo: txt(f.titulo, 140), detalle: txt(f.detalle, 600), fecha: fecha(f.fecha), fuente: txt(f.fuente, 80), url: url(f.url) })).filter(f => f.titulo || f.detalle),
    precios: (Array.isArray(p.precios) ? p.precios : []).slice(0, 12).filter(x => isFinite(Number(x.valor))).map(x => ({ mercado: txt(x.mercado, 120), valor: Number(x.valor), moneda: txt(x.moneda, 8), unidad: txt(x.unidad, 12), usd_kg: isFinite(Number(x.usd_kg)) && x.usd_kg != null ? Number(x.usd_kg) : null, fecha: fecha(x.fecha), fuente: txt(x.fuente, 80), url: url(x.url), nota: txt(x.nota, 200) })),
    vigilar: (Array.isArray(p.vigilar) ? p.vigilar : []).slice(0, 8).map(v => txt(v, 240)).filter(Boolean),
    sin_novedad: (Array.isArray(p.sin_novedad) ? p.sin_novedad : []).filter(t => TEMAS.includes(t)),
  };
}

// ─────────────── IA con búsqueda en internet ───────────────
export async function buscarPanorama({ apiKey, hoy, dias, contexto, fuentes }) {
  const web = { type: 'web_search_20250305', name: 'web_search', max_uses: MAX_BUSQUEDAS };
  if (fuentes.length) web.allowed_domains = fuentes; else web.blocked_domains = ['odepa.gob.cl'];
  let messages = [{ role: 'user', content: prompt(hoy, dias, contexto, fuentes.length > 0) }], busquedas = 0, tokIn = 0, tokOut = 0, reintentos = 0;
  const excluidas = [];
  for (let vuelta = 0; vuelta < MAX_VUELTAS; vuelta++) {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: MODELO, max_tokens: 8000, thinking: { type: 'between_tools' }, tools: [web, HERRAMIENTA], tool_choice: { type: 'auto' }, messages }),
    });
    if (!r.ok) {
      let d = ''; try { const e = await r.json(); d = (e && e.error && e.error.message) || ''; } catch (e) {}
      // Sitios de la lista que la IA no puede leer: se sacan y se intenta de nuevo
      const m = r.status === 400 && web.allowed_domains && /not accessible/i.test(d) && /\[([^\]]*)\]/.exec(d);
      if (m && reintentos < 3) {
        const malos = (m[1].match(/[a-z0-9.-]+\.[a-z]{2,}[^'",\s]*/gi) || []).map(x => x.toLowerCase());
        const quedan = web.allowed_domains.filter(x => !malos.some(b => x === b || x.startsWith(b + '/')));
        if (malos.length && quedan.length < web.allowed_domains.length && quedan.length) { excluidas.push(...malos); web.allowed_domains = quedan; reintentos++; vuelta--; continue; }
      }
      throw new Error(`la IA respondió ${r.status}${d ? ': ' + d : ''}`);
    }
    const data = await r.json(), u = data.usage || {};
    tokIn += u.input_tokens || 0; tokOut += u.output_tokens || 0; busquedas += (u.server_tool_use && u.server_tool_use.web_search_requests) || 0;
    const uso = (data.content || []).find(b => b.type === 'tool_use' && b.name === 'entregar_panorama');
    if (uso) return { panorama: limpiarPanorama(uso.input || {}), busquedas, tokIn, tokOut, excluidas, fuentesUsadas: web.allowed_domains ? web.allowed_domains.length : 0 };
    if (data.stop_reason === 'pause_turn') { messages = [...messages, { role: 'assistant', content: data.content }]; continue; }
    // Terminó sin usar la herramienta: se le pide que entregue lo que tiene
    messages = [...messages, { role: 'assistant', content: data.content }, { role: 'user', content: 'Entrega ahora el panorama con lo que ya encontraste, usando la herramienta entregar_panorama.' }];
  }
  throw new Error('la búsqueda no terminó (demasiadas vueltas)');
}

export default async function handler(req) {
  if (req.method !== 'POST') return new Response('Método no permitido', { status: 405 });
  const env = k => ((globalThis.Netlify && Netlify.env.get(k)) || process.env[k] || '').trim();
  let b = {}; try { b = await req.json(); } catch (e) {}
  const ahora = Date.now(), por = txt(b.usuario, 60);
  if (!(await pinValido(String(b.pin || '').trim(), env('ADMIN_PIN')))) { await guardar({ estado: 'error', error: 'PIN no válido para usar la IA', fin: ahora, por }); return; }
  const apiKey = env('ANTHROPIC_API_KEY');
  if (!apiKey) { await guardar({ estado: 'error', error: 'Falta la clave de IA en Netlify (ANTHROPIC_API_KEY)', fin: ahora, por }); return; }
  const doc = await leerDoc();
  if (doc.estado === 'buscando' && ahora - (doc.inicio || 0) < 8 * 60000) return;   // ya hay una búsqueda en curso
  const fuentes = Array.isArray(doc.fuentes) ? doc.fuentes.map(x => String(x).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '')).filter(x => /^[a-z0-9.-]+\.[a-z]{2,}(\/[\w./-]*)?$/.test(x)).slice(0, 60) : FUENTES_DEFECTO;
  const dias = [30, 60, 90].includes(Number(doc.dias)) ? Number(doc.dias) : 60;
  const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  await guardar({ estado: 'buscando', inicio: ahora, por, error: '' });
  try {
    const r = await buscarPanorama({ apiKey, hoy, dias, contexto: txt(b.contexto, 2000), fuentes });
    const nuevo = Object.assign({ fecha: hoy, ts: Date.now(), por, dias, fuentes: r.fuentesUsadas, excluidas: r.excluidas, busquedas: r.busquedas, tokIn: r.tokIn, tokOut: r.tokOut }, r.panorama);
    const historial = [nuevo, ...(Array.isArray(doc.historial) ? doc.historial : [])].slice(0, 12);
    const extra = {};
    // Los sitios bloqueados para la IA se sacan también de la lista guardada, para que no se vuelvan a intentar
    if (r.excluidas.length) extra.fuentes = fuentes.filter(x => !r.excluidas.some(b => x === b || x.startsWith(b + '/')));
    await guardar(Object.assign({ estado: 'listo', fin: Date.now(), error: '', ultimo: nuevo, historial }, extra));
  } catch (e) {
    await guardar({ estado: 'error', fin: Date.now(), error: txt(e.message, 300) });
  }
}
