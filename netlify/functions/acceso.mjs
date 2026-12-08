// /api/acceso — revisa el PIN del administrador (JC) en el servidor, para que no esté escrito en las páginas
// (v3.73, 08-12-2026: el código de la app es público en GitHub y el link de Cerezas se repartió por error).
// Variable de entorno en Netlify: ADMIN_PIN (la misma que ya usa /api/leer-documento para la IA).
// Mientras ADMIN_PIN no esté puesta, acepta el PIN antiguo para no dejar fuera a JC (solo se guarda su huella),
// y avisa que hay que ponerla. Un PIN equivocado demora la respuesta, para que no se pueda probar muy rápido.
import { createHash, timingSafeEqual } from 'node:crypto';

export const config = { path: '/api/acceso' };
const ANTIGUO = '46b0ee3088e6ccef5ecbbf39a5a026c633b12ded0b403f445fa0abb8811008be';
const huella = s => createHash('sha256').update('maitenes|' + s).digest();
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });

export default async (req) => {
  if (req.method !== 'POST') return json({ error: 'Método no permitido' }, 405);
  let b = {}; try { b = await req.json(); } catch (e) {}
  const pin = String((b && b.pin) || '').trim(), env = (Netlify.env.get('ADMIN_PIN') || '').trim();
  const antiguo = Buffer.from(ANTIGUO, 'hex'), esperado = env ? huella(env) : antiguo;
  const admin = pin.length > 0 && pin.length <= 32 && timingSafeEqual(huella(pin), esperado);
  if (!admin) { await new Promise(r => setTimeout(r, 700)); return json({ admin: false }); }
  // debil: el PIN sigue siendo el antiguo (que estuvo escrito en el código) o es corto
  const debil = !env || timingSafeEqual(huella(env), antiguo) || env.length < 6;
  return json({ admin: true, nombre: 'JC Allende', configurado: !!env, debil });
};
