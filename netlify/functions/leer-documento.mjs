// Netlify Function (v2): lee una foto de factura o guía de despacho con IA (visión) y devuelve los datos en JSON.
// Se publica en /api/leer-documento. Variables de entorno (Netlify → Site configuration → Environment variables):
//   ANTHROPIC_API_KEY  clave de la API de Anthropic (marcarla como secreta)
//   ADMIN_PIN          opcional: PIN del administrador fijo de la app
// Seguridad: solo responde si el PIN enviado existe en config/pines de Firestore (o es ADMIN_PIN),
// y limita el tamaño de las imágenes. Además conviene fijar un límite de gasto mensual en la consola de Anthropic.

const FIRESTORE_PIN_URL = 'https://firestore.googleapis.com/v1/projects/combustible-los-maitenes/databases/(default)/documents/config/pines?key=AIzaSyAVsios3N97MQVPJLC94qEOXGJNmKzK9RI';
const FIRESTORE_PIN_CEREZAS_URL = 'https://firestore.googleapis.com/v1/projects/combustible-los-maitenes/databases/(default)/documents/config/pines_cerezas?key=AIzaSyAVsios3N97MQVPJLC94qEOXGJNmKzK9RI';
const MODELO = 'claude-sonnet-5-5';
// Sonnet 5.5 no acepta temperature ni tool_choice forzado (tool/any): se usa tool_choice auto + instrucción en el prompt.
const MAX_BYTES_TOTAL = 6 * 1024 * 1024;

const HERRAMIENTA = {
  name: 'registrar_documento',
  description: 'Registra los datos leídos de una factura o guía de despacho chilena (productos agrícolas).',
  input_schema: {
    type: 'object',
    properties: {
      legible: { type: 'boolean', description: 'false si la imagen no permite leer el documento' },
      tipo_documento: { type: 'string', enum: ['factura', 'guia_despacho', 'otro'] },
      proveedor: { type: 'string', description: 'Razón social del emisor' },
      rut_proveedor: { type: 'string' },
      numero_documento: { type: 'string', description: 'Folio / N° de factura o guía' },
      fecha: { type: 'string', description: 'Fecha de emisión AAAA-MM-DD' },
      items: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            nombre_comercial: { type: 'string', description: 'Nombre del producto tal como figura en el documento (con la presentación si viene en el nombre)' },
            cantidad: { type: 'number', description: 'Cantidad TAL COMO FIGURA en la columna cantidad (normalmente número de envases: bidones, sacos, cajas, unidades). No multiplicar.' },
            unidad_documento: { type: 'string', description: 'Unidad de medida (UM) tal como figura en el documento. Ej: "BID", "UN", "LT", "KG", "SACO", "CJ", "BIDON 20 LT"' },
            contenido_envase: { type: 'number', description: 'Litros o kilos que trae CADA unidad del documento. Ej: UM "BIDON 20 LT" o nombre "... X 20 L" → 20; caja de 12 × 1 L → 12. Si la cantidad ya viene en litros o kilos (UM "LT", "KG"), poner 1. Omitir si no se puede saber.' },
            unidad: { type: 'string', enum: ['L', 'kg'], description: 'Unidad del contenido: L (líquidos) o kg (sólidos). 500 mL = 0,5 L; 250 g = 0,25 kg.' },
            valor_neto_unitario: { type: 'number', description: 'Precio unitario NETO en pesos (sin IVA) tal como figura: por cada unidad del documento (por bidón si la UM es bidón). Omitir si el documento no trae precios.' },
            total_neto_linea: { type: 'number', description: 'Total neto de la línea tal como figura' },
          },
          required: ['nombre_comercial', 'cantidad'],
        },
      },
      total_neto: { type: 'number' },
      observaciones: { type: 'string', description: 'Dudas de lectura o datos que faltan' },
    },
    required: ['legible', 'items'],
  },
};

const HERRAMIENTA_SUELDOS = {
  name: 'registrar_remuneraciones',
  description: 'Registra, trabajador por trabajador, los montos de una planilla o liquidaciones de sueldo chilenas.',
  input_schema: {
    type: 'object',
    properties: {
      legible: { type: 'boolean' },
      mes: { type: 'string', description: 'Mes de la planilla AAAA-MM, si se ve' },
      filas: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            nombre: { type: 'string', description: 'Nombre del trabajador tal como figura' },
            rut: { type: 'string' },
            costo_empresa: { type: 'number', description: 'Costo total para la empresa en pesos (sueldo + aportes del empleador + gratificación, etc.). Si la planilla no lo trae, omitir.' },
            total_haberes: { type: 'number', description: 'Total haberes (bruto) en pesos' },
            liquido: { type: 'number', description: 'Líquido a pagar en pesos' },
            horas_extra_monto: { type: 'number', description: 'Monto pagado en horas extra en pesos, si aparece' },
            horas_extra_horas: { type: 'number', description: 'Cantidad de horas extra pagadas, si aparece' },
          },
          required: ['nombre'],
        },
      },
      observaciones: { type: 'string', description: 'Dudas de lectura, columnas que faltan o supuestos' },
    },
    required: ['legible', 'filas'],
  },
};
const HERRAMIENTA_HEXTRA = {
  name: 'registrar_planilla_horas_extra',
  description: 'Registra las horas extra anotadas a mano en una planilla semanal (una fila por trabajador, una columna por día).',
  input_schema: {
    type: 'object',
    properties: {
      legible: { type: 'boolean' },
      dias: { type: 'array', items: { type: 'integer' }, description: 'Números de día del mes de las columnas, en orden de izquierda a derecha tal como aparecen en el encabezado (ej: [26,27,28,29,30,31,1])' },
      filas: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            nombre: { type: 'string', description: 'Nombre del trabajador tal como está impreso' },
            grupo: { type: 'string', description: 'Título del bloque o tabla donde está (ej: "La Reserva", "Juan Carlos Allende R")' },
            planilla: { type: 'string', description: 'Título de la planilla si se ve (ej: "Cuadrilla", "Tractoristas")' },
            valores: { type: 'array', items: { type: 'object', properties: { dia: { type: 'integer', description: 'Número de día del mes de la columna' }, horas: { type: 'number', description: 'Horas extra escritas en esa celda. 1½ = 1.5' }, dudoso: { type: 'boolean', description: 'true si el número no se lee con seguridad' } }, required: ['dia', 'horas'] } },
          },
          required: ['nombre', 'valores'],
        },
      },
      observaciones: { type: 'string', description: 'Dudas de lectura (números poco claros, celdas tachadas, etc.)' },
    },
    required: ['legible', 'dias', 'filas'],
  },
};
const PROMPT_HEXTRA = `Estas fotos son planillas semanales de HORAS EXTRA de un campo en Chile (pueden estar giradas 90°: léelas en la orientación correcta).
Cada tabla tiene una fila por trabajador (nombre impreso, normalmente "Apellido Apellido Nombre Nombre") y una columna por día con el número de día del mes en el encabezado (L M M J V S D).
Las horas están escritas a mano en las celdas. Reglas:
- Registra TODOS los trabajadores impresos, aunque no tengan horas (valores vacío).
- Solo celdas con un número escrito. Celda vacía = no la incluyas. Nunca inventes.
- "1½", "1 1/2" o "1,5" = 1.5. "½" = 0.5. Una raya o cero = 0.
- Asocia cada número a la columna correcta siguiendo la línea de la fila (cuidado con números que se salen de la celda).
- Si un número no se lee con seguridad, márcalo dudoso y explícalo en observaciones.
- Si hay varias planillas o bloques (ej: "Cuadrilla" y "Tractoristas", o grupos con distinto empleador), indica el bloque en grupo y el título en planilla.
Responde solo usando la herramienta registrar_planilla_horas_extra.`;
const PROMPT_SUELDOS = `Lee esta planilla o liquidaciones de sueldo de trabajadores agrícolas en Chile.
Extrae UNA fila por trabajador con su nombre, RUT, costo total empresa, total haberes, líquido a pagar, y si aparecen, el monto y las horas de horas extra.
Reglas: no inventes cifras; omite lo que no se vea y explícalo en "observaciones". Los montos van en pesos chilenos como número entero (sin puntos de miles). No sumes ni agregues una fila de totales.
Responde solo usando la herramienta registrar_remuneraciones.`;

