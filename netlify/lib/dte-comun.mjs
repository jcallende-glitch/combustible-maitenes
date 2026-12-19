// Código común de los documentos tributarios recibidos (facturas y guías), para las funciones de Netlify.
// ⚠️ El lector del XML es COPIA EXACTA del de index.html (parsearDtesXmlInv y sus ayudas, pagoDeXmlInv):
// si se cambia allá, hay que cambiarlo aquí (la prueba t117 compara los dos).
const normRutDte = r => String(r || '').replace(/\./g, '').replace(/\s/g, '').toUpperCase();
const idDteInv = (rut, tipo, folio) => `${normRutDte(rut).split('-')[0].replace(/\D/g, '')}_${tipo}_${folio}`;
const desXmlInv = s => String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const reTagInv = (n, g) => new RegExp('<(?:[\\w-]+:)?' + n + '(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?' + n + '>', g ? 'g' : '');
const tagInv = (s, n) => { const m = reTagInv(n).exec(s || ''); return m ? m[1] : ''; };
const tagsInv = (s, n) => [...String(s || '').matchAll(reTagInv(n, true))].map(m => m[1]);
const valInv = (s, n) => desXmlInv(tagInv(s, n));
const numInv = (s, n) => { const v = valInv(s, n); return v === '' ? 0 : (Number(v) || 0); };
function parsearDtesXmlInv(txt) {
  const s = String(txt || '');
  let bloques = [...s.matchAll(/<((?:[\w-]+:)?)DTE(?:\s[^>]*)?>[\s\S]*?<\/\1DTE>/g)].map(m => m[0]);
  if (!bloques.length) bloques = [...s.matchAll(/<((?:[\w-]+:)?)Documento(?:\s[^>]*)?>[\s\S]*?<\/\1Documento>/g)].map(m => m[0]);
  const out = [];
  for (const b of bloques) {
    const enc = tagInv(b, 'Encabezado'); if (!enc) continue;
    const id = tagInv(enc, 'IdDoc'), em = tagInv(enc, 'Emisor'), re = tagInv(enc, 'Receptor'), tot = tagInv(enc, 'Totales');
    const tipo = parseInt(valInv(id, 'TipoDTE'), 10), folio = parseInt(valInv(id, 'Folio'), 10);
    const rutEmisor = normRutDte(valInv(em, 'RUTEmisor'));
    if (!tipo || !folio || !rutEmisor) continue;
    const bruto = valInv(id, 'MntBruto') === '1', tasa = numInv(tot, 'TasaIVA') || 19;
    const items = tagsInv(b, 'Detalle').map((d, i) => {
      const cantidad = numInv(d, 'QtyItem'), precio = numInv(d, 'PrcItem'), exento = ['1', '2'].includes(valInv(d, 'IndExe'));
      const descuento = numInv(d, 'DescuentoMonto'), recargo = numInv(d, 'RecargoMonto');
      let monto = numInv(d, 'MontoItem');
      if (!monto && precio > 0 && cantidad > 0) monto = precio * cantidad - descuento + recargo;
      if (bruto && !exento) monto = monto / (1 + tasa / 100);
      const cods = tagsInv(d, 'CdgItem').map(c => valInv(c, 'VlrCodigo')).filter(Boolean);
      return { n: parseInt(valInv(d, 'NroLinDet'), 10) || i + 1, codigo: cods[0] || '', nombre: valInv(d, 'NmbItem'), descripcion: valInv(d, 'DscItem').slice(0, 300), cantidad, unidad: valInv(d, 'UnmdItem'), precio, descuento, monto: Math.round(monto * 100) / 100, exento };
    });
    const neto = numInv(tot, 'MntNeto'), exe = numInv(tot, 'MntExe');
    // Descuentos o recargos globales: se reparten en las líneas afectas para que el costo unitario sea el real
    const sumAf = items.filter(x => !x.exento).reduce((a, x) => a + x.monto, 0);
    const factor = neto > 0 && sumAf > 0 && Math.abs(neto - sumAf) / sumAf > 0.005 ? neto / sumAf : 1;
    items.forEach(x => {
      x.montoNeto = Math.round(x.monto * (x.exento ? 1 : factor) * 100) / 100;
      x.neto = x.cantidad > 0 ? Math.round(x.montoNeto / x.cantidad * 10000) / 10000 : 0;
    });
    const refs = tagsInv(b, 'Referencia').map(r => ({ tipo: valInv(r, 'TpoDocRef'), folio: valInv(r, 'FolioRef'), fecha: valInv(r, 'FchRef'), razon: valInv(r, 'RazonRef').slice(0, 120) })).filter(r => r.tipo || r.folio);
    // Suelto debe declarar el espacio de nombres del SII (en un EnvioDTE venía declarado en la raíz)
    let xml = b;
    const mt = /^<((?:([\w-]+):)?)(DTE|Documento)([^>]*)>/.exec(xml);
    if (mt) { const pref = mt[2], decl = pref ? 'xmlns:' + pref : 'xmlns'; if (!mt[4].includes(decl + '=')) xml = xml.replace(mt[0], `<${mt[1]}${mt[3]} ${decl}="http://www.sii.cl/SiiDte"${mt[4]}>`); }
    out.push({ id: idDteInv(rutEmisor, tipo, folio), tipo, folio, fecha: valInv(id, 'FchEmis'), fchVenc: valInv(id, 'FchVenc'), rutEmisor, razonSocial: valInv(em, 'RznSoc') || valInv(em, 'RznSocEmisor'),
      giro: (valInv(em, 'GiroEmis') || valInv(em, 'GiroEmisor')).slice(0, 120), rutReceptor: normRutDte(valInv(re, 'RUTRecep')), razonSocialReceptor: valInv(re, 'RznSocRecep'),
      neto: Math.round(neto), exento: Math.round(exe), iva: Math.round(numInv(tot, 'IVA')), total: Math.round(numInv(tot, 'MntTotal')),
      ajusteGlobal: factor !== 1 ? Math.round((factor - 1) * 10000) / 100 : 0, bruto, indTraslado: valInv(id, 'IndTraslado'), pagoXml: pagoDeXmlInv(id), items, refs, xml });
  }
  return out;
}
function pagoDeXmlInv(idDoc) {
  const dias = parseInt(valInv(idDoc, 'TermPagoDias'), 10);
  return { forma: valInv(idDoc, 'FmaPago') || '', medio: valInv(idDoc, 'MedioPago') || '', dias: Number.isFinite(dias) ? dias : null, glosa: valInv(idDoc, 'TermPagoGlosa').slice(0, 80),
    vence: valInv(idDoc, 'FchVenc') || '', cancel: valInv(idDoc, 'FchCancel') || '',
    cuotas: tagsInv(idDoc, 'MntPagos').map(m => ({ fecha: valInv(m, 'FchPago'), monto: Math.round(numInv(m, 'MntPago')) })).filter(c => c.fecha).slice(0, 12) };
}

