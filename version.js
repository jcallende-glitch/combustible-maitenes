// Versión de la app, arriba al lado del nombre (JC, 16-12-2026: "arriba, donde dice mi nombre, y para todos, que diga la versión
// de la aplicación actual, y si lo aprieto me dé la opción de ver las nuevas versiones y actualizar y cambiar automáticamente de
// ahí"). Lee /version.json al abrir (esa es la versión con la que se abrió la página) y lo vuelve a revisar cada 15 minutos y al
// volver a la app; si cambió, el botón se pone naranjo "🆕". Al tocarlo: novedades y "Actualizar ahora" (recarga la página).
// Para usarlo en una página: <script src="/version.js" defer></script> y un elemento con id="app-ver" donde va el botón.
(function () {
  let cargada = null, ultima = null, revisado = 0;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fecha = f => /^\d{4}-\d{2}-\d{2}$/.test(f || '') ? f.slice(8, 10) + '-' + f.slice(5, 7) + '-' + f.slice(0, 4) : (f || '');
  const cmp = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; } return 0; };
  const hayNueva = () => !!(cargada && ultima && cmp(ultima.v, cargada.v) > 0);
  async function leer() {
    try { const r = await fetch('/version.json?t=' + Date.now(), { cache: 'no-store' }); if (!r.ok) return null; return await r.json(); } catch (e) { return null; }
  }
  function pintar() {
    const el = document.getElementById('app-ver'); if (!el || !cargada) return;
    const n = hayNueva();
    el.innerHTML = n ? `🆕 v${esc(ultima.v)}` : `v${esc(cargada.v)}`;
    el.title = n ? `Hay una versión nueva (${ultima.v}): toca para actualizar` : `Versión ${cargada.v} · toca para ver las novedades`;
    el.style.cssText = `display:inline-block;cursor:pointer;font-size:11px;font-weight:700;line-height:1;padding:4px 7px;border-radius:999px;margin-left:6px;white-space:nowrap;vertical-align:middle;${n ? 'background:#F59E0B;color:#111;border:1px solid #F59E0B;animation:verLatido 1.6s ease-in-out infinite' : 'background:transparent;color:inherit;opacity:.7;border:1px solid currentColor'}`;
    el.onclick = abrir;
  }
  async function revisar(forzar) {
    if (!forzar && Date.now() - revisado < 60000) return; revisado = Date.now();
    const j = await leer(); if (!j || !j.v) return;
    if (!cargada) cargada = j; ultima = j; pintar();
    const box = document.getElementById('ver-modal-cuerpo'); if (box) box.innerHTML = cuerpo();
  }
  function cuerpo() {
    const L = (ultima && ultima.cambios) || [], n = hayNueva();
    const nuevas = n ? L.filter(c => cmp(c.v, cargada.v) > 0) : [], viejas = L.filter(c => !n || cmp(c.v, cargada.v) <= 0).slice(0, 8);
    const lista = (cs, color) => cs.map(c => `<div style="margin:8px 0 2px;font-weight:800;color:${color}">Versión ${esc(c.v)} <span style="font-weight:400;color:#6B7280;font-size:12px">· ${esc(fecha(c.fecha))}</span></div><ul style="margin:2px 0 4px 18px;padding:0;font-size:13.5px;line-height:1.4">${(c.items || []).map(i => `<li>${esc(i)}</li>`).join('')}</ul>`).join('');
    return `<div style="font-size:14px">Tienes la versión <b>${esc(cargada ? cargada.v : '…')}</b>${cargada && cargada.fecha ? ` (${esc(fecha(cargada.fecha))})` : ''}.</div>
      ${n ? `<div style="margin-top:8px;padding:10px;border-radius:10px;background:#FFFBEB;border:1px solid #FCD34D"><div style="font-weight:800">🆕 Hay una versión nueva: ${esc(ultima.v)}</div>${lista(nuevas, '#92400E')}
        <button id="ver-actualizar" style="width:100%;margin-top:8px;padding:12px;border:0;border-radius:10px;background:#2E7D32;color:#fff;font-weight:800;font-size:15px;cursor:pointer">🔄 Actualizar ahora</button>
        <div style="font-size:12px;color:#6B7280;margin-top:4px">La página se recarga con la versión nueva. Si estabas escribiendo algo, guárdalo antes.</div></div>`
      : `<div style="margin-top:8px;padding:8px 10px;border-radius:10px;background:#ECFDF5;border:1px solid #A7F3D0;font-weight:700;color:#065F46">✓ Estás en la última versión</div>`}
      ${viejas.length ? `<div style="margin-top:10px;font-weight:800">${n ? 'Versiones anteriores' : 'Novedades de las últimas versiones'}</div>${lista(viejas, '#111827')}` : ''}
      <div style="display:flex;gap:8px;margin-top:10px"><button id="ver-revisar" style="flex:1;padding:10px;border:1px solid #D1D5DB;border-radius:10px;background:#fff;font-weight:700;cursor:pointer">🔍 Buscar de nuevo</button>${n ? '' : '<button id="ver-recargar" style="flex:1;padding:10px;border:1px solid #D1D5DB;border-radius:10px;background:#fff;font-weight:700;cursor:pointer">🔄 Recargar</button>'}</div>`;
  }
  function actualizar() { try { sessionStorage.setItem('app_ver_actualizando', ultima ? ultima.v : ''); } catch (e) {} location.reload(); }
  function abrir() {
    let m = document.getElementById('ver-modal');
    if (!m) {
      m = document.createElement('div'); m.id = 'ver-modal';
      m.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.45);display:flex;align-items:flex-end;justify-content:center';
      m.innerHTML = `<div style="background:#fff;color:#111827;width:100%;max-width:560px;max-height:85vh;overflow:auto;border-radius:16px 16px 0 0;padding:16px 16px calc(16px + env(safe-area-inset-bottom));box-sizing:border-box;font-family:inherit">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px"><div style="font-weight:800;font-size:17px">📦 Versión de la app</div><button id="ver-cerrar" style="border:0;background:none;font-size:22px;cursor:pointer;line-height:1">✕</button></div>
        <div id="ver-modal-cuerpo"></div></div>`;
      document.body.appendChild(m);
      m.addEventListener('click', e => { if (e.target === m || e.target.id === 'ver-cerrar') m.remove(); else if (e.target.id === 'ver-actualizar' || e.target.id === 'ver-recargar') actualizar(); else if (e.target.id === 'ver-revisar') { e.target.textContent = 'Buscando…'; revisar(true); } });
    }
    document.getElementById('ver-modal-cuerpo').innerHTML = cuerpo();
    revisar(true);
  }
  const st = document.createElement('style'); st.textContent = '@keyframes verLatido{0%,100%{box-shadow:0 0 0 0 rgba(245,158,11,.6)}50%{box-shadow:0 0 0 5px rgba(245,158,11,0)}}'; document.head.appendChild(st);
  window.appVersion = { abrir, revisar: () => revisar(true), get actual() { return cargada && cargada.v; } };
  const iniciar = () => {
    revisar(true);
    // Si se acaba de actualizar, avisa que quedó
    try { const v = sessionStorage.getItem('app_ver_actualizando'); if (v) { sessionStorage.removeItem('app_ver_actualizando'); setTimeout(() => { if (cargada && cargada.v === v) { const t = document.createElement('div'); t.textContent = '✓ App actualizada a la versión ' + v; t.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#065F46;color:#fff;padding:10px 16px;border-radius:999px;font-weight:700;z-index:99999;font-size:14px'; document.body.appendChild(t); setTimeout(() => t.remove(), 4000); } }, 1500); } } catch (e) {}
    setInterval(() => revisar(true), 15 * 60000);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') revisar(false); });
    // El botón puede aparecer después (pantalla de ingreso): repinta cuando exista
    const obs = new MutationObserver(() => { const el = document.getElementById('app-ver'); if (el && cargada) { if (!el.innerHTML) pintar(); obs.disconnect(); } }); obs.observe(document.body, { childList: true, subtree: true });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar); else iniciar();
})();