const HERRAMIENTA_ELECTRICA = {
  name: 'registrar_factura_electrica',
  description: 'Registra los datos leídos de una boleta o factura de electricidad chilena (distribuidora, por ejemplo Copelec).',
  input_schema: {
    type: 'object',
    properties: {
      legible: { type: 'boolean' },
      empresa: { type: 'string', description: 'Distribuidora que emite (ej. Copelec)' },
      numero_cliente: { type: 'string', description: 'Número de cliente / suministro tal como figura' },
      numero_medidor: { type: 'string' },
      nombre_cliente: { type: 'string' },
      direccion: { type: 'string' },
      tarifa: { type: 'string', description: 'Tarifa contratada (BT1, BT2, BT3, AT2, AT3, etc.), si figura' },
      numero_documento: { type: 'string', description: 'Folio de la boleta o factura' },
      fecha_emision: { type: 'string', description: 'AAAA-MM-DD' },
      fecha_vencimiento: { type: 'string', description: 'AAAA-MM-DD' },
      periodo_desde: { type: 'string', description: 'Inicio del período facturado AAAA-MM-DD (fecha de lectura anterior)' },
      periodo_hasta: { type: 'string', description: 'Fin del período facturado AAAA-MM-DD (fecha de lectura actual)' },
      lectura_anterior: { type: 'number', description: 'Lectura anterior del medidor de energía (kWh)' },
      lectura_actual: { type: 'number', description: 'Lectura actual del medidor de energía (kWh)' },
      constante_medidor: { type: 'number', description: 'Factor o constante de multiplicación del medidor, si figura (1 si no)' },
      consumo_kwh: { type: 'number', description: 'Consumo de energía facturado en kWh' },
      demanda_maxima_kw: { type: 'number', description: 'Demanda máxima leída (kW), si figura' },
      demanda_punta_kw: { type: 'number', description: 'Demanda máxima en horas punta (kW), si figura' },
      potencia_conectada_kw: { type: 'number', description: 'Potencia conectada o contratada (kW), si figura' },
      cargos: {
        type: 'array', description: 'TODAS las líneas de cargos de la cuenta, con su monto (positivo o negativo si es descuento o saldo)',
        items: { type: 'object', properties: { concepto: { type: 'string' }, monto: { type: 'number', description: 'Pesos' }, cantidad: { type: 'number', description: 'kWh o kW si la línea lo muestra' }, precio_unitario: { type: 'number', description: 'Precio por unidad si la línea lo muestra' } }, required: ['concepto', 'monto'] },
      },
      neto: { type: 'number', description: 'Monto neto (sin IVA), si figura' },
      iva: { type: 'number' },
      total: { type: 'number', description: 'TOTAL DE FACTURA del mes en pesos (neto + IVA + otros cargos no afectos). NO es el "Total a pagar" cuando hay saldo anterior' },
      otros_no_afectos: { type: 'number', description: '"Otros cargos no afectados" / total cobros no afectos a IVA (servicio público, fondo de estabilización, etc.)' },
      saldo_anterior: { type: 'number', description: 'Saldo anterior impago arrastrado (0 si no hay)' },
      total_a_pagar: { type: 'number', description: '"TOTAL A PAGAR" final de la cuenta (total de factura + saldo anterior)' },
      interes_mora: { type: 'number', description: 'Monto del cargo "Interés por mora" (0 si no hay)' },
      cargo_factor_potencia: { type: 'number', description: 'Monto del cargo por factor de potencia' },
      factor_potencia: { type: 'number', description: 'Factor de potencia indicado entre paréntesis en el cargo (ej. 0,49 → 0.49)' },
      kvarh_anterior: { type: 'number', description: 'Lectura anterior del medidor de energía reactiva (kVArh), segunda fila de lecturas' },
      kvarh_actual: { type: 'number', description: 'Lectura actual de energía reactiva (kVArh)' },
      consumo_kvarh: { type: 'number', description: 'Consumo de energía reactiva facturado (kVArh)' },
      demanda_suministrada_kw: { type: 'number', description: 'kW de "Cargo por demanda suministrada" (ej. 228.69)' },
      consumo_referencia_kwh: { type: 'number', description: '"Consumo de referencia (kWh / mensual)"' },
      ultimo_pago_monto: { type: 'number', description: 'Monto del último pago realizado' },
      ultimo_pago_fecha: { type: 'string', description: 'Fecha del último pago AAAA-MM-DD' },
      fecha_corte: { type: 'string', description: 'Fecha de corte a partir de AAAA-MM-DD, si figura' },
      corte_en_tramite: { type: 'boolean', description: 'true si dice "Corte en trámite"' },
      fecha_fin_contrato: { type: 'string', description: 'Fecha de término de contrato AAAA-MM-DD' },
      fecha_limite_cambio_tarifa: { type: 'string', description: 'AAAA-MM-DD' },
      historial: { type: 'array', description: 'Tabla de consumos de meses anteriores si la cuenta la trae', items: { type: 'object', properties: { mes: { type: 'string', description: 'AAAA-MM' }, kwh: { type: 'number' }, monto: { type: 'number' } }, required: ['mes'] } },
      observaciones: { type: 'string', description: 'Dudas de lectura, avisos de la distribuidora, recargos, deuda anterior, datos que faltan' },
    },
    required: ['legible'],
  },
};
const PROMPT_ELECTRICA = `Lee esta boleta o factura de electricidad de Chile (distribuidora como Copelec).
Estructura típica de Copelec: arriba "Datos del cliente" y "Datos del suministro" (tarifa, potencia conectada, término de contrato); luego "Detalle de lectura/consumo" con DOS filas de medidor: la primera es energía activa (kWh) y la segunda energía reactiva (kVArh); cada fila tiene lectura anterior, lectura actual, constante y consumo. Bajo ella: consumo de referencia, "Potencia leída (kW)" (demanda máxima) y "Potencia leída horas de punta (kW)". Luego "Detalle de la cuenta": cargos de energía (administración, transporte, electricidad consumida, demanda suministrada con sus kW, demanda máxima en horas punta, factor de potencia con su valor entre paréntesis, interés por mora), otros cobros no afectos, saldo anterior, y al pie Total Neto, IVA, Otros cargos no afectados, Total de factura, Saldo anterior y TOTAL A PAGAR. A la derecha: fecha de vencimiento, fecha de corte, último pago. El gráfico de barras de 13 meses no trae cifras: no lo leas. Distingue siempre "Total de factura" (campo total) de "Total a pagar" (campo total_a_pagar).
Extrae los datos del cliente, el período, las lecturas del medidor (anterior y actual), el consumo en kWh, demanda y potencia si figuran, TODAS las líneas de cargos con su monto, neto, IVA, total y la tabla de consumos anteriores si la trae.
Reglas: no inventes cifras; si algo no se ve con claridad omítelo y explícalo en "observaciones". Montos en pesos chilenos como número (sin puntos de miles); decimales con punto. Fechas AAAA-MM-DD. En "cargos" pon solo las líneas individuales de cobro: NO pongas filas de total ni subtotal ("Total Cargos Energía", "Total Cobros no Afectos", "Total Neto", etc.). NO incluyas el saldo anterior impago ("Consumo impago de meses anteriores"): va solo en saldo_anterior. El interés por mora del mes sí es un cargo y además va en interes_mora. Menciona multas o convenios en observaciones.
Responde solo usando la herramienta registrar_factura_electrica.`;

const PROMPT = `Lee este documento (factura o guía de despacho de Chile, productos agrícolas: agroquímicos, fertilizantes, insumos).
Extrae el proveedor, el folio, la fecha y TODAS las líneas de productos con su nombre comercial, cantidad, unidad y valor neto unitario (sin IVA).
Reglas:
- No inventes datos. Si algo no se ve con claridad, omítelo y explícalo en "observaciones".
- Si el precio unitario viene con IVA incluido, conviértelo a neto y dilo en observaciones.
- Cantidades con coma decimal chilena (1.234,5) deben salir como número normal.
- Cantidad y envases: entrega la cantidad TAL COMO FIGURA (normalmente número de envases) y, aparte, en contenido_envase cuántos litros o kilos trae cada envase. NO multipliques: la app hace la cuenta y la revisa contra el total de la línea.
  Ej: cantidad 8, UM "BID 10 LT" → cantidad 8, unidad_documento "BID 10 LT", contenido_envase 10, unidad L (la app calcula 80 L).
- El contenido del envase puede venir en la UM, en el nombre (ej. "ROUNDUP 20 L", "KERB 50 WP X 1 KG") o en la descripción. Si la UM ya es litros o kilos (LT, L, KG), contenido_envase = 1.
- El valor neto unitario va tal como figura (por envase si la UM es envase). Copia también el total neto de la línea.
- Si no se sabe cuánto trae cada envase, omite contenido_envase y explícalo en observaciones.
Responde solo usando la herramienta registrar_documento.`;

// ── Ingrediente activo de productos que no están en el inventario (busca en internet si puede) ──
const HERRAMIENTA_MEDIDOR = {
  name: 'registrar_lectura_medidor',
  description: 'Registra los valores leídos en fotos de la pantalla de un medidor eléctrico.',
  input_schema: {
    type: 'object',
    properties: {
      legible: { type: 'boolean', description: 'false si ninguna foto permite leer valores con seguridad' },
      numero_medidor: { type: 'string', description: 'Número de serie del medidor si se ve en la placa (ej. 50 495 577), sin espacios; vacío si no se ve' },
      marca_modelo: { type: 'string', description: 'Marca/modelo o tipo de medidor que se ve (ej. Landis+Gyr E650, mecánico de rodillos). Vacío si no se distingue' },
      valores: {
        type: 'array', description: 'Todos los registros que se ven en las fotos',
        items: { type: 'object', properties: {
          foto: { type: 'integer', description: 'Número de la foto, desde 1' },
          codigo: { type: 'string', description: 'Código tal como aparece en la pantalla (ej. 1.8.0, 3.8.0, 1.6.0, 1.8.0*01, 1.6.0&03)' },
          valor: { type: 'number' },
          unidad: { type: 'string', description: 'kWh, kvarh, kW, etc. Vacío si no se ve' },
          fecha_hora: { type: 'string', description: 'Fecha/hora que acompaña al valor si se muestra (ej. de la demanda máxima). Vacío si no hay' },
          es_cierre_anterior: { type: 'boolean', description: 'true si es un valor histórico de un cierre anterior (código con * o & seguido de número)' }
        }, required: ['codigo', 'valor'] }
      },
      activa_kwh: { type: 'number', description: 'Energía activa importada total ACTUAL (1.8.0). Si no hay total pero sí tarifas (1.8.1, 1.8.2), su suma. Omítelo si no se ve' },
      reactiva_kvarh: { type: 'number', description: 'Energía reactiva importada ACTUAL (3.8.0; si no existe, 5.8.0). Omítelo si no se ve' },
      demanda_max_kw: { type: 'number', description: 'Demanda máxima activa del período ACTUAL (1.6.0; si solo hay por tarifa 1.6.1/1.6.2, la mayor). Omítelo si no se ve' },
      demanda_max_cierre_kw: { type: 'number', description: 'Demanda máxima del cierre de mes más reciente (código 1.6.0 con * o & y un número), si aparece. Si hay varios y no es claro cuál es el más reciente (por fecha), explícalo en observaciones. Omítelo si no' },
      observaciones: { type: 'string', description: 'Dudas de lectura, dígitos poco claros, reflejos, etc.' }
    },
    required: ['legible', 'valores']
  }
};
const PROMPT_MEDIDOR = `Estas fotos son de la pantalla o el visor de uno o más registros de un medidor eléctrico de un campo en Chile. Los medidores son de distintos tipos y marcas:
- Digital con códigos (Landis+Gyr, Elster, Itron, etc.): cada pantalla muestra un código (ej. 1.8.0) y un valor con unidad. Ignora menús (Std_dAtA, P.01, End) y la prueba de pantalla (8.8.8.8).
- Digital simple: muestra el total de kWh (a veces rota entre pantallas con textos como "kWh", "T1", "Total", "Imp").
- Mecánico de rodillos (números que giran): lee todos los rodillos de izquierda a derecha; el último rodillo de otro color (rojo) o tras una coma es decimal. Si un rodillo está entre dos números, toma el menor.
- Mecánico de relojes (agujas): lee cada reloj de izquierda a derecha (giran en sentidos alternados); si una aguja está entre dos números, toma el menor.
Lee los dígitos EXACTAMENTE como aparecen, con su punto o coma decimal. No redondees ni inventes: si un dígito no se ve con seguridad, dilo en observaciones. Si hay un multiplicador impreso (ej. "x10", "K=40"), menciónalo en observaciones pero NO multipliques.
Códigos habituales en medidores digitales: 1.8.0 activa total importada (kWh), 1.8.1/1.8.2 activa por tarifa, 3.8.0 reactiva importada (kvarh), 5.8.0 a 8.8.0 reactiva por cuadrante, 1.6.0 demanda máxima activa (kW), 0.9.1 hora, 0.9.2 fecha. Un código con * o & seguido de número (ej. 1.6.0*01) es un valor de un cierre anterior.
En medidores sin códigos, usa como código una descripción corta (ej. "total kWh", "rodillos").
Usa la herramienta registrar_lectura_medidor con todos los valores vistos y con los campos resumen. Los números en JSON con punto decimal.`;
const HERRAMIENTA_ING = {
  name: 'registrar_ingredientes',
  description: 'Registra el ingrediente activo de cada producto agroquímico o fertilizante consultado.',
  input_schema: {
    type: 'object',
    properties: {
      productos: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            consulta: { type: 'string', description: 'El nombre tal como se consultó' },
            nombre_reconocido: { type: 'string', description: 'Nombre comercial correcto del producto, si se reconoce' },
            ingrediente_activo: { type: 'string', description: 'Ingrediente(s) activo(s) con concentración, en español, como en la etiqueta chilena. Ej: "Glifosato 480 g/L" o "Piraclostrobina 5% + Metiram 55%". Vacío si no se sabe.' },
            categoria: { type: 'string', enum: ['Herbicida', 'Fungicida', 'Insecticida', 'Foliar', 'Coadyuvante', 'Fertilizante', 'Otros'] },
            fabricante: { type: 'string' },
            formulacion: { type: 'string', description: 'Ej: SC, EC, WG, SL' },
            confianza: { type: 'string', enum: ['alta', 'media', 'baja'] },
            fuente: { type: 'string', description: 'De dónde sale el dato: sitio web consultado (URL) o "conocimiento general"' },
            observaciones: { type: 'string' },
          },
          required: ['consulta', 'confianza'],
        },
      },
    },
    required: ['productos'],
  },
};
const PROMPT_ING = `Eres asesor agronómico en Chile. Para cada producto (nombre comercial como viene en una factura o guía de despacho chilena; puede venir abreviado, con la presentación o con errores de tipeo), indica su ingrediente activo y concentración según la etiqueta autorizada en Chile (SAG) o la ficha técnica del fabricante.
Si no estás seguro, búscalo en internet (etiquetas SAG, fichas técnicas de fabricantes y distribuidores chilenos).
Reglas:
- Nombres de ingredientes activos en español, como en las etiquetas chilenas (ej. "Glifosato", "Lambda-cihalotrina", "Clorpirifós", "2,4-D").
- Concentración con su unidad tal como en la etiqueta (ej. "480 g/L" o "48% p/v").
- Si es fertilizante o foliar, pon la composición principal (ej. "Nitrógeno 15% + Boro 2%").
- Si no puedes identificar el producto con seguridad, deja ingrediente_activo vacío y confianza "baja". No inventes.
- Categoría: una de la lista. Acaricidas y nematicidas van como Insecticida; reguladores de crecimiento y otros, como Otros.
Responde solo usando la herramienta registrar_ingredientes, con un elemento por producto, en el mismo orden.`;
async function llamarIngredientes(env, texto, conWeb) {
  const tools = conWeb ? [{ type: 'web_search_20250305', name: 'web_search', max_uses: 3, user_location: { type: 'approximate', country: 'CL' } }, HERRAMIENTA_ING] : [HERRAMIENTA_ING];
  let messages = [{ role: 'user', content: texto }];
  for (let vuelta = 0; vuelta < 3; vuelta++) {
    let r;
    try {
      r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: MODELO, max_tokens: 4000, thinking: { type: 'between_tools' }, tools, tool_choice: { type: 'auto' }, messages }) });
    } catch (e) { return { ok: false, status: 0, error: 'No se pudo contactar el servicio de IA' }; }
    if (!r.ok) { let d = ''; try { const e = await r.json(); d = (e && e.error && e.error.message) || ''; } catch (e) {} return { ok: false, status: r.status, error: d }; }
    const data = await r.json();
    const uso = (data.content || []).find(b => b.type === 'tool_use' && b.name === 'registrar_ingredientes');
    if (uso) return { ok: true, productos: (uso.input && uso.input.productos) || [], web: conWeb };
    if (data.stop_reason === 'pause_turn') { messages = [...messages, { role: 'assistant', content: data.content }]; continue; }
    const t = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n'), m = t.match(/\{[\s\S]*\}/);
    if (m) { try { const j = JSON.parse(m[0]); if (Array.isArray(j.productos)) return { ok: true, productos: j.productos, web: conWeb }; } catch (e) {} }
    return { ok: false, status: 502, error: 'La IA no devolvió los ingredientes' };
  }
  return { ok: false, status: 502, error: 'La búsqueda tardó demasiado' };
}

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });

async function pinValido(usuario, pin, env, tambienCerezas) {
  if (!pin) return false;
  if (env.ADMIN_PIN && pin === env.ADMIN_PIN) return true;
  // PIN de la app (config/pines) y, para Cerezas, también el de los pesadores (config/pines_cerezas)
  for (const url of tambienCerezas ? [FIRESTORE_PIN_URL, FIRESTORE_PIN_CEREZAS_URL] : [FIRESTORE_PIN_URL]) {
    try {
      const r = await fetch(url);
      if (!r.ok) continue;
      const f = ((await r.json()).fields || {})[usuario];
      if (f && String(f.stringValue != null ? f.stringValue : f.integerValue) === pin) return true;
    } catch (e) {}
  }
  return false;
}

// ── Guías de materiales de cosecha (bins, bandejas, arneses…) para el módulo Cerezas ──
const HERRAMIENTA_MATERIALES = {
  name: 'registrar_guia_materiales',
  description: 'Registra los datos de una guía de despacho (u otro documento) con materiales de cosecha: bins, bandejas, arneses, capachos, cajas, pallets, etc.',
  input_schema: {
    type: 'object',
    properties: {
      legible: { type: 'boolean', description: 'false si la imagen no permite leer el documento' },
      tipo_documento: { type: 'string', enum: ['guia_despacho', 'factura', 'otro'] },
      numero_documento: { type: 'string', description: 'Folio / N° de la guía o documento' },
      fecha: { type: 'string', description: 'Fecha de emisión AAAA-MM-DD' },
      emisor: { type: 'string', description: 'Razón social de quien emite el documento (arriba, junto al RUT y el recuadro del SII)' },
      rut_emisor: { type: 'string' },
      destinatario: { type: 'string', description: 'Razón social del destinatario o receptor (Señor(es))' },
      rut_destinatario: { type: 'string' },
      motivo_traslado: { type: 'string', description: 'Indicador o motivo del traslado tal como figura (ej. venta, traslado interno, préstamo o devolución de envases)' },
      patente: { type: 'string' },
      chofer: { type: 'string' },
      items: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            descripcion: { type: 'string', description: 'Descripción de la línea tal como figura' },
            cantidad: { type: 'number', description: 'Cantidad de unidades del material tal como figura (no kilos de fruta)' },
            unidad: { type: 'string', description: 'Unidad tal como figura (UN, BIN, CJ…)' },
            material: { type: 'string', description: 'Nombre corto del material, en plural: uno de la lista conocida si corresponde (ej. "Bins", "Bandejas", "Arneses"); si no está, un nombre corto nuevo' },
            es_material: { type: 'boolean', description: 'false si la línea NO es un material o envase (ej. fruta en kilos, servicios, flete)' },
          },
          required: ['descripcion', 'cantidad'],
        },
      },
      kilos_fruta: { type: 'number', description: 'Kilos netos de fruta (cerezas) que lleva la guía, si los indica: en una línea, en "peso" o en "kilos netos". Sin puntos de miles. Omitir si la guía no lleva fruta.' },
      observaciones: { type: 'string', description: 'Algo importante que no cabe arriba (ej. "bins con fruta", envases de la exportadora X)' },
    },
    required: ['legible', 'items'],
  },
};
// ── Cerezas → Liquidación: guía de despacho de la fruta, recepción en la planta y resultado del proceso ──
const HERRAMIENTA_FRUTA = {
  name: 'registrar_documento_fruta',
  description: 'Registra los datos de un documento de la fruta de un huerto de cerezas: guía de despacho, recepción en la planta o resultado del proceso (packing).',
  input_schema: {
    type: 'object',
    properties: {
      legible: { type: 'boolean', description: 'false si la imagen no permite leer el documento' },
      tipo_documento: { type: 'string', enum: ['guia_despacho', 'recepcion', 'proceso', 'otro'], description: 'guia_despacho: la fruta sale del huerto; recepcion: la planta o exportadora recibe (romana, recepción de fruta); proceso: resultado del proceso o packing (exportable, comercial, desecho, cajas, calibres)' },
      numero_documento: { type: 'string', description: 'Folio o N° del documento (guía, recepción, lote o proceso)' },
      fecha: { type: 'string', description: 'Fecha del documento AAAA-MM-DD' },
      emisor: { type: 'string', description: 'Quien emite el documento' },
      rut_emisor: { type: 'string' },
      destinatario: { type: 'string', description: 'Destinatario (guía) o productor (recepción y proceso)' },
      rut_destinatario: { type: 'string' },
      planta: { type: 'string', description: 'Planta, packing o exportadora que recibe o procesa' },
      guias: { type: 'array', items: { type: 'string' }, description: 'N° de las guías de despacho que menciona (en una guía, su propio folio)' },
      lotes_recepcion: { type: 'array', items: { type: 'string' }, description: 'En un resultado de proceso: N° de los lotes o recepciones que se procesaron (tal como figuran)' },
      especie: { type: 'string' },
      variedad: { type: 'string' },
      kilos: { type: 'number', description: 'Kilos netos de fruta: despachados (guía), recibidos (recepción) o procesados (proceso). No incluir el peso de los envases si se distingue.' },
      kilos_brutos: { type: 'number' },
      bins: { type: 'number', description: 'Cantidad de bins' },
      bandejas: { type: 'number', description: 'Cantidad de bandejas o totes' },
      kilos_exportables: { type: 'number', description: 'Proceso: kilos exportables (de exportación)' },
      kilos_comercial: { type: 'number', description: 'Proceso: kilos comercial, mercado nacional o pre-calibre' },
      kilos_desecho: { type: 'number', description: 'Proceso: kilos de desecho, descarte o merma' },
      porcentaje_exportable: { type: 'number', description: 'Proceso: % exportable tal como figura (0 a 100)' },
      cajas: { type: 'number', description: 'Proceso: cajas embaladas' },
      calibres: { type: 'string', description: 'Proceso: resumen de calibres tal como figura (ej. "J 20%, XL 35%, L 30%")' },
      calibres_detalle: { type: 'array', description: 'Distribución de calibres (recepción o proceso) en el orden del documento, con TODOS los calibres aunque estén en 0 %: PRE (precalibre), XL, J, 2J, 3J, 4J, 5J, 6J… En un proceso, también kilos y cajas de cada calibre si vienen.',
        items: { type: 'object', properties: { calibre: { type: 'string' }, pct: { type: 'number', description: '% del calibre (35,3 % = 35.3)' }, kilos: { type: 'number' }, cajas: { type: 'number' } }, required: ['calibre'] } },
      calidad: { type: 'object', description: 'Datos del informe de calidad, si el documento los trae (ej. "Informe calidad recepción"). Lee los valores de los gráficos: los números sobre las barras y dentro de los anillos.',
        properties: {
          nota: { type: 'number', description: 'Nota de calidad del lote' },
          estado: { type: 'string', description: 'Estado o resolución del lote tal como figura (ej. OBJETADO, APROBADO, RECHAZADO)' },
          porcentaje_exportable_estimado: { type: 'number' },
          lote: { type: 'string' }, csg: { type: 'string' },
          temperatura_pulpa: { type: 'number' }, temperatura_camion: { type: 'number' },
          hidro_en_campo: { type: 'boolean', description: 'Hidroenfriado en campo: SI = true, NO = false' },
          color: { type: 'array', description: 'Distribución de color (ej. LIGHT, RED DARK, DARK) en %', items: { type: 'object', properties: { color: { type: 'string' }, pct: { type: 'number' } } } },
          firmeza: { type: 'array', description: 'Distribución de firmeza (ej. MUY FIRME, FIRME, SENSITIVO, BLANDO) en %', items: { type: 'object', properties: { clase: { type: 'string' }, pct: { type: 'number' } } } },
          solidos_solubles: { type: 'array', description: 'Sólidos solubles (°Brix) por color: promedio, mínimo y máximo', items: { type: 'object', properties: { color: { type: 'string' }, promedio: { type: 'number' }, minimo: { type: 'number' }, maximo: { type: 'number' } } } },
          defectos_calidad: { type: 'array', items: { type: 'object', properties: { defecto: { type: 'string' }, pct: { type: 'number' } } } },
          defectos_condicion: { type: 'array', items: { type: 'object', properties: { defecto: { type: 'string' }, pct: { type: 'number' } } } },
          frutos_buenos_pct: { type: 'number' }, defectos_condicion_pct: { type: 'number' }, defectos_calidad_pct: { type: 'number' },
          fotos_defectos: { type: 'array', description: 'Títulos de las fotos de defectos que trae el informe (ej. "HERIDA ABIERTA - PARTIDURA")', items: { type: 'string' } },
        } },
      observaciones: { type: 'string' },
    },
    required: ['legible', 'tipo_documento'],
  },
};
const PROMPT_FRUTA = `Lee este documento chileno de la fruta de un huerto de cerezas (Agrícola Los Pastores) y registra sus datos llamando a la herramienta registrar_documento_fruta.
- Puede ser una guía de despacho (la fruta sale del huerto), una recepción de fruta en la planta o exportadora (romana), o el resultado del proceso o packing (exportable, comercial, desecho, cajas, calibres).
- "kilos" son los kilos netos de fruta del documento. En una guía, los kilos de cerezas; en una recepción, los netos recibidos; en un proceso, los procesados.
- Anota en "guias" los números de guía de despacho que aparecen. En una guía, su propio folio.
- Si es un informe de calidad de recepción (ej. "Informe calidad recepción" de la exportadora), en numero_documento va el N° de lote y la guía va en guias. Llena calidad y calibres_detalle con TODOS los valores, también los que están en 0 %: nota, estado (ej. OBJETADO), % exportable estimado, temperaturas, hidroenfriado, calibres, color, firmeza, °Brix por color, cada defecto de calidad y de condición con su %, y el estado general (frutos buenos, defectos de condición y de calidad).
- Los calibres y la firmeza de ese informe vienen solo en gráficos de barras: lee el número escrito sobre cada barra, en orden (deben sumar cerca de 100 %). Si trae páginas con fotos de defectos, anota sus títulos en fotos_defectos. Corrige los caracteres mal codificados (ej. "FRIGOR?FICO ?UBLE ORG?NICO" = "Frigorífico Ñuble Orgánico").
- En un resultado de proceso, si trae calibres con kilos, cajas o %, llénalos en calibres_detalle. Anota en lotes_recepcion los N° de lote o de recepción que se procesaron y en guias las guías de despacho si aparecen; en numero_documento va el N° del proceso.
- Los porcentajes van como número (70,1 % = 70.1). Escribe los números sin puntos de miles (1.250 kg = 1250). No inventes datos: si algo no se lee, déjalo vacío.`;
const PROMPT_MATERIALES = `Lee este documento chileno (normalmente una guía de despacho) de un huerto de cerezas y registra los MATERIALES o ENVASES que se trasladan: bins, bandejas, arneses de cosecha, capachos, cajas, pallets, escaleras, etc.
- Registra emisor y destinatario con su RUT tal como figuran, el N° (folio) y la fecha.
- Cada línea de materiales va en items con su cantidad de unidades. Si una línea es fruta (ej. "cerezas 1.250 kg") pero dice cuántos bins o bandejas lleva, registra esos envases como material (ej. 35 Bins) y marca la fruta en kilos como es_material false.
- Si la guía lleva fruta (cerezas), anota en kilos_fruta los kilos netos de fruta que indica (sin puntos de miles: 1.250 kg = 1250). Si solo trae kilos brutos, usa esos y dilo en observaciones. Los bins y bandejas que van con la fruta se registran igual como materiales.
- Agrupa el nombre del material en un nombre corto en plural; si se parece a uno de la lista conocida, usa ese mismo nombre.
- No inventes datos: si algo no se lee, déjalo vacío.
Responde llamando a la herramienta registrar_guia_materiales.`;