// 📨 Contabilidad → Facturas y guías: la IA revisa los documentos recibidos y sugiere lo que falta completar
// (JC, 19-12-2026: "la app debe tener IA para revisar las facturas y guías"; "en general [el XML] dice si es pago contado o crédito y su vencimiento")
const HERRAMIENTA_REVISAR_DTE = {
  name: 'revisar_documentos',
  description: 'Entrega, para cada documento recibido, a qué corresponde y la sugerencia de lo que falta completar en la app.',
  input_schema: {
    type: 'object',
    properties: {
      documentos: { type: 'array', items: { type: 'object', properties: {
        id: { type: 'string', description: 'id del documento, tal como viene' },
        resumen: { type: 'string', description: 'A qué corresponde, en una frase corta en español de Chile (ej. "Urea y superfosfato para el maíz, despachados con 2 guías")' },
        que_hacer: { type: 'string', enum: ['bodega', 'solo_contabilidad', 'por_recibir', 'dudoso'], description: 'bodega = son productos que se guardan en bodega (agroquímicos, fertilizantes, semillas, repuestos, insumos); solo_contabilidad = servicios, arriendos, combustible cargado directo, fletes, consumos, honorarios, gastos generales; por_recibir = productos facturados que todavía no llegan (factura anticipada o con guías pendientes); dudoso = no se puede saber' },
        que_hacer_motivo: { type: 'string' },
        recepcion: { type: 'string', enum: ['recibida', 'despacho', 'no_aplica', 'dudoso'], description: 'Solo facturas de productos: recibida = llegó con la factura; despacho = llega después con guías; no_aplica = servicios' },
        pago: { type: 'string', enum: ['credito', 'cuenta', 'caja', 'dudoso'], description: 'credito = queda por pagar con vencimiento; cuenta = pagada al contado desde la cuenta corriente (transferencia, tarjeta, cheque al día); caja = pagada en efectivo con caja chica' },
        vence: { type: 'string', description: 'Solo si pago = credito: fecha de vencimiento AAAA-MM-DD (del XML; si no, fecha + plazo del XML; si no, el plazo habitual del proveedor)' },
        pago_motivo: { type: 'string', description: 'De dónde sale (ej. "el XML dice crédito, vence 15-01-2027", "el proveedor siempre es a 30 días")' },
        cuenta: { type: 'string', description: 'Código de la cuenta contable del plan de cuentas (solo códigos de la lista); vacío si no hay una clara' },
        cuenta_motivo: { type: 'string' },
        alertas: { type: 'array', items: { type: 'string' }, description: 'Cosas raras o a revisar, cortas: montos que no calzan, precio muy distinto al histórico, posible duplicado, IVA mal calculado, documento a nombre de otra empresa, vencimiento ya pasado, etc. Vacío si no hay' },
        confianza: { type: 'string', enum: ['alta', 'media', 'baja'] },
      }, required: ['id', 'resumen', 'que_hacer', 'pago', 'confianza'] } },
    },
    required: ['documentos'],
  },
};
const PROMPT_REVISAR_DTE = `Eres el asistente contable de una empresa agrícola chilena (campo con cultivos anuales, frutales y avellanos). Revisas facturas y guías de despacho recibidas de proveedores y sugieres cómo registrarlas en la app de la empresa. Una persona acepta o corrige tus sugerencias.

Para cada documento llama a la herramienta revisar_documentos (UNA vez, con todos los documentos):
- resumen: a qué corresponde, en una frase corta y concreta (productos, servicio, para qué).
- que_hacer: bodega si son productos que se guardan en bodega (mira el detalle y si los productos ya existen en el inventario: marca "en inventario"); solo_contabilidad si es servicio, arriendo, consumo, flete, combustible u otro gasto que no se guarda; por_recibir si son productos facturados que aún no llegan. Usa lo que se decidió antes con el mismo proveedor como guía fuerte.
- recepcion: solo para facturas de productos. Si hay guías del proveedor asociadas o que suman el monto, o la factura cita guías, es "despacho"; si no, normalmente "recibida".
- pago y vence: lo que diga el XML manda (FmaPago 1 = contado, 2 = crédito; FchVenc; plazo). Si el XML no lo dice, usa lo habitual del proveedor. Contado: cuenta (transferencia, tarjeta, cheque al día) o caja (efectivo, montos chicos de comercio local). Las guías de despacho no se pagan: pago = "dudoso" y sin vence.
- cuenta: el código del plan de cuentas que corresponde; prefiere la que se usó antes con ese proveedor si calza con lo que se compró. Solo códigos de la lista. Las guías de despacho no llevan cuenta.
- alertas: solo cosas concretas que alguien debería revisar.
- Si el documento no tiene detalle (sin XML), dilo en el resumen y apóyate en el historial del proveedor y en las guías que suman el monto; baja la confianza.
- Sé breve. Formatos chilenos: punto de miles, coma decimal.`;

// Firma del reloj del proceso automático (la función en segundo plano la verifica con la misma clave)
import crypto from 'node:crypto';
const firmaReloj = (secreto, minuto) => crypto.createHmac('sha256', secreto).update('procesar-dte:' + minuto).digest('hex');

export { firmaReloj, HERRAMIENTA_REVISAR_DTE, PROMPT_REVISAR_DTE, normRutDte, idDteInv, desXmlInv, tagInv, tagsInv, valInv, numInv, parsearDtesXmlInv, pagoDeXmlInv };
