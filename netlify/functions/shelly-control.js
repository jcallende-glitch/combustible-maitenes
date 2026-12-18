// netlify/functions/shelly-control.js
//
// Proxy server-side para controlar la bomba "Petróleo" vía Shelly Cloud.
// La app (index.html) le pega a ESTA función en vez de llamar directo a
// Shelly Cloud desde el navegador — así se evita el problema de CORS
// (Shelly Cloud no está pensado para llamarse desde un browser) y además
// la Auth Key queda oculta del lado del servidor, no visible en el código fuente.
//
// Variable de entorno requerida en Netlify (Site settings → Environment variables):
//   SHELLY_AUTH_KEY = NDVmMTk3dWlk0167718175DB38F81DA5C7CA339041319E247739E9DF934C52B5F8F05EE32F9503C876005A3CACE9
//
// (Si no se configura la variable de entorno, se usa el valor por defecto de abajo
// como respaldo, para que funcione igual sin pasos extra — pero lo ideal es
// moverla a una variable de entorno en Netlify por seguridad.)
// Servidor de Shelly Cloud: se puede cambiar con la variable SHELLY_SERVER en Netlify (sale junto a la Auth Key en la app Shelly)
const SHELLY_SERVER = (process.env.SHELLY_SERVER || 'https://shelly-275-eu.shelly.cloud').replace(/\/+$/, '').replace(/^(?!https?:\/\/)/, 'https://');
const SHELLY_DEVICE_ID = 'd885acf0b964';
const SHELLY_AUTH_KEY_FALLBACK = 'NDVmMTk3dWlk0167718175DB38F81DA5C7CA339041319E247739E9DF934C52B5F8F05EE32F9503C876005A3CACE9';
exports.handler = async function (event) {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: JSON.stringify({ error: 'Método no permitido' }) };
  }
  let turn;
  try {
    const body = JSON.parse(event.body || '{}');
    turn = body.turn; // 'on' o 'off'
  } catch (e) {
    return { statusCode: 400, body: JSON.stringify({ error: 'Body inválido' }) };
  }
  if (turn !== 'on' && turn !== 'off') {
    return { statusCode: 400, body: JSON.stringify({ error: 'Parámetro "turn" debe ser "on" u "off"' }) };
  }
  const authKey = process.env.SHELLY_AUTH_KEY || SHELLY_AUTH_KEY_FALLBACK;
  const params = new URLSearchParams({
    id: SHELLY_DEVICE_ID,
    channel: '0',
    turn: turn,
    auth_key: authKey
  });
  // Shelly Cloud acepta ~1 orden por segundo por cuenta: si la rechaza por
  // límite (max_req) o no contesta, se reintenta hasta 3 veces.
  const esperar = ms => new Promise(r => setTimeout(r, ms));
  let ultimo = null;
  try {
    for (let intento = 1; intento <= 3; intento++) {
      let resp, text, data = null, motivo = null;
      try {
        const ctl = new AbortController();
        const t = setTimeout(() => ctl.abort(), 6000);
        resp = await fetch(`${SHELLY_SERVER}/device/relay/control`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: params.toString(),
          signal: ctl.signal
        });
        clearTimeout(t);
        text = await resp.text();
        try { data = JSON.parse(text); } catch (e) { /* respuesta no era JSON */ }
      } catch (e) {
        motivo = e.name === 'AbortError' ? 'timeout' : 'red';
      }
      const ok = !!(resp && resp.ok && data && data.isok === true);
      if (ok) {
        return {
          statusCode: 200,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ success: true, intentos: intento, raw: data })
        };
      }
      if (!motivo) {
        const errs = data && data.errors ? Object.keys(data.errors) : [];
        motivo = errs[0] || (resp && !resp.ok ? 'http_' + resp.status : 'desconocido');
      }
      ultimo = { motivo, raw: data || text || null };
      const reintentable = /max_req|limit|timeout|red|http_5/i.test(motivo);
      if (!reintentable || intento === 3) break;
      await esperar(1300 * intento);
    }
    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ success: false, motivo: ultimo && ultimo.motivo, raw: ultimo && ultimo.raw })
    };
  } catch (e) {
    return {
      statusCode: 500,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ success: false, error: e.message })
    };
  }
};