// Conclusiones de calidad de la temporada (JC, 05-12-2026: "las conclusiones se pueden ir sacando y mejorando con cada informe")
const PROMPT_CONCLUSIONES = `Eres asesor de calidad de cerezas de exportación en Chile (Agrícola Los Pastores, Lapins, Bulnes, Ñuble). Te paso en JSON los datos de la temporada: informes de calidad de recepción por día de cosecha, procesos, clima y cosecha. En "analisis" la app ya calculó, con fórmulas: la evolución de cada indicador día a día con su rango de referencia (bien / alerta / mal), la diferencia vs el día anterior y vs el promedio de los 3 días previos, la tendencia por día y una proyección simple; los daños que más bajan el exportable; el proceso real vs el estimado de la recepción de cada día (y qué días no calzan, con lo que pasó ese día en el huerto); el pronóstico de los procesos que faltan; y qué separa los lotes objetados de los aprobados. Esos números son correctos: úsalos, no los recalcules ni los contradigas.

El dueño ya ve esas tablas y las frases de "hechos_calculados". No las repitas: tu trabajo es CONCLUIR comparando y decir qué hacer. Reglas:
- Cada viñeta compara (vs día anterior, vs días previos, vs rango de referencia o vs tendencia) y lleva cifras con su fecha (dd-mm). Prohibido: definiciones, frases generales, recomendaciones de manual, describir sin comparar.
- Lo que está bien y estable no se menciona (o va en una sola línea al final de su sección).
- Para las causas cruza con la lluvia, la T° máxima, el llenado de bandeja, los sobrepesos, el ritmo de cosecha, la T° de pulpa, el hidroenfriado y los días hasta el proceso. Escribe "probable" solo si los números del mismo día lo apoyan; si no, "sin causa clara en los datos". Las temperaturas nulas son "no medidas".
- Si un rango de referencia parece mal puesto para este huerto (por ejemplo, días en "mal" sin lotes objetados, o lotes objetados con valores en "bien"), dilo en una línea: así se aprende dónde está el límite real.
- Si hay pocos días o pocos lotes, dilo y no saques conclusiones firmes. "pp" = puntos porcentuales.

Formato (markdown, solo estos títulos, viñetas cortas que empiezan con "- ", máximo unas 280 palabras en total):
### Lo más importante
1 o 2 viñetas: lo que más está moviendo el % exportable ahora y hacia dónde va.
### Cómo viene la fruta
2 a 4 viñetas: daños principales al alza o a la baja, calibre, firmeza, color y °Brix, siempre comparando días.
### Para la próxima cosecha
2 o 3 acciones concretas, cada una amarrada al número que la justifica.
### Procesos: ¿calzan con la recepción y el huerto?
1 a 3 viñetas: diferencia típica, qué días no calzan y por qué probablemente. Si no hay procesos, una línea.
### Lo que deberían dar los procesos que faltan
1 o 2 viñetas con el % y los kilos exportables esperados (con rango) y el riesgo principal. Si no faltan procesos, omite la sección.`;

// Informe detallado de UN día de cosecha (JC, 05-12-2026: "cuando está todo lo del día, apretar un botón para generar un informe
// con IA bien detallado con todos los datos del día y conclusiones según lo que ve hacia adelante y atrás")
const PROMPT_INFORME_DIA = `Eres asesor de cosecha y calidad de cerezas de exportación en Chile (Agrícola Los Pastores, Lapins, Bulnes, Ñuble). Te paso en JSON los datos de UN día de cosecha: la cosecha (kilos, bandejas, personas, kg por persona y por hora, llenado de bandeja, bins, sobrepesos), los N° de las guías de despacho (solo referencia: sus kilos son un aproximado y no se usan), la cuadratura de lo cosechado con lo recibido en planta y de lo recibido con lo procesado, las recepciones con su calidad, los procesos, el clima, los días vecinos y, en "analisis_hasta_este_dia", lo que la app ya calculó con fórmulas hasta ese día: la evolución de cada indicador con su rango de referencia (bien / alerta / mal), la diferencia vs el día anterior y vs el promedio de los 3 días previos, la tendencia, los daños que más bajan el exportable, el proceso real vs el estimado de la recepción y el pronóstico de los procesos que faltan. Esos números son correctos: úsalos, no los recalcules ni los contradigas.

El dueño quiere conclusiones comparativas, no una descripción. Reglas:
- Cada viñeta compara (vs día anterior, vs días previos, vs rango de referencia o vs tendencia) y lleva cifras con su fecha (dd-mm). Prohibido: definiciones, frases generales, recomendaciones de manual, repetir datos sin comparar.
- Lo que está bien y estable no se menciona (o va en una sola línea).
- Para las causas cruza con la lluvia, la T° máxima, el llenado de bandeja, los sobrepesos, el ritmo de cosecha, la T° de pulpa, el hidroenfriado y los días hasta el proceso. Escribe "probable" solo si los números lo apoyan; si no, "sin causa clara en los datos". Las temperaturas nulas son "no medidas".
- Si falta un documento o la cuadratura no cuadra, dilo en una línea. "pp" = puntos porcentuales.

Formato (markdown, solo estos títulos, viñetas cortas que empiezan con "- ", máximo unas 320 palabras en total):
### El día en una línea
Una sola frase: cómo salió este día comparado con los anteriores y el dato que más importa.
### Qué cambió respecto a los días anteriores
3 a 5 viñetas: % exportable, daños principales (al alza o a la baja), calibre, firmeza, color y °Brix, cada una con su cifra, su comparación y si está bien, en alerta o mal.
### Recepción → proceso
Si hay proceso: ¿calza con lo estimado en la recepción y con lo que se vio en el huerto ese día? Si no hay: qué debería dar (% y kilos exportables, con rango) y el riesgo principal.
### Cosecha y cuadratura
1 o 2 viñetas solo con lo que salió de lo normal (kg por persona, llenado, sobrepesos, cosechado vs recibido en planta, recibido vs procesado). No uses los kilos de la guía. Si todo normal, una línea.
### Qué hacer en la próxima cosecha
2 o 3 acciones concretas, cada una amarrada al número que la justifica.`;

