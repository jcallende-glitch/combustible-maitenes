// Netlify Function (v2): /api/informe-solar?k=<clave> — el último "Informe para Claude" de la sección Energía → Solar, en texto
// (Markdown). JC, 16-12-2026: "un botón para generar un informe que se lo copia Claude al proyecto de energía solar; va a ir
// discutiendo, conversando conclusiones sobre los datos que van saliendo". El enlace va en las instrucciones del proyecto de
// Claude para que lo lea al empezar. La app guarda el informe en Firestore (energia_informes/_ultimo) con una clave al azar;
// sin la clave correcta no entrega nada.

const PROYECTO = 'combustible-los-maitenes';
const API_KEY = 'AIzaSyAVsios3N97MQVPJLC94qEOXGJNmKzK9RI'; // clave pública de la app web (la misma del navegador)
const txt = (t, status = 200) => new Response(t, { status, headers: { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' } });

export const config = { path: '/api/informe-solar' };

export default async function handler(req) {
  const k = new URL(req.url).searchParams.get('k') || '';
  if (!/^[0-9a-f]{16,64}$/.test(k)) return txt('Falta la clave del informe (?k=…).', 401);
  let d;
  try {
    const r = await fetch(`https://firestore.googleapis.com/v1/projects/${PROYECTO}/databases/(default)/documents/energia_informes/_ultimo?key=${API_KEY}`, { signal: AbortSignal.timeout(8000) });
    if (r.status === 404) return txt('Todavía no hay informes: genera uno en la app (Energía → Solar → 🤖 Informe para Claude).', 404);
    if (!r.ok) return txt('No se pudo leer el informe (' + r.status + ').', 502);
    d = (await r.json()).fields || {};
  } catch (e) { return txt('No se pudo leer el informe: ' + (e.message || e), 502); }
  const v = f => (d[f] && (d[f].stringValue ?? d[f].integerValue ?? d[f].doubleValue)) ?? '';
  if (v('token') !== k) return txt('Clave del informe no válida.', 403);
  return txt(String(v('md') || 'Informe vacío.'));
}