// 💰 Cotizaciones: respuesta de un proveedor (texto copiado de WhatsApp y/o foto o PDF). JC, 15-12-2026: "debería tener IA,
// para que le pueda copiar no más los valores que me envían por WhatsApp", "también puede ser que le suba una foto o archivo".
// La IA copia el precio tal como viene (por envase o por litro/kilo, con o sin IVA) y la app hace la cuenta a neto por L o kg.
// Equivalencia del producto ofrecido con el pedido (JC, 15-12-2026: "cuando le ponen un nombre comercial que equivale al ingrediente
// activo, debería revisar la app que sea equivalente y en concentración, y solo identificar a qué producto equivale de los demás cotizados")
const CAMPOS_EQUIV = {
  ingrediente_activo: { type: 'string', description: 'Ingrediente(s) activo(s) del producto ofrecido, ej. "protioconazol + tebuconazol"' },
  concentracion: { type: 'string', description: 'Concentración del producto ofrecido, ej. "125 + 125 g/L"; vacío si no se sabe' },
  equivalente: { type: 'string', enum: ['mismo', 'si', 'distinta_concentracion', 'no', 'dudoso'], description: 'mismo = el mismo producto pedido (aunque cambie la escritura o el sufijo, ej. "DASH HC" = "Dash"); si = otro nombre comercial con los mismos ingredientes activos y la misma concentración; distinta_concentracion = mismos ingredientes activos con otra concentración; no = otros ingredientes activos o no sirve para lo mismo; dudoso = no se sabe la composición de alguno de los dos' },
  factor: { type: 'number', description: 'Solo si distinta_concentracion: litros o kilos del producto ofrecido que reemplazan 1 L o 1 kg del pedido (ej. pedido 250 g/L y ofrecido 500 g/L → 0.5)' },
  equivalencia: { type: 'string', description: 'Explicación corta de la equivalencia (qué tiene cada uno), en español' },
};
const REGLAS_EQUIV = `Equivalencia (campo equivalente): compara el producto ofrecido con el pedido por ingrediente activo y concentración, con lo que sabes de los productos registrados en Chile (SAG) y lo que digan el mensaje o el documento. Si es el mismo producto con otra escritura o sufijo ("DASH HC" por "Dash", "Prosaro 250 EC" por "Prosaro"), es "mismo". Si tiene los mismos ingredientes activos con otra concentración, calcula factor (cuántos L o kg del ofrecido reemplazan 1 L o kg del pedido) solo si las dos concentraciones están claras y la proporción entre los ingredientes es la misma. No inventes concentraciones: si no conoces la composición de alguno, "dudoso". Coadyuvantes, aceites y fertilizantes foliares también: compara su función y composición.`;
const HERRAMIENTA_COTIZACION = {
  name: 'registrar_cotizacion',
  description: 'Registra los precios que cotizó un proveedor para los productos pedidos.',
  input_schema: {
    type: 'object',
    properties: {
      proveedor: { type: 'string', description: 'Nombre del proveedor: si coincide con uno de la lista de proveedores conocidos, ese nombre exacto; si no, el que aparece en el mensaje o documento; vacío si no se sabe' },
      fecha: { type: 'string', description: 'Fecha de la cotización AAAA-MM-DD, solo si la trae' },
      moneda: { type: 'string', enum: ['$', 'US$'], description: 'Moneda de la mayoría de los precios' },
      dolar: { type: 'number', description: 'Tipo de cambio que indica el proveedor, si lo indica' },
      pago: { type: 'string', description: 'Condición de pago, ej. "90 días", "30-60-90", "contado"' },
      entrega: { type: 'string', description: 'Plazo o forma de entrega, ej. "inmediata", "stock", "48 h"' },
      nota: { type: 'string', description: 'Otras condiciones importantes en una frase corta (validez, flete, mínimos, descuentos)' },
      precios: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            item_id: { type: 'string', description: 'id del producto pedido al que corresponde' },
            precio: { type: 'number', description: 'Precio TAL COMO VIENE, sin cálculos' },
            moneda: { type: 'string', enum: ['$', 'US$'] },
            por: { type: 'string', enum: ['unidad', 'envase'], description: 'unidad = por litro, kilo o unidad pedida; envase = por bidón, saco, caja, tambor, etc.' },
            contenido_envase: { type: 'number', description: 'Litros o kilos que trae el envase (solo si por = envase)' },
            envase: { type: 'string', description: 'Envase o presentación, ej. "bidón 20 L", "saco 25 kg"' },
            iva_incluido: { type: 'boolean', description: 'true solo si el precio dice que incluye IVA' },
            ofrecido: { type: 'string', description: 'Producto o marca que ofrece, si es distinto del pedido' },
            nota: { type: 'string', description: 'Algo importante de este producto, corto (otra alternativa, stock, mínimo)' },
            texto_original: { type: 'string', description: 'La parte del mensaje o documento con este precio, corta' },
            ...CAMPOS_EQUIV,
          },
          required: ['item_id', 'precio', 'por', 'equivalente'],
        },
      },
    },
    required: ['precios'],
  },
};
const PROMPT_COTIZACION = `Eres asistente de compras de una empresa agrícola chilena. Recibes la respuesta de un proveedor a una cotización de insumos (agroquímicos, fertilizantes, etc.): un texto copiado de WhatsApp y/o fotos o PDF de la cotización. También recibes los productos que se pidieron cotizar (con su id, unidad y cantidad) y la lista de proveedores conocidos.

Registra lo cotizado llamando UNA vez a la herramienta registrar_cotizacion:
- Asocia cada precio al producto pedido que corresponde (item_id). Puede venir con otro nombre comercial, otra marca o un genérico con el mismo ingrediente activo: asócialo igual y pon en "ofrecido" el producto que ofrece. Si ofrece dos alternativas para un mismo producto, registra la más barata por litro o kilo y menciona la otra en la nota del producto.
- Copia el precio TAL COMO VIENE, sin hacer cálculos. Si es por envase (bidón, saco, caja, tambor), por = "envase" y contenido_envase = litros o kilos que trae; si es por litro, por kilo o por la unidad pedida, por = "unidad". Si dice "+IVA", "neto" o no dice nada del IVA, iva_incluido = false; true solo si dice "IVA incluido", "c/IVA", "con IVA" o "total con IVA".
- Formatos chilenos: el punto separa miles y la coma los decimales ("$12.500" = 12500; "US$ 8,5" = 8.5). "lt" o "L" = litros, "kg" = kilos, "cc" = mL, "gr" = gramos. "lc" o "luca" = mil pesos.
- moneda: "US$" si el precio está en dólares (USD, US$, "dólares"); "$" si está en pesos.
- Los productos que no cotizó no van.
- proveedor: si coincide con uno de la lista de proveedores conocidos, usa ese nombre exacto; si no, el que aparece en el mensaje o el documento (membrete, firma, correo); vacío si no se sabe.
- Si las trae: condición de pago, entrega, tipo de cambio, fecha; y en nota otras condiciones importantes (validez, flete, mínimos, descuentos) en una frase.
- texto_original: la parte del mensaje que trae ese precio, corta, para que la persona lo revise.
- ${REGLAS_EQUIV}`;
const HERRAMIENTA_EQUIV = {
  name: 'revisar_equivalencias',
  description: 'Registra qué tiene cada producto pedido y si cada producto ofrecido es equivalente.',
  input_schema: {
    type: 'object',
    properties: {
      pedidos: { type: 'array', items: { type: 'object', properties: { item_id: { type: 'string' }, ingrediente_activo: { type: 'string' }, concentracion: { type: 'string' } }, required: ['item_id'] } },
      ofertas: { type: 'array', items: { type: 'object', properties: { clave: { type: 'string', description: 'clave de la oferta, tal como viene' }, corresponde_a: { type: 'string', description: 'item_id del producto pedido al que de verdad corresponde, si no es el asignado' }, ...CAMPOS_EQUIV }, required: ['clave', 'equivalente'] } },
    },
    required: ['ofertas'],
  },
};
const PROMPT_EQUIV = `Eres asesor técnico de compras de una empresa agrícola chilena (avellanos, cerezos, cultivos). Se pidió cotizar ciertos productos (agroquímicos, coadyuvantes, fertilizantes) y algunos proveedores ofrecieron otro nombre comercial. Para cada producto pedido indica su ingrediente activo y concentración, y para cada oferta llama UNA vez a la herramienta revisar_equivalencias diciendo si equivale al producto pedido al que fue asignada. Si la oferta corresponde claramente a OTRO de los productos pedidos (por ejemplo, el proveedor la puso en otro orden), indica ese item_id en corresponde_a y evalúa la equivalencia contra ese producto.
${REGLAS_EQUIV}`;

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
// 📋 Inventario: ficha técnica o ficha de costo de un cultivo (JC, 18-12-2026: "me mandaron la ficha de costo donde salen los productos,
// y me gustaría saber qué productos tengo en el inventario", "revisar los ingredientes activos… y ver equivalencias con lo que tengo";
// "las fichas vienen divididas por fungicida, insecticida, con criterios distintos a los míos: lo importante es el ingrediente activo o el nombre comercial")
const HERRAMIENTA_FICHA = {
  name: 'registrar_ficha',
  description: 'Registra los productos (insumos) de una ficha técnica o ficha de costo y con qué productos del inventario se corresponde cada uno.',
  input_schema: {
    type: 'object',
    properties: {
      titulo: { type: 'string', description: 'Título o tipo de documento, ej. "Ficha de costo poroto verde 2026-27"' },
      cultivo: { type: 'string', description: 'Cultivo, si lo dice' },
      superficie_ha: { type: 'number', description: 'Hectáreas a las que corresponde la ficha, si lo dice (si es por hectárea, 1)' },
      por_hectarea: { type: 'boolean', description: 'true si las cantidades de la ficha son por hectárea' },
      empresa: { type: 'string', description: 'Quién emite la ficha (empresa, agroindustria, asesor), si lo dice' },
      nota: { type: 'string', description: 'Comentario corto útil para el agricultor (ej. que faltan dosis, que hay productos sin nombre comercial)' },
      productos: { type: 'array', items: { type: 'object', properties: {
        seccion: { type: 'string', description: 'Sección o grupo como viene en la ficha (ej. "Fungicidas", "Herbicidas", "Fertilización", "Semilla", "Coadyuvantes")' },
        nombre_comercial: { type: 'string', description: 'Nombre comercial tal como viene; vacío si solo da el ingrediente activo' },
        ingrediente_activo: { type: 'string', description: 'Ingrediente(s) activo(s): el de la ficha o, si no lo trae, el que sabes del producto registrado en Chile (SAG). Para fertilizantes, la composición (ej. "urea 46% N")' },
        concentracion: { type: 'string', description: 'Concentración o ley, ej. "250 g/L", "46% N"; vacío si no se sabe' },
        ia_de_ficha: { type: 'boolean', description: 'true si el ingrediente activo viene escrito en la ficha; false si lo agregaste tú' },
        dosis: { type: 'number' }, unidad_dosis: { type: 'string', description: 'ej. "L/ha", "kg/ha", "cc/100 L"' },
        aplicaciones: { type: 'number', description: 'Número de aplicaciones, si lo dice' },
        cantidad_total: { type: 'number', description: 'Cantidad total del producto según la ficha (por hectárea o para la superficie, según por_hectarea), si se puede saber' },
        unidad: { type: 'string', description: 'Unidad de cantidad_total: "L", "kg", "unidades", "sacos"' },
        momento: { type: 'string', description: 'Momento o labor (ej. "presiembra", "floración"), si lo dice' },
        costo: { type: 'number', description: 'Costo que indica la ficha para ese producto (total de la línea), si lo trae' },
        moneda: { type: 'string', enum: ['$', 'US$', 'UF'] },
        texto_original: { type: 'string', description: 'La línea de la ficha, corta, para revisarla' },
        en_inventario: { type: 'array', description: 'Productos del inventario que corresponden a este, del más al menos parecido (máximo 4). Vacío si no hay ninguno', items: { type: 'object', properties: {
          id: { type: 'string', description: 'id del producto del inventario, tal como viene en la lista' },
          relacion: { type: 'string', enum: ['mismo', 'equivalente', 'distinta_concentracion', 'parcial'], description: 'mismo = el mismo producto comercial (aunque cambie la escritura, el sufijo o el envase); equivalente = otro nombre comercial con los mismos ingredientes activos y la misma concentración; distinta_concentracion = mismos ingredientes activos con otra concentración; parcial = comparte solo alguno de los ingredientes activos (mezclas)' },
          factor: { type: 'number', description: 'Solo en distinta_concentracion: litros o kilos del producto del inventario que reemplazan 1 L o kg del de la ficha (ej. ficha 250 g/L, inventario 500 g/L → 0.5)' },
          explicacion: { type: 'string', description: 'Explicación corta en español (qué tiene cada uno)' } }, required: ['id', 'relacion'] } },
      }, required: ['ingrediente_activo', 'en_inventario'] } },
    },
    required: ['productos'],
  },
};
const PROMPT_FICHA = `Eres asesor agronómico de una empresa agrícola chilena. Recibes una ficha técnica o ficha de costo de un cultivo (PDF, fotos o texto), normalmente enviada por una agroindustria o un asesor, y la lista de productos que el agricultor tiene en su inventario (con su id, ingrediente activo si lo tiene registrado, unidad y stock).

Lee la ficha COMPLETA y llama UNA vez a la herramienta registrar_ficha con TODOS los insumos que trae (agroquímicos, fertilizantes, enmiendas, semillas, coadyuvantes), en el orden en que vienen. No incluyas labores, maquinaria, mano de obra ni fletes.
- Las fichas vienen divididas con criterios propios (fungicidas, insecticidas, herbicidas, fertilización…) que no tienen por qué coincidir con las categorías del inventario: NO compares por categoría. Compara por ingrediente activo y por nombre comercial.
- Para cada producto de la ficha da su ingrediente activo y concentración: los de la ficha o, si no los trae, los que sabes del producto registrado en Chile (SAG); en ese caso ia_de_ficha = false. Si la ficha solo da el ingrediente activo (sin marca), nombre_comercial queda vacío.
- en_inventario: busca en TODA la lista del inventario, sin importar la categoría, los productos que corresponden. Los nombres del inventario vienen como se compraron (pueden venir abreviados, con el envase o con otra escritura). Muchos productos del inventario no tienen el ingrediente activo registrado: usa lo que sabes de esos nombres comerciales en Chile. Ordena del más al menos parecido. No pongas productos con otros ingredientes activos aunque sirvan para lo mismo.
- No inventes: si no conoces la composición de un nombre comercial, no lo marques como equivalente.
- Formatos chilenos: el punto separa miles y la coma los decimales. "cc" = mL, "gr" = gramos, "lt" = litros.
- dosis y cantidades: como vienen. cantidad_total = dosis × aplicaciones (en L o kg) si la ficha no la da y se puede calcular; si no, vacío.`;
// 📈 Mercados: precios publicados en Chile desde una foto, PDF o texto (JC, 15-12-2026: "para el caso del trigo, debería poder
// actualizar registros con foto, para que la IA lo analice; por ejemplo Carozzi ya está publicando precios", "que es un dato concreto")
const HERRAMIENTA_PRECIO_MER = {
  name: 'registrar_precios',
  description: 'Registra los precios publicados que aparecen en el documento.',
  input_schema: {
    type: 'object',
    properties: {
      emisor: { type: 'string', description: 'Quién publica o paga el precio (ej. "Carozzi", "Molino Ñuble", "ODEPA", "ENAP")' },
      fecha_publicacion: { type: 'string', description: 'AAAA-MM-DD, si aparece' },
      vigencia: { type: 'string', description: 'Vigencia o período al que aplica, en palabras, si aparece' },
      precios: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            fecha: { type: 'string', description: 'AAAA-MM-DD a la que corresponde el precio (la de la semana o día del precio; si no, la de publicación)' },
            precio: { type: 'number', description: 'Precio tal como aparece, sin cálculos' },
            moneda: { type: 'string', enum: ['$', 'US$'] },
            unidad: { type: 'string', description: 'Una de las unidades permitidas (qq = quintal de 100 kg)' },
            iva_incluido: { type: 'boolean', description: 'true solo si dice que incluye IVA' },
            lugar: { type: 'string', description: 'Planta, zona o lugar de entrega, si aparece' },
            condicion: { type: 'string', description: 'Calidad, variedad, tipo o condición (ej. "candeal base", "gluten húmedo 28%", "puesto planta")' },
            principal: { type: 'boolean', description: 'true para el precio base o de referencia principal del producto (el que se usaría para comparar con la bolsa)' },
          },
          required: ['precio', 'unidad'],
        },
      },
      condiciones: { type: 'string', description: 'Descuentos, bonificaciones, castigos por calidad, forma de pago u otras condiciones, en una o dos frases' },
    },
    required: ['precios'],
  },
};
const PROMPT_PRECIO_MER = `Eres analista de mercados agrícolas en Chile. Recibes una foto, captura, PDF o texto con precios publicados o pagados de un producto (poder comprador de un molino o planta como Carozzi, tabla de precios semanal, boletín de ODEPA, contrato, cotización de ENAP, etc.). Extrae cada precio del producto indicado llamando UNA vez a la herramienta registrar_precios.
- Copia cada precio tal como aparece, sin cálculos. Formatos chilenos: el punto separa miles y la coma decimales ("$28.500" = 28500).
- unidad: usa solo una de las unidades permitidas (qq = quintal de 100 kg; t = tonelada). Si el documento usa otra, conviértela al nombre de la permitida solo si es la misma (ej. "quintal" → "qq", "ton" → "t").
- Si la tabla tiene varias fechas, plantas, calidades o condiciones, registra una línea por cada combinación (como máximo 30), con su fecha, lugar y condición.
- principal = true para el precio base o de referencia del producto (calidad estándar, planta principal, la fecha más reciente); normalmente uno solo por fecha.
- Si dice "+IVA", "neto" o nada del IVA, iva_incluido = false.
- En condiciones, resume descuentos, bonificaciones, castigos por calidad, humedad o impurezas, y forma o plazo de pago, si aparecen.
- No inventes precios: si el documento no trae precios del producto, devuelve la lista vacía y explica en condiciones qué trae.`;

export const config = { path: '/api/leer-documento' };

export default async function handler(request) {
  if (request.method !== 'POST') return json({ error: 'Método no permitido' }, 405);
  const env = { ANTHROPIC_API_KEY: (Netlify.env.get('ANTHROPIC_API_KEY') || '').trim(), ADMIN_PIN: (Netlify.env.get('ADMIN_PIN') || '').trim() };
  if (!env.ANTHROPIC_API_KEY) return json({ error: 'La lectura automática no está configurada (falta la clave de IA).' }, 503);
  let body;
  try { body = await request.json(); } catch (e) { return json({ error: 'Solicitud inválida' }, 400); }
  const { usuario, pin, imagenes } = body || {};
  if (!(await pinValido(usuario, pin, env, body && (body.modo === 'materiales' || body.modo === 'fruta' || body.modo === 'conclusiones')))) return json({ error: 'No autorizado' }, 401);
  if (body.modo === 'conclusiones') {
    const datos = JSON.stringify(body.datos || {}); if (datos.length < 20) return json({ error: 'Faltan los datos' }, 400); if (datos.length > 150000) return json({ error: 'Demasiados datos' }, 413);
    let rc;
    try {
      rc = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
        // Sonnet 5.5 piensa por defecto y ese pensamiento se descuenta de max_tokens: con muchos días de datos se gastaba todo
        // pensando y no quedaba texto ("La IA no devolvió texto", 09-12-2026). Los números ya vienen calculados por la app:
        // sin pensamiento previo (between_tools) y con margen de sobra.
        body: JSON.stringify({ model: MODELO, max_tokens: body.tipo === 'dia' ? 8000 : 6000, thinking: { type: 'between_tools' }, messages: [{ role: 'user', content: (body.tipo === 'dia' ? PROMPT_INFORME_DIA : PROMPT_CONCLUSIONES) + '\n\nDatos:\n' + datos }] }) });
    } catch (e) { return json({ error: 'No se pudo contactar el servicio de IA' }, 502); }
    if (!rc.ok) { let d = ''; try { const e = await rc.json(); d = (e && e.error && e.error.message) ? ': ' + e.error.message : ''; } catch (e) {} return json({ error: 'El servicio de IA respondió con error (' + rc.status + ')' + d }, 502); }
    const dc = await rc.json(); let texto = (dc.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
    if (texto && dc.stop_reason === 'max_tokens') texto += '\n\n_(El texto quedó cortado: vuelve a apretar 🔄.)_';
    return texto ? json({ ok: true, texto }) : json({ error: 'La IA no devolvió texto' + (dc.stop_reason ? ' (' + dc.stop_reason + ')' : '') + '. Vuelve a apretar 🔄.' }, 502);
  }
  if (body.modo === 'materiales') {
    const docs = body.documentos;
    if (!Array.isArray(docs) || !docs.length || docs.length > 3) return json({ error: 'Envía entre 1 y 3 fotos o PDF' }, 400);
    let tot = 0; const cont = [];
    for (const du of docs) {
      const m = /^data:(application\/pdf|image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(du || '');
      if (!m) return json({ error: 'Formato no válido (PDF o imagen)' }, 400);
      tot += m[2].length * 0.75; if (tot > MAX_BYTES_TOTAL) return json({ error: 'Las fotos pesan demasiado' }, 413);
      cont.push(m[1] === 'application/pdf' ? { type: 'document', source: { type: 'base64', media_type: m[1], data: m[2] } } : { type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } });
    }
    const lista = (Array.isArray(body.materiales) ? body.materiales : []).map(x => String(x || '').trim().slice(0, 40)).filter(Boolean).slice(0, 40);
    cont.push({ type: 'text', text: PROMPT_MATERIALES + (lista.length ? '\n\nMateriales que ya se registran (usa estos nombres cuando corresponda): ' + lista.join(', ') : '') });
    let msgs = [{ role: 'user', content: cont }];
    for (let intento = 0; intento < 2; intento++) {
      let r6;
      try {
        r6 = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
          body: JSON.stringify({ model: MODELO, max_tokens: 6000, thinking: { type: 'between_tools' }, tools: [HERRAMIENTA_MATERIALES], tool_choice: { type: 'auto' }, messages: msgs }) });
      } catch (e) { return json({ error: 'No se pudo contactar el servicio de IA' }, 502); }
      if (!r6.ok) { let d = ''; try { const e = await r6.json(); d = (e && e.error && e.error.message) ? ': ' + e.error.message : ''; } catch (e) {} return json({ error: 'El servicio de IA respondió con error (' + r6.status + ')' + d }, 502); }
      const d6 = await r6.json(), u6 = (d6.content || []).find(b => b.type === 'tool_use' && b.name === 'registrar_guia_materiales');
      if (u6) return json({ ok: true, guia: u6.input });
      msgs = [...msgs, { role: 'assistant', content: d6.content || [] }, { role: 'user', content: 'Registra los datos de la guía llamando a la herramienta registrar_guia_materiales.' }];
    }
    return json({ error: 'No se pudo leer la guía' }, 502);
  }
  if (body.modo === 'fruta') {
    const docs = body.documentos;
    if (!Array.isArray(docs) || !docs.length || docs.length > 3) return json({ error: 'Envía entre 1 y 3 fotos o PDF' }, 400);
    let tot = 0; const cont = [];
    for (const du of docs) {
      const m = /^data:(application\/pdf|image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(du || '');
      if (!m) return json({ error: 'Formato no válido (PDF o imagen)' }, 400);
      tot += m[2].length * 0.75; if (tot > MAX_BYTES_TOTAL) return json({ error: 'Los archivos pesan demasiado' }, 413);
      cont.push(m[1] === 'application/pdf' ? { type: 'document', source: { type: 'base64', media_type: m[1], data: m[2] } } : { type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } });
    }
    const tipo = ['guia_despacho', 'recepcion', 'proceso'].includes(body.tipo) ? body.tipo : '';
    cont.push({ type: 'text', text: PROMPT_FRUTA + (tipo ? `\n\nQuien lo sube dice que es: ${tipo === 'guia_despacho' ? 'una guía de despacho' : tipo === 'recepcion' ? 'una recepción en la planta' : 'el resultado del proceso'}.` : '') });
    let msgs = [{ role: 'user', content: cont }];
    for (let intento = 0; intento < 2; intento++) {
      let r7;
      try {
        r7 = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
          body: JSON.stringify({ model: MODELO, max_tokens: 6000, thinking: { type: 'between_tools' }, tools: [HERRAMIENTA_FRUTA], tool_choice: { type: 'auto' }, messages: msgs }) });
      } catch (e) { return json({ error: 'No se pudo contactar el servicio de IA' }, 502); }
      if (!r7.ok) { let d = ''; try { const e = await r7.json(); d = (e && e.error && e.error.message) ? ': ' + e.error.message : ''; } catch (e) {} return json({ error: 'El servicio de IA respondió con error (' + r7.status + ')' + d }, 502); }
      const d7 = await r7.json(), u7 = (d7.content || []).find(b => b.type === 'tool_use' && b.name === 'registrar_documento_fruta');
      if (u7) return json({ ok: true, doc: u7.input });
      msgs = [...msgs, { role: 'assistant', content: d7.content || [] }, { role: 'user', content: 'Registra los datos del documento llamando a la herramienta registrar_documento_fruta.' }];
    }
    return json({ error: 'No se pudo leer el documento' }, 502);
  }
  if (body.modo === 'cotizacion') {
    const docs = Array.isArray(body.documentos) ? body.documentos : [], texto = String(body.texto || '').trim().slice(0, 20000);
    if (!texto && !docs.length) return json({ error: 'Pega el mensaje del proveedor o sube la foto o el PDF' }, 400);
    if (docs.length > 4) return json({ error: 'Sube hasta 4 fotos o PDF' }, 400);
    let tot = 0; const cont = [];
    for (const du of docs) {
      const m = /^data:(application\/pdf|image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(du || '');
      if (!m) return json({ error: 'Formato no válido (PDF o imagen)' }, 400);
      tot += m[2].length * 0.75; if (tot > MAX_BYTES_TOTAL) return json({ error: 'Los archivos pesan demasiado' }, 413);
      cont.push(m[1] === 'application/pdf' ? { type: 'document', source: { type: 'base64', media_type: m[1], data: m[2] } } : { type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } });
    }
    const items = (Array.isArray(body.items) ? body.items : []).slice(0, 40).map(x => ({ id: String((x && x.id) || '').slice(0, 20), nombre: String((x && x.nombre) || '').slice(0, 120), ingrediente_activo: String((x && x.ia) || '').slice(0, 120), unidad: String((x && x.unidad) || '').slice(0, 20), cantidad: Number(x && x.cantidad) || null })).filter(x => x.id && (x.nombre || x.ingrediente_activo));
    if (!items.length) return json({ error: 'La cotización no tiene productos' }, 400);
    const provs = (Array.isArray(body.proveedores) ? body.proveedores : []).map(x => String(x || '').trim().slice(0, 80)).filter(Boolean).slice(0, 60);
    cont.push({ type: 'text', text: PROMPT_COTIZACION + '\n\nProductos pedidos (JSON):\n' + JSON.stringify(items) + '\n\nProveedores conocidos: ' + (provs.join(', ') || 'ninguno') + '\nHoy: ' + String(body.hoy || '').slice(0, 10) + (texto ? '\n\nMensaje del proveedor (copiado de WhatsApp):\n' + texto : '\n\nLa respuesta del proveedor viene en los archivos adjuntos.') });
    let msgs = [{ role: 'user', content: cont }];
    for (let intento = 0; intento < 2; intento++) {
      let r8;
      try {
        r8 = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
          body: JSON.stringify({ model: MODELO, max_tokens: 14000, thinking: { type: 'between_tools' }, tools: [HERRAMIENTA_COTIZACION], tool_choice: { type: 'auto' }, messages: msgs }) });
      } catch (e) { return json({ error: 'No se pudo contactar el servicio de IA' }, 502); }
      if (!r8.ok) { let d = ''; try { const e = await r8.json(); d = (e && e.error && e.error.message) ? ': ' + e.error.message : ''; } catch (e) {} return json({ error: 'El servicio de IA respondió con error (' + r8.status + ')' + d }, 502); }
      const d8 = await r8.json(), u8 = (d8.content || []).find(b => b.type === 'tool_use' && b.name === 'registrar_cotizacion');
      if (u8) return json({ ok: true, cotizacion: u8.input });
      msgs = [...msgs, { role: 'assistant', content: d8.content || [] }, { role: 'user', content: 'Registra lo cotizado llamando a la herramienta registrar_cotizacion.' }];
    }
    return json({ error: 'No se pudo leer la cotización' }, 502);
  }
  if (body.modo === 'revisar_dte') {
    const docs = (Array.isArray(body.documentos) ? body.documentos : []).slice(0, 10);
    if (!docs.length) return json({ error: 'No hay documentos para revisar' }, 400);
    const recorta = (v, n) => { const t = JSON.stringify(v == null ? null : v); return t.length > n ? t.slice(0, n) + '…' : t; };
    const plan = (Array.isArray(body.plan) ? body.plan : []).slice(0, 500).map(c => `${String((c && c.c) || '').slice(0, 20)} ${String((c && c.n) || '').slice(0, 70)}`).join('\n').slice(0, 16000);
    const texto = PROMPT_REVISAR_DTE + '\n\nHoy: ' + String(body.hoy || '').slice(0, 10) + '\nEmpresa receptora: ' + String(body.empresa || '').slice(0, 120)
      + '\n\nPlan de cuentas (código nombre):\n' + (plan || '(no cargado: deja cuenta vacía)')
      + '\n\nDocumentos (JSON):\n' + docs.map(d => recorta(d, 9000)).join('\n\n');
    let msgs = [{ role: 'user', content: [{ type: 'text', text: texto }] }];
    for (let intento = 0; intento < 2; intento++) {
      let r12;
      try {
        r12 = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
          body: JSON.stringify({ model: MODELO, max_tokens: 12000, thinking: { type: 'between_tools' }, tools: [HERRAMIENTA_REVISAR_DTE], tool_choice: { type: 'auto' }, messages: msgs }) });
      } catch (e) { return json({ error: 'No se pudo contactar el servicio de IA' }, 502); }
      if (!r12.ok) { let d = ''; try { const e = await r12.json(); d = (e && e.error && e.error.message) ? ': ' + e.error.message : ''; } catch (e) {} return json({ error: 'El servicio de IA respondió con error (' + r12.status + ')' + d }, 502); }
      const d12 = await r12.json(), u12 = (d12.content || []).find(b => b.type === 'tool_use' && b.name === 'revisar_documentos');
      if (u12) return json({ ok: true, documentos: (u12.input && u12.input.documentos) || [] });
      msgs = [...msgs, { role: 'assistant', content: d12.content || [] }, { role: 'user', content: 'Entrega la revisión llamando a la herramienta revisar_documentos.' }];
    }
    return json({ error: 'No se pudo revisar' }, 502);
  }
  if (body.modo === 'ficha') {
    const docs = Array.isArray(body.documentos) ? body.documentos : [], texto = String(body.texto || '').trim().slice(0, 30000);
    if (!texto && !docs.length) return json({ error: 'Sube la ficha (PDF o fotos) o pega el texto' }, 400);
    if (docs.length > 6) return json({ error: 'Sube hasta 6 fotos o PDF' }, 400);
    let tot = 0; const cont = [];
    for (const du of docs) {
      const m = /^data:(application\/pdf|image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(du || '');
      if (!m) return json({ error: 'Formato no válido (PDF o imagen)' }, 400);
      tot += m[2].length * 0.75; if (tot > MAX_BYTES_TOTAL) return json({ error: 'Los archivos pesan demasiado' }, 413);
      cont.push(m[1] === 'application/pdf' ? { type: 'document', source: { type: 'base64', media_type: m[1], data: m[2] } } : { type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } });
    }
    const inv = (Array.isArray(body.inventario) ? body.inventario : []).slice(0, 600).map(x => ({ id: String((x && x.id) || '').slice(0, 12), nombre: String((x && x.nombre) || '').slice(0, 100), ia: String((x && x.ia) || '').slice(0, 140), unidad: String((x && x.unidad) || '').slice(0, 12), stock: Number(x && x.stock) || 0 })).filter(x => x.id && x.nombre);
    const lista = inv.map(x => `${x.id} | ${x.nombre} | ${x.ia || '—'} | ${x.stock} ${x.unidad}`).join('\n');
    cont.push({ type: 'text', text: PROMPT_FICHA + '\n\nInventario (id | nombre | ingrediente activo registrado | stock):\n' + (lista || '(vacío)') + '\n\nHoy: ' + String(body.hoy || '').slice(0, 10) + (texto ? '\n\nFicha (texto pegado):\n' + texto : '\n\nLa ficha viene en los archivos adjuntos.') });
    let msgs = [{ role: 'user', content: cont }];
    for (let intento = 0; intento < 2; intento++) {
      let r11;
      try {
        r11 = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
          body: JSON.stringify({ model: MODELO, max_tokens: 20000, thinking: { type: 'between_tools' }, tools: [HERRAMIENTA_FICHA], tool_choice: { type: 'auto' }, messages: msgs }) });
      } catch (e) { return json({ error: 'No se pudo contactar el servicio de IA' }, 502); }
      if (!r11.ok) { let d = ''; try { const e = await r11.json(); d = (e && e.error && e.error.message) ? ': ' + e.error.message : ''; } catch (e) {} return json({ error: 'El servicio de IA respondió con error (' + r11.status + ')' + d }, 502); }
      const d11 = await r11.json(), u11 = (d11.content || []).find(b => b.type === 'tool_use' && b.name === 'registrar_ficha');
      if (u11) return json({ ok: true, ficha: u11.input, cortada: d11.stop_reason === 'max_tokens' });
      msgs = [...msgs, { role: 'assistant', content: d11.content || [] }, { role: 'user', content: 'Registra los productos de la ficha llamando a la herramienta registrar_ficha.' }];
    }
    return json({ error: 'No se pudo leer la ficha' }, 502);
  }
  if (body.modo === 'precio_mercado') {
    const docs = Array.isArray(body.documentos) ? body.documentos : [], texto = String(body.texto || '').trim().slice(0, 20000);
    if (!texto && !docs.length) return json({ error: 'Sube la foto o el PDF, o pega el texto' }, 400);
    if (docs.length > 4) return json({ error: 'Sube hasta 4 fotos o PDF' }, 400);
    let tot = 0; const cont = [];
    for (const du of docs) {
      const m = /^data:(application\/pdf|image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(du || '');
      if (!m) return json({ error: 'Formato no válido (PDF o imagen)' }, 400);
      tot += m[2].length * 0.75; if (tot > MAX_BYTES_TOTAL) return json({ error: 'Los archivos pesan demasiado' }, 413);
      cont.push(m[1] === 'application/pdf' ? { type: 'document', source: { type: 'base64', media_type: m[1], data: m[2] } } : { type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } });
    }
    const prod = String(body.producto || '').slice(0, 80), unis = (Array.isArray(body.unidades) ? body.unidades : []).map(x => String(x).slice(0, 10)).slice(0, 6);
    cont.push({ type: 'text', text: PROMPT_PRECIO_MER + '\n\nProducto: ' + (prod || 'sin dato') + (body.cai ? ' (costo alternativo de importación, CAI, del maíz argentino)' : '') + '\nUnidades permitidas: ' + (unis.join(', ') || 'qq, kg, t') + '\nHoy: ' + String(body.hoy || '').slice(0, 10) + (texto ? '\n\nTexto:\n' + texto : '') });
    let msgs = [{ role: 'user', content: cont }];
    for (let intento = 0; intento < 2; intento++) {
      let r10;
      try {
        r10 = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
          body: JSON.stringify({ model: MODELO, max_tokens: 8000, thinking: { type: 'between_tools' }, tools: [HERRAMIENTA_PRECIO_MER], tool_choice: { type: 'auto' }, messages: msgs }) });
      } catch (e) { return json({ error: 'No se pudo contactar el servicio de IA' }, 502); }
      if (!r10.ok) { let d = ''; try { const e = await r10.json(); d = (e && e.error && e.error.message) ? ': ' + e.error.message : ''; } catch (e) {} return json({ error: 'El servicio de IA respondió con error (' + r10.status + ')' + d }, 502); }
      const d10 = await r10.json(), u10 = (d10.content || []).find(b => b.type === 'tool_use' && b.name === 'registrar_precios');
      if (u10) return json({ ok: true, lectura: u10.input });
      msgs = [...msgs, { role: 'assistant', content: d10.content || [] }, { role: 'user', content: 'Registra los precios llamando a la herramienta registrar_precios.' }];
    }
    return json({ error: 'No se pudo leer el documento' }, 502);
  }
  if (body.modo === 'equivalencias') {
    const items = (Array.isArray(body.items) ? body.items : []).slice(0, 60).map(x => ({ item_id: String((x && x.id) || '').slice(0, 20), nombre: String((x && x.nombre) || '').slice(0, 120), ingrediente_activo: String((x && x.ia) || '').slice(0, 120), unidad: String((x && x.unidad) || '').slice(0, 20) })).filter(x => x.item_id);
    const ofertas = (Array.isArray(body.ofertas) ? body.ofertas : []).slice(0, 120).map(x => ({ clave: String((x && x.clave) || '').slice(0, 60), item_id: String((x && x.item_id) || '').slice(0, 20), ofrecido: String((x && x.ofrecido) || '').slice(0, 160), proveedor: String((x && x.proveedor) || '').slice(0, 80), envase: String((x && x.envase) || '').slice(0, 60) })).filter(x => x.clave && x.ofrecido);
    if (!items.length || !ofertas.length) return json({ error: 'No hay productos ofrecidos para revisar' }, 400);
    let msgs = [{ role: 'user', content: PROMPT_EQUIV + '\n\nProductos pedidos (JSON):\n' + JSON.stringify(items) + '\n\nOfertas con otro nombre (JSON):\n' + JSON.stringify(ofertas) }];
    for (let intento = 0; intento < 2; intento++) {
      let r9;
      try {
        r9 = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
          body: JSON.stringify({ model: MODELO, max_tokens: 14000, thinking: { type: 'between_tools' }, tools: [HERRAMIENTA_EQUIV], tool_choice: { type: 'auto' }, messages: msgs }) });
      } catch (e) { return json({ error: 'No se pudo contactar el servicio de IA' }, 502); }
      if (!r9.ok) { let d = ''; try { const e = await r9.json(); d = (e && e.error && e.error.message) ? ': ' + e.error.message : ''; } catch (e) {} return json({ error: 'El servicio de IA respondió con error (' + r9.status + ')' + d }, 502); }
      const d9 = await r9.json(), u9 = (d9.content || []).find(b => b.type === 'tool_use' && b.name === 'revisar_equivalencias');
      if (u9) return json({ ok: true, equivalencias: u9.input });
      msgs = [...msgs, { role: 'assistant', content: d9.content || [] }, { role: 'user', content: 'Registra el resultado llamando a la herramienta revisar_equivalencias.' }];
    }
    return json({ error: 'No se pudieron revisar las equivalencias' }, 502);
  }
  if (body.modo === 'ingredientes') {
    const prods = (Array.isArray(body.productos) ? body.productos : []).map(x => String((x && x.nombre) || '').trim().slice(0, 120)).filter(Boolean).slice(0, 8);
    if (!prods.length) return json({ error: 'Faltan los nombres de los productos' }, 400);
    const texto = PROMPT_ING + '\n\nProveedor del documento: ' + (String(body.proveedor || '').trim().slice(0, 120) || 'sin dato') + '\nProductos:\n' + prods.map((n, i) => `${i + 1}. ${n}`).join('\n');
    let r = await llamarIngredientes(env, texto, !body.sinWeb);
    // Si la búsqueda en internet no está habilitada en la cuenta de IA, responde con lo que sabe
    if (!r.ok && r.status >= 400 && r.status < 500 && r.status !== 401 && r.status !== 429) r = await llamarIngredientes(env, texto, false);
    if (!r.ok) return json({ error: 'No se pudo buscar el ingrediente activo' + (r.error ? ': ' + r.error : '') }, 502);
    return json({ ok: true, productos: r.productos, web: r.web });
  }
  if (body.modo === 'electricidad') {
    const docs = body.documentos;
    if (!Array.isArray(docs) || !docs.length || docs.length > 3) return json({ error: 'Envía entre 1 y 3 archivos' }, 400);
    let tot = 0; const cont = [];
    for (const du of docs) {
      const m = /^data:(application\/pdf|image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(du || '');
      if (!m) return json({ error: 'Formato no válido (PDF o imagen)' }, 400);
      tot += m[2].length * 0.75; if (tot > MAX_BYTES_TOTAL) return json({ error: 'Los archivos pesan demasiado' }, 413);
      cont.push(m[1] === 'application/pdf' ? { type: 'document', source: { type: 'base64', media_type: m[1], data: m[2] } } : { type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } });
    }
    cont.push({ type: 'text', text: PROMPT_ELECTRICA });
    let r3;
    try {
      r3 = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: MODELO, max_tokens: 6000, thinking: { type: 'between_tools' }, tools: [HERRAMIENTA_ELECTRICA], tool_choice: { type: 'auto' }, messages: [{ role: 'user', content: cont }] }) });
    } catch (e) { return json({ error: 'No se pudo contactar el servicio de IA' }, 502); }
    if (!r3.ok) { let d = ''; try { const e = await r3.json(); d = (e && e.error && e.error.message) ? ': ' + e.error.message : ''; } catch (e) {} return json({ error: 'El servicio de IA respondió con error (' + r3.status + ')' + d }, 502); }
    const d3 = await r3.json(), u3 = (d3.content || []).find(b => b.type === 'tool_use' && b.name === 'registrar_factura_electrica');
    if (u3) return json({ ok: true, factura: u3.input });
    return json({ error: 'No se pudo leer la factura' }, 502);
  }
  if (body.modo === 'medidor') {
    const docs = body.documentos;
    if (!Array.isArray(docs) || !docs.length || docs.length > 8) return json({ error: 'Envía entre 1 y 8 fotos' }, 400);
    let tot = 0; const cont = [];
    for (const du of docs) {
      const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(du || '');
      if (!m) return json({ error: 'Formato de imagen no válido' }, 400);
      tot += m[2].length * 0.75; if (tot > MAX_BYTES_TOTAL) return json({ error: 'Las fotos pesan demasiado' }, 413);
      cont.push({ type: 'text', text: 'Foto ' + (cont.filter(c => c.type === 'image').length + 1) + ':' });
      cont.push({ type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } });
    }
    const TIPOS = { obis: 'digital con códigos', digital: 'digital simple', rodillos: 'mecánico de rodillos', agujas: 'mecánico de relojes (agujas)' };
    const campos = (Array.isArray(body.campos) ? body.campos : ['activa']).filter(c => ['activa', 'reactiva', 'demanda'].includes(c));
    const ctx = [body.medidor ? 'N° de medidor esperado: ' + String(body.medidor).slice(0, 40) : '', body.modelo ? 'Marca/modelo registrado: ' + String(body.modelo).slice(0, 80) : '', TIPOS[body.tipo] ? 'Tipo de pantalla registrado: ' + TIPOS[body.tipo] : '',
      'Valores que se necesitan: ' + campos.map(c => ({ activa: 'energía activa (kWh)', reactiva: 'energía reactiva (kvarh)', demanda: 'demanda máxima (kW)' })[c]).join(', ') + '. Si ves otros, regístralos igual en valores.'].filter(Boolean).join('\n');
    cont.push({ type: 'text', text: PROMPT_MEDIDOR + '\n\n' + ctx });
    let r4;
    try {
      r4 = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: MODELO, max_tokens: 4000, thinking: { type: 'between_tools' }, tools: [HERRAMIENTA_MEDIDOR], tool_choice: { type: 'auto' }, messages: [{ role: 'user', content: cont }] }) });
    } catch (e) { return json({ error: 'No se pudo contactar el servicio de IA' }, 502); }
    if (!r4.ok) { let d = ''; try { const e = await r4.json(); d = (e && e.error && e.error.message) ? ': ' + e.error.message : ''; } catch (e) {} return json({ error: 'El servicio de IA respondió con error (' + r4.status + ')' + d }, 502); }
    const d4 = await r4.json(), u4 = (d4.content || []).find(b => b.type === 'tool_use' && b.name === 'registrar_lectura_medidor');
    if (u4) return json({ ok: true, lectura: u4.input });
    return json({ error: 'No se pudo leer el medidor' }, 502);
  }
  if (body.modo === 'horas_extra') {
    const docs = body.documentos;
    if (!Array.isArray(docs) || !docs.length || docs.length > 4) return json({ error: 'Envía entre 1 y 4 fotos o PDF' }, 400);
    let tot = 0; const cont = [];
    for (const du of docs) {
      const m = /^data:(application\/pdf|image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(du || '');
      if (!m) return json({ error: 'Formato no válido (PDF o imagen)' }, 400);
      tot += m[2].length * 0.75; if (tot > MAX_BYTES_TOTAL) return json({ error: 'Los archivos pesan demasiado' }, 413);
      cont.push(m[1] === 'application/pdf' ? { type: 'document', source: { type: 'base64', media_type: m[1], data: m[2] } } : { type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } });
    }
    const ctx = body.semana ? '\n\nSemana esperada: lunes ' + String(body.semana).slice(0, 10) + '.' : '';
    cont.push({ type: 'text', text: PROMPT_HEXTRA + ctx });
    let r5;
    try {
      r5 = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: MODELO, max_tokens: 8000, thinking: { type: 'between_tools' }, tools: [HERRAMIENTA_HEXTRA], tool_choice: { type: 'auto' }, messages: [{ role: 'user', content: cont }] }) });
    } catch (e) { return json({ error: 'No se pudo contactar el servicio de IA' }, 502); }
    if (!r5.ok) { let d = ''; try { const e = await r5.json(); d = (e && e.error && e.error.message) ? ': ' + e.error.message : ''; } catch (e) {} return json({ error: 'El servicio de IA respondió con error (' + r5.status + ')' + d }, 502); }
    const d5 = await r5.json(), u5 = (d5.content || []).find(b => b.type === 'tool_use' && b.name === 'registrar_planilla_horas_extra');
    if (u5) return json({ ok: true, planilla: u5.input });
    return json({ error: 'No se pudo leer la planilla de horas extra' }, 502);
  }
  if (body.modo === 'remuneraciones') {
    const docs = body.documentos;
    if (!Array.isArray(docs) || !docs.length || docs.length > 2) return json({ error: 'Envía 1 o 2 archivos' }, 400);
    let tot = 0; const cont = [];
    for (const du of docs) {
      const m = /^data:(application\/pdf|image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(du || '');
      if (!m) return json({ error: 'Formato no válido (PDF o imagen)' }, 400);
      tot += m[2].length * 0.75; if (tot > MAX_BYTES_TOTAL) return json({ error: 'Los archivos pesan demasiado' }, 413);
      cont.push(m[1] === 'application/pdf' ? { type: 'document', source: { type: 'base64', media_type: m[1], data: m[2] } } : { type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } });
    }
    cont.push({ type: 'text', text: PROMPT_SUELDOS });
    let r2;
    try {
      r2 = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: MODELO, max_tokens: 8000, thinking: { type: 'between_tools' }, tools: [HERRAMIENTA_SUELDOS], tool_choice: { type: 'auto' }, messages: [{ role: 'user', content: cont }] }) });
    } catch (e) { return json({ error: 'No se pudo contactar el servicio de IA' }, 502); }
    if (!r2.ok) { let d = ''; try { const e = await r2.json(); d = (e && e.error && e.error.message) ? ': ' + e.error.message : ''; } catch (e) {} return json({ error: 'El servicio de IA respondió con error (' + r2.status + ')' + d }, 502); }
    const d2 = await r2.json(), u2 = (d2.content || []).find(b => b.type === 'tool_use' && b.name === 'registrar_remuneraciones');
    if (u2) return json({ ok: true, remuneraciones: u2.input });
    return json({ error: 'No se pudo leer la planilla' }, 502);
  }
  if (!Array.isArray(imagenes) || !imagenes.length || imagenes.length > 3) return json({ error: 'Envía entre 1 y 3 fotos' }, 400);
  let total = 0;
  const contenido = [];
  for (const dataUrl of imagenes) {
    const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
    if (!m) return json({ error: 'Formato de imagen no válido' }, 400);
    total += m[2].length * 0.75;
    if (total > MAX_BYTES_TOTAL) return json({ error: 'Las fotos pesan demasiado' }, 413);
    contenido.push({ type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } });
  }
  contenido.push({ type: 'text', text: PROMPT });
  let resp;
  try {
    resp = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: MODELO, max_tokens: 6000, thinking: { type: 'between_tools' }, tools: [HERRAMIENTA], tool_choice: { type: 'auto' }, messages: [{ role: 'user', content: contenido }] }),
    });
  } catch (e) { return json({ error: 'No se pudo contactar el servicio de IA' }, 502); }
  if (!resp.ok) {
    let detalle = '';
    try { const e = await resp.json(); detalle = (e && e.error && e.error.message) ? ': ' + e.error.message : ''; } catch (e) {}
    return json({ error: 'El servicio de IA respondió con error (' + resp.status + ')' + detalle }, 502);
  }
  const data = await resp.json();
  const uso = (data.content || []).find(b => b.type === 'tool_use' && b.name === 'registrar_documento');
  if (uso) return json({ ok: true, documento: uso.input });
  // Respaldo: si el modelo respondió con texto en vez de usar la herramienta, intenta extraer el JSON.
  const texto = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n');
  const m = texto.match(/\{[\s\S]*\}/);
  if (m) { try { const doc = JSON.parse(m[0]); if (doc && Array.isArray(doc.items)) return json({ ok: true, documento: doc }); } catch (e) {} }
  return json({ error: 'No se pudo leer el documento' }, 502);
}
