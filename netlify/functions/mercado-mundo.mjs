// Netlify Background Function (v2): /api/mercado-mundo — "Mercados": perspectiva mundial de cada producto.
// La IA (Claude, con búsqueda en internet) revisa noticias y datos recientes en una lista acotada de fuentes del producto
// y entrega un panorama estructurado: perspectiva para el precio, factores al alza o a la baja con fecha y fuente,
// precios de referencia y qué vigilar. Productos: avellana, trigo candeal, maíz, arveja y poroto para congelado, cerezas.
// Corre en segundo plano (hasta 15 min): responde 202 al tiro y deja el resultado en Firestore (proyecto inventario,
// flujo_caja/_avellana_mundo para la avellana y flujo_caja/_mercado_<producto> para el resto), que la app escucha.
// "cola": para actualizar varios productos, al terminar uno se llama a sí misma con el siguiente (uno tras otro, para no
// chocar con los límites de la cuenta de IA).
// modo "estimar": sin búsqueda en internet, la IA da solo los precios estimados por plazo con la última revisión y los
// indicadores de la app (bolsa, fórmula, precio publicado); se guardan en ultimo.estimaciones. Cuesta centavos.
// Variables de entorno (Netlify): ANTHROPIC_API_KEY (la misma de la lectura de documentos), ADMIN_PIN opcional.
// Seguridad: solo busca si el PIN existe en config/pines (proyecto combustible) o es ADMIN_PIN.

export const config = { path: ['/api/mercado-mundo', '/api/avellana-mundo'], background: true };

const MODELO = 'claude-sonnet-5-5';
const PINES_URL = 'https://firestore.googleapis.com/v1/projects/combustible-los-maitenes/databases/(default)/documents/config/pines?key=AIzaSyAVsios3N97MQVPJLC94qEOXGJNmKzK9RI';
const DOCS_URL = 'https://firestore.googleapis.com/v1/projects/inventario-los-maitenes-aa79c/databases/(default)/documents/flujo_caja/';
const KEY_INV = 'AIzaSyCNp1RaGDdZfc63jZ4hxXUjUwr9xRZxMsw';
const MAX_BUSQUEDAS = 15, MAX_VUELTAS = 8;

// ─────────────── Productos ───────────────
// fuentes: dominios por defecto (en la app se pueden cambiar; lista vacía = toda la web). ODEPA no va: su sitio no
// permite acceso automatizado. Reuters tampoco: bloquea al buscador de la IA. Si otro sitio de la lista está bloqueado
// para la IA, se saca solo y se vuelve a intentar (queda anotado en "excluidas").
const CL = ['redagricola.com', 'df.cl', 'portalfruticola.com', 'simfruit.cl', 'freshfruitportal.com'];
const GRANOS = ['usda.gov', 'fas.usda.gov', 'ers.usda.gov', 'igc.int', 'amis-outlook.org', 'fao.org', 'world-grain.com', 'farmdoc.illinois.edu', 'dtnpf.com', 'barchart.com', 'agriculture.com',
  'bcr.com.ar', 'bolsadecereales.com', 'infocampo.com.ar', 'agrositio.com.ar', 'cotrisa.cl', 'mundoagro.cl', 'redagricola.com', 'df.cl'];
const FERTI = ['dtnpf.com', 'farmdoc.illinois.edu', 'worldbank.org', 'fertilizer.org', 'argusmedia.com', 'crugroup.com', 'profercy.com', 'fertilizerdaily.com', 'world-grain.com', 'agweb.com', 'agriculture.com',
  'infocampo.com.ar', 'agrositio.com.ar', 'bcr.com.ar', 'redagricola.com', 'mundoagro.cl', 'df.cl'];
const ENERGIA_CL = ['cne.cl', 'energia.gob.cl', 'sec.cl', 'coordinador.cl', 'revistaei.cl', 'df.cl', 'latercera.com', 'biobiochile.cl', 'emol.com', 'cooperativa.cl', 'elmostrador.cl'];
const CONGELADOS = ['chilealimentos.com', 'freshplaza.com', 'fruitnet.com', 'foodnavigator.com', 'quickfrozenfoods.com', 'thepacker.com', 'vegetablegrowersnews.com', 'nass.usda.gov', 'ers.usda.gov', 'fas.usda.gov', 'tridge.com', 'agraria.pe', ...CL];
export const PRODUCTOS = {
  avellana: {
    estimar: 'el precio Agrichile de la avellana Giffoni en cáscara para la cosecha de marzo (45% × 1,16 del KİB sep–feb), en US$/kg',
    nombre: 'Avellana', doc: '_avellana_mundo',
    temas: ['Turquía: cosecha', 'Turquía: precios y TMO', 'Turquía: exportaciones y lira', 'Italia', 'Estados Unidos', 'Georgia y Azerbaiyán', 'Chile y hemisferio sur', 'Demanda', 'Clima y próxima cosecha', 'Otro'],
    fuentes: ['kib.org.tr', 'tmo.gov.tr', 'giresuntb.org.tr', 'ordutb.org.tr', 'ekonomigazetesi.com', 'dunya.com', 'commodity-board.com', 'aa.com.tr', 'hurriyetdailynews.com', 'dailysabah.com',
      'nutfruit.org', 'fas.usda.gov', 'apps.fas.usda.gov', 'nass.usda.gov', 'oregonhazelnuts.org', 'expana.com', 'freshplaza.com', 'fruitnet.com', 'foodnavigator.com', 'confectionerynews.com',
      'ismeamercati.it', 'corriereortofrutticolo.it', 'bm.ge', 'georgiatoday.ge', 'report.az', 'azernews.az', 'freshfruitportal.com', 'portalfruticola.com', 'redagricola.com', 'simfruit.cl', 'chilenut.cl', 'df.cl'],
    situacion: `Vende su avellana en cáscara (cosecha de marzo) a Agrichile (Grupo Ferrero) con un contrato cuyo precio es el valor de las exportaciones de avellana sin cáscara de Turquía de septiembre a febrero (boletín KİB de marzo, US$/kg de pepa); Giffoni y TGL reciben 45% × 1,16 de esa referencia y las otras variedades 45% (Barcelona 40%).`,
    referencia: 'el precio KİB sep–feb y el precio de la cosecha chilena de marzo',
    tareas: `1. Turquía, cosecha: estimaciones oficiales y de los exportadores, calidad, existencias.
2. Turquía, precios: compra de TMO, bolsas de Giresun y Ordu (TL/kg con cáscara), pepa natural 11–13 y 13–15 mm FOB (€/kg o US$/kg).
3. Turquía, exportaciones y lira: volumen y valor de las exportaciones, tipo de cambio.
4. Italia (Piamonte, Lazio, Campania): cosecha y precios.
5. Estados Unidos (Oregón): cosecha y precio al productor.
6. Georgia y Azerbaiyán: cosecha y exportaciones.
7. Chile y hemisferio sur (Chile, Argentina, Australia): superficie, cosecha esperada, precios pagados por la industria.
8. Demanda: Ferrero y otros compradores, cacao y chocolate, consumo.
9. Clima y riesgos para la próxima cosecha turca (heladas de primavera, sequía), fletes y aranceles.`,
    ejemploPrecio: 'Ej: "Pepa natural 11–13 mm FOB Estambul", "Bolsa de Giresun (con cáscara)", "TMO Giresun".',
  },
  trigo: {
    estimar: 'el precio Carozzi del trigo candeal a la cosecha de enero–febrero, en $/qq (quintal de 100 kg)',
    internacion: 'el flete marítimo de granos del Golfo de EE.UU. a Chile, la prima FOB del trigo HRW sobre Kansas City y los costos de puerto (todo eso está dentro del ICI de ODEPA)',
    nombre: 'Trigo candeal', doc: '_mercado_trigo',
    temas: ['Precio internacional', 'Trigo duro (candeal)', 'Cosechas mundiales', 'Inventarios y demanda', 'Argentina', 'Chile', 'Dólar y fletes', 'Clima', 'Otro'],
    fuentes: [...GRANOS, 'grainscanada.gc.ca', 'statcan.gc.ca', 'ismeamercati.it', 'agronotizie.imagelinenetwork.com', 'agweb.com'],
    situacion: `Siembra trigo candeal (trigo duro, para pastas) que vende a Carozzi con una fórmula que parte del costo de internación a Chile del trigo HRW 11% del Golfo de EE.UU. (ICI de ODEPA, $/qq): depende del precio internacional del trigo HRW (futuros de Kansas City), los fletes y el dólar, con descuentos por guarda, costo financiero y riesgo de precio. También le sirve como referencia el mercado del trigo duro (Canadá, Italia, EE.UU., norte de África).`,
    referencia: 'el precio del trigo HRW (y por lo tanto el ICI y el precio Carozzi) a la cosecha chilena de enero–febrero',
    tareas: `1. Precio internacional: futuros del trigo HRW de Kansas City y SRW de Chicago, tendencia de las últimas semanas.
2. Trigo duro (candeal): precios y cosecha en Canadá, Italia, EE.UU. y norte de África.
3. Cosechas mundiales: informes USDA (WASDE) e IGC; EE.UU., Canadá, UE, Rusia, Ucrania, Australia.
4. Inventarios y demanda: stocks finales, compras de China y del norte de África, exportaciones rusas.
5. Argentina: cosecha de trigo y precios (Bolsa de Comercio de Rosario, Bolsa de Cereales).
6. Chile: siembra y cosecha esperada, importaciones, precios de los molinos (COTRISA).
7. Dólar y fletes: tipo de cambio en Chile, fletes marítimos de granos.
8. Clima: La Niña o El Niño, sequías y heladas en las zonas productoras.`,
    ejemploPrecio: 'Ej: "Futuro trigo HRW Kansas City (marzo)", "Trigo duro Canadá CWAD", "Precio molinos Chile (COTRISA)".',
  },
  maiz: {
    estimar: 'el precio del maíz grano en Chile a la cosecha de abril–mayo, en $/qq (quintal de 100 kg)',
    internacion: 'el flete de granos a Chile (marítimo desde Argentina, Paraguay o el Golfo de EE.UU., o por camión desde Argentina), el precio FOB del maíz argentino (Up River) y del Golfo comparado con Chicago, y los costos de puerto (todo eso está dentro del costo alternativo de importación, CAI, de ODEPA)',
    nombre: 'Maíz', doc: '_mercado_maiz',
    temas: ['Precio internacional', 'Estados Unidos', 'Brasil', 'Argentina', 'Inventarios y demanda', 'Chile', 'Dólar y fletes', 'Clima', 'Otro'],
    fuentes: [...GRANOS, 'conab.gov.br', 'noticiasagricolas.com.br', 'canalrural.com.br'],
    situacion: 'Siembra maíz para grano. En Chile el precio del maíz sigue la paridad de importación: el precio internacional (futuros de Chicago), las primas de Argentina y Brasil, los fletes y el dólar.',
    referencia: 'el precio del maíz a la cosecha chilena de abril–mayo',
    tareas: `1. Precio internacional: futuros de maíz de Chicago (CBOT) y su tendencia.
2. Estados Unidos: cosecha, informes USDA (WASDE), exportaciones, etanol.
3. Brasil: safrinha y cosecha (CONAB), exportaciones.
4. Argentina: siembra, cosecha y precios (Bolsa de Comercio de Rosario, Bolsa de Cereales).
5. Inventarios y demanda: stocks mundiales, compras de China.
6. Chile: importaciones, precios de compra de la industria (COTRISA), superficie.
7. Dólar y fletes.
8. Clima: La Niña o El Niño, sequías en las zonas productoras.`,
    ejemploPrecio: 'Ej: "Futuro maíz Chicago (marzo)", "FOB Up River Argentina", "Precio compra maíz Chile".',
  },
  arveja: {
    estimar: 'el precio de contrato de la arveja para congelado de la próxima temporada en Chile, en $/kg',
    nombre: 'Arveja para congelado', doc: '_mercado_arveja',
    temas: ['Mercado de congelados', 'Europa', 'Estados Unidos', 'China y otros competidores', 'Chile: agroindustria', 'Costos y dólar', 'Clima', 'Otro'],
    fuentes: CONGELADOS,
    situacion: 'Siembra arveja verde para congelado con contrato con Alifrut (precio en pesos por kg, fijado cada temporada, con bonos de calidad). Le interesa saber si la demanda y los precios de las hortalizas congeladas en el mundo permiten mejores precios o más superficie en los próximos contratos.',
    referencia: 'el precio de los contratos de arveja para congelado de la próxima temporada en Chile',
    tareas: `1. Mercado mundial de hortalizas congeladas: demanda, precios, inventarios.
2. Europa (Bélgica, Reino Unido, Francia, Países Bajos): cosecha de arveja de industria y precios.
3. Estados Unidos: superficie y producción de arveja para proceso (USDA NASS), inventarios de congelados.
4. China, Perú, Nueva Zelanda y otros competidores: exportaciones y precios.
5. Chile: exportaciones de hortalizas congeladas (Chilealimentos), noticias de Alifrut y de otras agroindustrias, superficie contratada.
6. Costos y dólar: energía, mano de obra, tipo de cambio.
7. Clima en las zonas productoras.`,
    ejemploPrecio: 'Ej: "Arveja congelada Europa (€/t)", "Exportación Chile arveja congelada (US$ FOB/kg)".',
  },
  poroto: {
    estimar: 'el precio de contrato del poroto verde para congelado de la próxima temporada en Chile, en $/kg',
    nombre: 'Poroto para congelado', doc: '_mercado_poroto',
    temas: ['Mercado de congelados', 'Europa', 'Estados Unidos', 'China y otros competidores', 'Chile: agroindustria', 'Costos y dólar', 'Clima', 'Otro'],
    fuentes: CONGELADOS,
    situacion: 'Evalúa sembrar poroto verde (poroto para congelado) con contrato con la agroindustria (Alifrut u otra). Le interesa saber cómo están la demanda y los precios del poroto verde congelado en el mundo y en Chile.',
    referencia: 'el precio de los contratos de poroto verde para congelado de la próxima temporada en Chile',
    tareas: `1. Mercado mundial de hortalizas congeladas y del poroto verde congelado (green beans): demanda, precios, inventarios.
2. Europa: producción de poroto verde de industria y precios.
3. Estados Unidos: producción de poroto verde para proceso (USDA NASS), inventarios.
4. China, Marruecos, Egipto, Perú y otros competidores: exportaciones y precios.
5. Chile: exportaciones de hortalizas congeladas (Chilealimentos), agroindustrias que contratan poroto, superficie.
6. Costos y dólar.
7. Clima en las zonas productoras.`,
    ejemploPrecio: 'Ej: "Poroto verde congelado Europa (€/t)", "Exportación Chile poroto congelado (US$ FOB/kg)".',
  },
  cerezas: {
    estimar: 'el retorno al productor de las cerezas Lapins de la temporada en curso, en US$/kg',
    nombre: 'Cerezas', doc: '_mercado_cerezas',
    temas: ['Temporada chilena', 'Precios en China', 'Año Nuevo Chino y envíos', 'Competencia', 'Demanda y economía china', 'Clima en Chile', 'Fletes, logística y dólar', 'Otros mercados', 'Otro'],
    fuentes: ['frutasdechile.cl', 'asoex.cl', 'iqonsulting.com', 'portalfruticola.com', 'simfruit.cl', 'freshfruitportal.com', 'fruitnet.com', 'freshplaza.com', 'redagricola.com', 'df.cl', 'agraria.pe', 'producereport.com', 'hortidaily.com', 'thepacker.com'],
    situacion: 'Produce cerezas en Chile (Ñuble, variedad Lapins, cosecha de diciembre–enero) que se exportan sobre todo a China; el retorno al productor depende del precio por caja en China, el volumen total de Chile, la fecha del Año Nuevo Chino, la calidad (lluvias), los fletes y el dólar.',
    referencia: 'el retorno al productor de la temporada de cerezas chilena en curso y la próxima',
    tareas: `1. Temporada chilena: estimación de volumen (Comité de Cerezas de Frutas de Chile, iQonsulting), envíos semana a semana, calidad.
2. Precios en China: mercados mayoristas (Guangzhou, Shanghái), precio por caja de 5 kg según calibre, comparación con la temporada anterior.
3. Año Nuevo Chino: fecha, ritmo de los envíos marítimos y aéreos antes de esa fecha.
4. Competencia: Perú, Argentina, Nueva Zelanda, Australia, cerezas de invernadero en China.
5. Demanda y economía china: consumo, precios de otras frutas, situación económica.
6. Clima en Chile: lluvias en cosecha, heladas, calor.
7. Fletes, logística y dólar: navieras, tiempos de tránsito, tipo de cambio.
8. Otros mercados: EE.UU., Corea, India, Europa.`,
    ejemploPrecio: 'Ej: "Caja 5 kg Lapins JJ en Guangzhou (RMB)", "Retorno productor Chile (US$/kg)".',
  },
  achicoria: {
    estimar: 'el precio de contrato de la achicoria de la próxima temporada en Chile, en $/t de raíz limpia',
    nombre: 'Achicoria (industria)', doc: '_mercado_achicoria',
    temas: ['Inulina y fibras: demanda', 'Empresas (Beneo-Orafti y otras)', 'Europa: producción de raíz', 'Chile: producción y contratos', 'Azúcar y endulzantes', 'Costos y dólar', 'Clima', 'Otro'],
    fuentes: ['beneo.com', 'suedzucker.de', 'cosucra.com', 'sensus.nl', 'foodnavigator.com', 'nutraingredients.com', 'foodingredientsfirst.com', 'bakeryandsnacks.com', 'vilt.be', 'boerderij.nl', 'agriculture.gouv.fr', ...CL],
    situacion: 'Siembra achicoria industrial con contrato con Orafti (Beneo, grupo Südzucker; planta en Pemuco, Chile): precio por tonelada de raíz limpia fijado cada temporada. Temporada 2026-27 (contrato del 08-09-2026): precio base $68.750/t más IVA; bono de sustentabilidad $4.250/t que el contrato declara excepcional y sin derecho para futuras temporadas; bono de cosecha temprana (entregas del 1-mar al 15-abr-2027, de 49,39% a 0,65% del precio base) solo para esa temporada. Le interesa la demanda mundial de inulina y oligofructosa (fibra prebiótica), los planes de Beneo-Orafti (capacidad, superficie que contratará en Chile) y el mercado europeo de la raíz de achicoria.',
    referencia: 'el precio y la superficie de los contratos de achicoria de la próxima temporada en Chile',
    tareas: `1. Demanda de inulina, oligofructosa y fibras prebióticas: crecimiento del mercado, nuevos usos, precios.
2. Empresas: Beneo-Orafti (resultados de Südzucker, inversiones, capacidad en Bélgica y Chile), Cosucra, Sensus y otras.
3. Europa (Bélgica, Países Bajos, Francia): superficie y producción de raíz de achicoria, precios al agricultor.
4. Chile: superficie contratada, rendimientos, noticias de la planta de Pemuco.
5. Azúcar y endulzantes: precios del azúcar y de alternativas que compiten o acompañan a la inulina.
6. Costos y dólar: energía, fertilizantes, tipo de cambio.
7. Clima en las zonas productoras.`,
    ejemploPrecio: 'Ej: "Precio raíz de achicoria Bélgica (€/t)", "Contrato Orafti Chile ($/t)".',
  },
  nitrogeno: {
    estimar: 'el precio de la urea en Chile en los próximos 3 meses, en US$/t (y en $/t si puedes)',
    nombre: 'Fertilizante: nitrógeno (N)', doc: '_mercado_nitrogeno', insumo: true,
    temas: ['Urea y nitrogenados: precios', 'Gas natural y amoníaco', 'China e India', 'Rusia, Medio Oriente y oferta', 'Chile: precios y abastecimiento', 'Dólar y fletes', 'Otro'],
    fuentes: [...FERTI, 'yara.com', 'sqm.com', 'cfindustries.com'],
    situacion: 'Compra fertilizantes nitrogenados (urea, nitrato de amonio, salitre, UAN y mezclas) para trigo, maíz, canola, avellano y otros cultivos en Chile; los compra a distribuidores que importan. Le interesa saber si conviene comprar antes o esperar.',
    referencia: 'el precio que pagará en Chile por la urea y otros nitrogenados en los próximos meses',
    tareas: `1. Precios internacionales de la urea (Medio Oriente, Egipto, Brasil, NOLA en EE.UU.), nitrato de amonio y UAN, y su tendencia.
2. Gas natural (TTF Europa, Henry Hub) y amoníaco: costos de producción.
3. China (restricciones a la exportación de urea) e India (licitaciones de compra).
4. Rusia, Medio Oriente y otros: oferta, sanciones, plantas detenidas o nuevas.
5. Chile: precios al agricultor, abastecimiento, importaciones (SQM, Yara y distribuidores).
6. Dólar y fletes marítimos.`,
    ejemploPrecio: 'Ej: "Urea granular FOB Medio Oriente (US$/t)", "Urea NOLA (US$/t)", "Urea en Chile ($/saco o $/t)".',
  },
  fosforo: {
    estimar: 'el precio del superfosfato triple o del DAP en Chile en los próximos 3 meses, en US$/t',
    nombre: 'Fertilizante: fósforo (P)', doc: '_mercado_fosforo', insumo: true,
    temas: ['DAP, MAP y superfosfato: precios', 'Roca fosfórica, azufre y amoníaco', 'China e India', 'Marruecos y otros productores', 'Chile: precios y abastecimiento', 'Dólar y fletes', 'Otro'],
    fuentes: [...FERTI, 'ocpgroup.ma', 'mosaicco.com'],
    situacion: 'Compra fertilizantes fosfatados (superfosfato triple, fosfato diamónico DAP, fosfato monoamónico MAP y mezclas) para la siembra de sus cultivos en Chile, a distribuidores que importan. Le interesa saber si conviene comprar antes o esperar.',
    referencia: 'el precio que pagará en Chile por el superfosfato triple, DAP y MAP en los próximos meses',
    tareas: `1. Precios internacionales del DAP, MAP y superfosfato triple (Marruecos, EE.UU., Brasil, China) y su tendencia.
2. Roca fosfórica, azufre y amoníaco: costos de producción.
3. China (cuotas de exportación) e India (compras y subsidios).
4. Marruecos (OCP), Arabia Saudita (Ma'aden), Rusia y EE.UU. (Mosaic): oferta.
5. Chile: precios al agricultor y abastecimiento.
6. Dólar y fletes marítimos.`,
    ejemploPrecio: 'Ej: "DAP FOB Marruecos (US$/t)", "MAP Brasil CFR (US$/t)", "Superfosfato triple en Chile ($/t)".',
  },
  potasio: {
    estimar: 'el precio del muriato de potasio en Chile en los próximos 3 meses, en US$/t',
    nombre: 'Fertilizante: potasio (K)', doc: '_mercado_potasio', insumo: true,
    temas: ['Muriato y sulfato de potasio: precios', 'Canadá, Rusia y Bielorrusia', 'China e India: contratos', 'Chile: SQM y abastecimiento', 'Dólar y fletes', 'Otro'],
    fuentes: [...FERTI, 'nutrien.com', 'sqm.com', 'canpotex.com', 'kpluss.com'],
    situacion: 'Compra fertilizantes potásicos (muriato de potasio, sulfato de potasio, nitrato de potasio y mezclas) para sus cultivos y el huerto de avellanos en Chile. Chile produce potasio (SQM en el salar de Atacama). Le interesa saber si conviene comprar antes o esperar.',
    referencia: 'el precio que pagará en Chile por el muriato de potasio y otros potásicos en los próximos meses',
    tareas: `1. Precios internacionales del muriato de potasio (MOP) y del sulfato de potasio (SOP), Brasil CFR, Sudeste Asiático, EE.UU., y su tendencia.
2. Canadá (Nutrien, Canpotex), Rusia y Bielorrusia (Uralkali, Belaruskali, sanciones): oferta.
3. China e India: contratos anuales de compra y su precio.
4. Chile: SQM, nitrato de potasio, precios al agricultor y abastecimiento.
5. Dólar y fletes marítimos.`,
    ejemploPrecio: 'Ej: "Muriato de potasio Brasil CFR (US$/t)", "Contrato China MOP (US$/t)", "Muriato en Chile ($/t)".',
  },
  electricidad: {
    estimar: 'la tarifa de energía para un cliente regulado agrícola en Ñuble en los próximos 6 meses, en $/kWh',
    nombre: 'Energía eléctrica', doc: '_mercado_electricidad', insumo: true,
    temas: ['Tarifas reguladas', 'Costo marginal y generación', 'Hidrología y clima', 'Combustibles para generar', 'Política y subsidios', 'Cooperativas y distribución (Copelec)', 'Otro'],
    fuentes: [...ENERGIA_CL, 'copelec.cl', 'acera.cl', 'generadoras.cl', 'acenor.cl'],
    situacion: 'Paga electricidad como cliente regulado de la cooperativa Copelec (Ñuble) para el riego (bombas y pivotes) y las instalaciones del campo. Le interesa cómo van a cambiar las tarifas eléctricas reguladas en Chile y el costo de la energía en las horas de punta.',
    referencia: 'la tarifa eléctrica que pagará en los próximos meses como cliente regulado agrícola en Ñuble',
    tareas: `1. Tarifas reguladas: decretos de precio de nudo promedio y de distribución, alzas programadas (fin del congelamiento de tarifas), fechas de aplicación.
2. Costo marginal del sistema y generación: renovables, vertimiento, transmisión.
3. Hidrología y clima: lluvias, nieve, embalses.
4. Combustibles para generar: gas natural licuado, carbón, diésel.
5. Política y subsidios: subsidio eléctrico, cambios legales, compensaciones.
6. Cooperativas y distribución: noticias de Copelec y de las tarifas de distribución en Ñuble.`,
    ejemploPrecio: 'Ej: "Precio de nudo promedio ($/kWh)", "Costo marginal Charrúa ($/kWh o US$/MWh)", "Tarifa BT/AT ($/kWh)".',
  },
  diesel: {
    estimar: 'el precio del diésel en Chile en el próximo mes, en $/litro',
    internacion: 'la diferencia entre el diésel de la Costa del Golfo de EE.UU. y el precio de ENAP: fletes, márgenes, impuesto específico y el MEPCO',
    nombre: 'Diésel', doc: '_mercado_diesel', insumo: true,
    temas: ['Petróleo crudo', 'Diésel internacional', 'Chile: precio ENAP y MEPCO', 'Impuestos', 'OPEP+ y geopolítica', 'Dólar', 'Otro'],
    fuentes: ['enap.cl', 'cne.cl', 'energia.gob.cl', 'hacienda.cl', 'eia.gov', 'iea.org', 'opec.org', 'oilprice.com', 'df.cl', 'latercera.com', 'biobiochile.cl', 'emol.com', 'cooperativa.cl'],
    situacion: 'Compra petróleo diésel para los tractores, cosechadoras y camionetas del campo (estanque propio). En Chile el precio lo fija semanalmente ENAP según los precios internacionales, con el mecanismo de estabilización MEPCO y el impuesto específico. Le interesa saber si el diésel va a subir o bajar para decidir cuándo llenar el estanque.',
    referencia: 'el precio del diésel en Chile en las próximas semanas y meses',
    tareas: `1. Petróleo crudo: Brent y WTI, tendencia y pronósticos.
2. Diésel internacional: precio del diésel en la Costa del Golfo de EE.UU. (referencia para Chile), márgenes de refinación.
3. Chile: informe semanal de ENAP, cambios de precio del diésel, MEPCO y su parámetro.
4. Impuestos: impuesto específico al diésel, cambios legales, recuperación.
5. OPEP+ y geopolítica: cuotas de producción, conflictos, sanciones.
6. Dólar: tipo de cambio en Chile.`,
    ejemploPrecio: 'Ej: "Brent (US$/barril)", "Diésel Costa del Golfo (US$/galón)", "Diésel Chile ENAP ($/m³ o $/L)".',
  },
  semillas: {
    estimar: 'el precio de contrato de la multiplicación de canola híbrida de la próxima temporada, en US$/kg de semilla limpia',
    nombre: 'Semillas (canola, girasol y otras)', doc: '_mercado_semillas',
    temas: ['Chile: industria semillera', 'Empresas y contratos', 'Canola y raps', 'Girasol', 'Maíz y otras semillas', 'Precios de los granos', 'Hemisferio norte: stocks y clima', 'Regulación y comercio', 'Otro'],
    fuentes: ['anpros.cl', 'worldseed.org', 'euroseeds.eu', 'seedworld.com', 'european-seed.com', 'agropages.com', 'canolacouncil.org', 'fas.usda.gov', 'usda.gov', 'igc.int', 'farmdoc.illinois.edu', 'bcr.com.ar', 'agriculture.com', 'mundoagro.cl', 'redagricola.com', 'df.cl'],
    situacion: 'Multiplica semillas con contrato para semilleras (Curimapu: canola o raps híbrido pagado en US$/kg de semilla limpia con anticipos; girasol pagado en US$/ha), producción de contraestación para empresas del hemisferio norte. Le interesa la demanda de multiplicación en Chile (superficie que contratan las empresas), precios y condiciones de los contratos, existencias de semilla en el hemisferio norte, precios de la canola y el girasol (que influyen en la demanda de semilla), regulación (OGM, SAG) y clima.',
    referencia: 'la superficie y los precios de los contratos de multiplicación de semillas de la próxima temporada en Chile',
    tareas: `1. Chile, industria semillera: exportaciones de semillas (ANPROS), superficie de multiplicación, tendencias.
2. Empresas y contratos: semilleras que contratan en Chile (Curimapu, Bayer, Corteva, KWS, Limagrain, Syngenta, etc.), planes y condiciones.
3. Canola y raps: precios (ICE canola, Matif colza), siembras y existencias de semilla en Canadá, Europa y Australia.
4. Girasol: precios, siembras y existencias en Europa del Este, Argentina, EE.UU.
5. Maíz y otras semillas: demanda de semilla híbrida, hortalizas.
6. Precios de los granos: canola, girasol, maíz, soya (influyen en cuánto se siembra el año siguiente).
7. Hemisferio norte: existencias de semilla, clima, siembras del próximo año.
8. Regulación y comercio: OGM, normas del SAG, aranceles.`,
    ejemploPrecio: 'Ej: "Futuro canola ICE (CAD/t)", "Colza Matif (€/t)", "Girasol Rosario (US$/t)".',
  },
};

// Solo las estimaciones por plazo, sin buscar en internet: con la última revisión y los indicadores de la app
function herramientaEstimar(P) {
  const e = herramienta(P).input_schema.properties.estimaciones;
  return { name: 'entregar_estimaciones', description: `Entrega los valores estimativos de ${P.estimar}.`,
    input_schema: { type: 'object', properties: { estimaciones: e, nota: { type: 'string', description: '1 o 2 frases: qué pesó más en la estimación y qué la haría cambiar.' } }, required: ['estimaciones'] } };
}
const promptEstimar = (P, hoy, contexto, previo) => `Eres analista de mercados agrícolas y trabajas para un productor chileno (Agrícola Los Maitenes, Bulnes, región de Ñuble). ${P.insumo ? 'Insumo que compra' : 'Producto'}: ${P.nombre}.
${P.situacion}

Hoy es ${hoy}. No vas a buscar en internet: usa solo lo que sigue.

Lo que ya tiene la app (fórmula del plan, bolsa, dólar, precios publicados):
${contexto || 'sin datos'}

Tu última revisión del mercado de este producto:
${previo}

Tarea: da valores estimativos de ${P.estimar}, uno por plazo: hoy, corto plazo (1 a 3 meses), en los meses de cosecha o entrega${P.insumo ? ' (en un insumo, cuando normalmente se compra)' : ''}, mediano plazo (6 a 12 meses) y largo plazo (1 a 2 años), cada uno con rango (min y max) y base. Combina los indicadores históricos (precios de años anteriores en la misma época), actuales y futuros (contratos en bolsa, si los hay) con lo que dice la revisión. Si la app trae la diferencia entre el precio en Chile y la bolsa (internación: origen, fletes, puerto), el costo alternativo de importación (CAI) o una fórmula de contrato, úsalos y di en la base si tu valor se aparta de lo que calcula la app y por qué. Si no hay datos suficientes para un plazo, igual da un rango amplio y dilo en la base. No inventes cifras de mercado que no estén arriba.
Escribe en español de Chile. Entrega el resultado con la herramienta entregar_estimaciones.`;

function herramienta(P) {
  return {
    name: 'entregar_panorama',
    description: `Entrega el panorama mundial de ${P.nombre.toLowerCase()}, con fuentes, para el productor chileno.`,
    input_schema: {
      type: 'object',
      properties: {
        resumen: { type: 'string', description: `3 a 6 frases en español de Chile: qué está pasando en el mundo y qué significa para ${P.referencia}.` },
        perspectiva: { type: 'string', enum: ['alza', 'baja', 'estable', 'incierta'], description: 'Hacia dónde apunta el precio de referencia en los próximos meses.' },
        estimaciones: {
          type: 'array', description: `Valores estimativos de ${P.estimar}, uno por plazo: hoy, corto (próximos 1 a 3 meses), cosecha (los meses de cosecha o entrega; en insumos, cuando normalmente se compra), mediano (6 a 12 meses) y largo (1 a 2 años, próxima temporada). Usa indicadores históricos, actuales y futuros (bolsas) y los que te da la app.`,
          items: {
            type: 'object',
            properties: {
              plazo: { type: 'string', enum: ['hoy', 'corto', 'cosecha', 'mediano', 'largo'] },
              cuando: { type: 'string', description: 'Mes o período concreto (ej. "dic-2026", "mar–abr 2027", "temporada 2027-28").' },
              valor: { type: 'number' }, min: { type: 'number' }, max: { type: 'number' },
              moneda: { type: 'string', description: '$, US$, €' }, unidad: { type: 'string', description: 'qq, kg, t, litro, kWh…' },
              base: { type: 'string', description: 'Cómo lo calculaste, en 1 frase (ej. (futuro de mayo + diferencia de internación) × dólar estimado).' },
            },
            required: ['plazo', 'valor', 'moneda', 'unidad'],
          },
        },
        ...(P.internacion ? { internacion: { type: 'object', description: `Revisa ${P.internacion}: ¿cambiaron en los últimos meses o desde la revisión anterior? Esa diferencia es la que la app suma a la bolsa para llegar al precio en Chile.`,
          properties: { cambio: { type: 'string', enum: ['sube', 'baja', 'igual', 'sin_dato'], description: 'sube = la diferencia entre el precio en Chile y la bolsa debería ser mayor que antes.' }, usd: { type: 'number', description: 'Cuánto cambió, aproximado, en US$ por tonelada (o por litro en el diésel); omitir si no se sabe.' }, detalle: { type: 'string', description: '1 o 2 frases con los datos y su fuente.' } }, required: ['cambio', 'detalle'] } } : {}),
        cambios: { type: 'string', description: 'Solo si hay revisión anterior: 2 a 4 frases sobre qué cambió desde esa revisión (datos nuevos, precios que subieron o bajaron, si cambia la perspectiva y por qué).' },
        confianza: { type: 'string', enum: ['alta', 'media', 'baja'] },
        factores: {
          type: 'array', description: 'Hechos concretos y recientes, uno por elemento, del más importante al menos importante (máximo 14).',
          items: {
            type: 'object',
            properties: {
              tema: { type: 'string', enum: P.temas },
              efecto: { type: 'string', enum: ['alza', 'baja', 'neutro'], description: P.insumo ? 'Efecto probable sobre el precio de este insumo (alza = más caro).' : 'Efecto probable sobre el precio para el productor.' },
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
          type: 'array', description: 'Precios de referencia encontrados.',
          items: {
            type: 'object',
            properties: {
              mercado: { type: 'string', description: P.ejemploPrecio },
              valor: { type: 'number' }, moneda: { type: 'string', description: 'US$, €, TL, RMB, $' }, unidad: { type: 'string', description: 'kg, ton, qq, bushel, caja 5 kg…' },
              usd_kg: { type: 'number', description: 'Equivalente aproximado en US$/kg si se puede calcular; omitir si no.' },
              fecha: { type: 'string' }, fuente: { type: 'string' }, url: { type: 'string' }, nota: { type: 'string' },
            },
            required: ['mercado', 'valor', 'moneda', 'unidad', 'fuente'],
          },
        },
        vigilar: { type: 'array', items: { type: 'string' }, description: 'Próximos hitos o datos a seguir, con fecha aproximada (máx. 6).' },
        sin_novedad: { type: 'array', items: { type: 'string', enum: P.temas }, description: 'Temas revisados sin novedades en el período.' },
      },
      required: ['resumen', 'perspectiva', 'confianza', 'factores'],
    },
  };
}

// Resumen de la revisión anterior, para que la IA diga qué cambió
function textoPrevio(u) {
  if (!u || !u.fecha) return '';
  const l = [`Fecha: ${u.fecha} · perspectiva: ${u.perspectiva} (confianza ${u.confianza})`, `Resumen: ${u.resumen || ''}`];
  (u.factores || []).slice(0, 10).forEach(f => l.push(`- [${f.efecto}] ${f.titulo}${f.detalle ? ': ' + f.detalle : ''} (${f.fuente || ''}${f.fecha ? ', ' + f.fecha : ''})`));
  (u.precios || []).slice(0, 8).forEach(x => l.push(`- Precio: ${x.mercado} = ${x.moneda} ${x.valor}/${x.unidad}${x.fecha ? ' (' + x.fecha + ')' : ''}`));
  return l.join('\n').slice(0, 3000);
}
const prompt = (P, hoy, dias, contexto, conLista, previo) => `Eres analista de mercados agrícolas y trabajas para un productor chileno (Agrícola Los Maitenes, Bulnes, región de Ñuble). ${P.insumo ? 'Insumo que compra' : 'Producto'}: ${P.nombre}.
${P.situacion}

Hoy es ${hoy}. Lo que ya tiene la app sobre este producto (úsalo para relacionar lo demás; no hace falta buscarlo de nuevo):
${contexto || 'sin datos'}

${previo ? `Revisión anterior de este mismo producto (la hiciste tú; úsala como antecedente y compara, pero vuelve a verificar los datos):
${previo}

` : ''}Tarea: busca en internet${conLista ? ', priorizando las fuentes permitidas,' : ''} noticias y datos publicados en los últimos ${dias} días que puedan mover ${P.referencia}. Revisa al menos un dato por tema:
${P.tareas}

Además, da valores estimativos de ${P.estimar} en el campo estimaciones, uno por plazo: hoy, corto plazo (1 a 3 meses), en los meses de cosecha o entrega, mediano plazo (6 a 12 meses) y largo plazo (1 a 2 años), cada uno con rango y base. Para eso combina indicadores históricos (precios de años anteriores en la misma época), actuales y futuros (contratos en bolsa, si los hay), y si la app ya calcula un precio con la fórmula del contrato o con la bolsa más la diferencia de internación (o el CAI de ODEPA), compáralo y di si coincides.

${P.internacion ? `La app calcula el precio en Chile como (bolsa + una diferencia fija en US$) × dólar. Revisa también ${P.internacion} y entrégalo en el campo internacion (si sube, baja o sigue igual esa diferencia).

` : ''}Reglas:
- Cada factor y cada precio con su fuente, su fecha y su enlace. No inventes cifras; si no encuentras algo, ponlo en sin_novedad.
- Prefiere datos de los últimos ${dias} días; si usas algo más antiguo, dilo en el detalle.
- Si conviertes monedas, di qué tipo de cambio usaste.
- ${P.insumo ? 'Indica para cada factor si empuja el precio de este insumo al alza (más caro), a la baja o es neutro, y en el resumen di si conviene comprar antes o esperar.' : 'Indica para cada factor si empuja el precio para el productor al alza, a la baja o es neutro.'}
- Escribe en español de Chile, claro y breve, para alguien que no es experto en mercados.${previo ? '\n- Como hay revisión anterior, llena el campo cambios: qué es nuevo, qué precios subieron o bajaron y si la perspectiva cambia y por qué.' : ''}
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
async function leerDoc(id) {
  try { const r = await fetch(`${DOCS_URL}${id}?key=${KEY_INV}`); if (!r.ok) return {}; const j = await r.json(); return Object.fromEntries(Object.entries(j.fields || {}).map(([k, v]) => [k, desdeValor(v)])); } catch (e) { return {}; }
}
async function guardar(id, datos) {
  const mask = Object.keys(datos).map(k => 'updateMask.fieldPaths=' + encodeURIComponent(k)).join('&');
  try {
    const r = await fetch(`${DOCS_URL}${id}?key=${KEY_INV}&${mask}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: Object.fromEntries(Object.entries(datos).map(([k, v]) => [k, aValor(v)])) }) });
    if (!r.ok) console.warn('mercado-mundo: Firestore', r.status, await r.text().catch(() => ''));
  } catch (e) { console.warn('mercado-mundo: Firestore', e.message); }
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
const PLAZOS = ['hoy', 'corto', 'cosecha', 'mediano', 'largo'];
function limpiarEstimaciones(l) {
  const n = v => v != null && v !== '' && isFinite(Number(v)) ? Number(v) : null;
  return (Array.isArray(l) ? l : []).filter(e => e && PLAZOS.includes(e.plazo) && n(e.valor) != null).slice(0, 8)
    .map(e => ({ plazo: e.plazo, cuando: txt(e.cuando, 40), valor: Number(e.valor), min: n(e.min), max: n(e.max), moneda: txt(e.moneda, 6), unidad: txt(e.unidad, 16), base: txt(e.base, 300) }))
    .sort((a, b) => PLAZOS.indexOf(a.plazo) - PLAZOS.indexOf(b.plazo));
}
export function limpiarPanorama(p, temas) {
  const en = (v, l, d) => l.includes(v) ? v : d;
  return {
    resumen: txt(p.resumen, 1500), cambios: txt(p.cambios, 900), estimaciones: limpiarEstimaciones(p.estimaciones), perspectiva: en(p.perspectiva, ['alza', 'baja', 'estable', 'incierta'], 'incierta'), confianza: en(p.confianza, ['alta', 'media', 'baja'], 'baja'),
    factores: (Array.isArray(p.factores) ? p.factores : []).slice(0, 16).map(f => ({ tema: en(f.tema, temas, 'Otro'), efecto: en(f.efecto, ['alza', 'baja', 'neutro'], 'neutro'), titulo: txt(f.titulo, 140), detalle: txt(f.detalle, 600), fecha: fecha(f.fecha), fuente: txt(f.fuente, 80), url: url(f.url) })).filter(f => f.titulo || f.detalle),
    precios: (Array.isArray(p.precios) ? p.precios : []).slice(0, 12).filter(x => isFinite(Number(x.valor)) && x.valor !== '' && x.valor != null).map(x => ({ mercado: txt(x.mercado, 120), valor: Number(x.valor), moneda: txt(x.moneda, 8), unidad: txt(x.unidad, 16), usd_kg: x.usd_kg != null && isFinite(Number(x.usd_kg)) ? Number(x.usd_kg) : null, fecha: fecha(x.fecha), fuente: txt(x.fuente, 80), url: url(x.url), nota: txt(x.nota, 200) })),
    vigilar: (Array.isArray(p.vigilar) ? p.vigilar : []).slice(0, 8).map(v => txt(v, 240)).filter(Boolean),
    sin_novedad: (Array.isArray(p.sin_novedad) ? p.sin_novedad : []).filter(t => temas.includes(t)),
  };
}

// ─────────────── IA con búsqueda en internet ───────────────
const espera = ms => new Promise(r => setTimeout(r, ms));
export async function buscarPanorama({ apiKey, P, hoy, dias, contexto, fuentes, previo }) {
  const web = { type: 'web_search_20250305', name: 'web_search', max_uses: MAX_BUSQUEDAS };
  if (fuentes.length) web.allowed_domains = fuentes.slice(); else web.blocked_domains = ['odepa.gob.cl'];
  const tool = herramienta(P);
  let messages = [{ role: 'user', content: prompt(P, hoy, dias, contexto, fuentes.length > 0, previo) }], busquedas = 0, tokIn = 0, tokOut = 0, reintentos = 0, esperas = 0;
  const excluidas = [];
  for (let vuelta = 0; vuelta < MAX_VUELTAS; vuelta++) {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: MODELO, max_tokens: 8000, thinking: { type: 'between_tools' }, tools: [web, tool], tool_choice: { type: 'auto' }, messages }),
    });
    if (!r.ok) {
      let d = ''; try { const e = await r.json(); d = (e && e.error && e.error.message) || ''; } catch (e) {}
      // Límite de la cuenta de IA o servicio saturado: espera y reintenta
      if ((r.status === 429 || r.status === 529 || r.status === 503) && esperas < 3) { esperas++; await espera(Math.min(90, Number(r.headers.get('retry-after')) || 30 * esperas) * 1000); vuelta--; continue; }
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
    if (uso) return { panorama: Object.assign(limpiarPanorama(uso.input || {}, P.temas), P.internacion && uso.input && uso.input.internacion && typeof uso.input.internacion === 'object' ? { internacion: { cambio: ['sube', 'baja', 'igual', 'sin_dato'].includes(uso.input.internacion.cambio) ? uso.input.internacion.cambio : 'sin_dato', usd: isFinite(Number(uso.input.internacion.usd)) && uso.input.internacion.usd !== null && uso.input.internacion.usd !== '' ? Number(uso.input.internacion.usd) : null, detalle: txt(uso.input.internacion.detalle, 400) } } : {}), busquedas, tokIn, tokOut, excluidas, fuentesUsadas: web.allowed_domains ? web.allowed_domains.length : 0 };
    if (data.stop_reason === 'pause_turn') { messages = [...messages, { role: 'assistant', content: data.content }]; continue; }
    // Terminó sin usar la herramienta: se le pide que entregue lo que tiene
    messages = [...messages, { role: 'assistant', content: data.content }, { role: 'user', content: 'Entrega ahora el panorama con lo que ya encontraste, usando la herramienta entregar_panorama.' }];
  }
  throw new Error('la búsqueda no terminó (demasiadas vueltas)');
}

// Foto de lo que calculaba la app al buscar (fórmula, bolsa, relación con el precio publicado), para ver la evolución
function limpiarApp(a) {
  if (!a || typeof a !== 'object') return null;
  const n = v => v != null && v !== '' && isFinite(Number(v)) ? Math.round(Number(v) * 1000) / 1000 : null;
  return { formula: n(a.formula), formulaUni: txt(a.formulaUni, 12), bolsa: n(a.bolsa), bolsaUni: txt(a.bolsaUni, 16), bolsaMes: txt(a.bolsaMes, 7), relacion: n(a.relacion), relacionUni: txt(a.relacionUni, 12),
    curva: (Array.isArray(a.curva) ? a.curva : []).slice(0, 8).filter(x => x && n(x.valor) != null).map(x => ({ plazo: txt(x.plazo, 10), mes: txt(x.mes, 7), valor: n(x.valor) })) };
}
// Errores de la cuenta de IA en palabras simples
const SIN_SALDO = /credit balance is too low/i;
function errorClaro(m) {
  if (SIN_SALDO.test(m)) return 'Se acabó el saldo de la cuenta de IA: carga créditos en console.anthropic.com → Settings → Billing (la lectura de facturas también se detiene sin saldo)';
  if (/x-api-key|authentication/i.test(m)) return 'La clave de IA de Netlify (ANTHROPIC_API_KEY) no es válida';
  if (/overloaded|529/i.test(m)) return 'El servicio de IA está saturado: inténtalo de nuevo en unos minutos';
  return m;
}
// Un producto: lee su configuración, busca y guarda
async function procesar(prod, { apiKey, por, contexto, ahora, app }) {
  const P = PRODUCTOS[prod], id = P.doc, doc = await leerDoc(id);
  if (doc.estado === 'buscando' && ahora - (doc.inicio || 0) < 8 * 60000) return;   // ya hay una búsqueda en curso
  const fuentes = Array.isArray(doc.fuentes) ? doc.fuentes.map(x => String(x).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '')).filter(x => /^[a-z0-9.-]+\.[a-z]{2,}(\/[\w./-]*)?$/.test(x)).slice(0, 60) : P.fuentes;
  const dias = [30, 60, 90].includes(Number(doc.dias)) ? Number(doc.dias) : 60;
  const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  await guardar(id, { estado: 'buscando', inicio: Date.now(), por, error: '' });
  try {
    const r = await buscarPanorama({ apiKey, P, hoy, dias, contexto, fuentes, previo: textoPrevio(doc.ultimo) });
    const nuevo = Object.assign({ producto: prod, fecha: hoy, app: app || null, previoFecha: doc.ultimo && doc.ultimo.fecha ? doc.ultimo.fecha : '', ts: Date.now(), por, dias, fuentes: r.fuentesUsadas, excluidas: r.excluidas, busquedas: r.busquedas, tokIn: r.tokIn, tokOut: r.tokOut }, r.panorama);
    const historial = [nuevo, ...(Array.isArray(doc.historial) ? doc.historial : [])].slice(0, 12);
    const extra = {};
    // Los sitios bloqueados para la IA se sacan también de la lista guardada, para que no se vuelvan a intentar
    if (r.excluidas.length) extra.fuentes = fuentes.filter(x => !r.excluidas.some(b => x === b || x.startsWith(b + '/')));
    await guardar(id, Object.assign({ estado: 'listo', fin: Date.now(), error: '', ultimo: nuevo, historial }, extra));
  } catch (e) {
    const msg = errorClaro(e.message);
    await guardar(id, { estado: 'error', fin: Date.now(), error: txt(msg, 300) });
    return { error: msg, detener: SIN_SALDO.test(e.message) || /x-api-key|authentication/i.test(e.message) };
  }
  return {};
}

// Un producto: estima los precios por plazo con la última revisión (sin búsqueda en internet, cuesta mucho menos)
async function estimar(prod, { apiKey, por, contexto, app }) {
  const P = PRODUCTOS[prod], id = P.doc, doc = await leerDoc(id);
  if (!doc.ultimo || !doc.ultimo.fecha) { await guardar(id, { estimando: 0, finEst: Date.now(), errorEst: 'No hay revisión: busca tendencias primero' }); return {}; }
  if (doc.estado === 'buscando' && Date.now() - (doc.inicio || 0) < 8 * 60000) return {};
  const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  await guardar(id, { estimando: Date.now(), errorEst: '' });
  try {
    // Sonnet 5.5 no acepta tool_choice forzado: se usa auto + la instrucción en el prompt; si contesta sin la herramienta, se le pide una vez más
    const messages = [{ role: 'user', content: promptEstimar(P, hoy, contexto, textoPrevio(doc.ultimo)) }];
    let uso = null, data = null, tokIn = 0, tokOut = 0;
    for (let vuelta = 0; vuelta < 2 && !uso; vuelta++) {
      data = null;
      for (let i = 0; i < 4; i++) {
        const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
          body: JSON.stringify({ model: MODELO, max_tokens: 4000, thinking: { type: 'between_tools' }, tools: [herramientaEstimar(P)], tool_choice: { type: 'auto' }, messages }) });
        if (r.ok) { data = await r.json(); break; }
        let d = ''; try { const e = await r.json(); d = (e && e.error && e.error.message) || ''; } catch (e) {}
        if ((r.status === 429 || r.status === 529 || r.status === 503) && i < 3) { await espera(Math.min(90, Number(r.headers.get('retry-after')) || 20 * (i + 1)) * 1000); continue; }
        throw new Error(`la IA respondió ${r.status}${d ? ': ' + d : ''}`);
      }
      tokIn += (data.usage || {}).input_tokens || 0; tokOut += (data.usage || {}).output_tokens || 0;
      uso = (data.content || []).find(b => b.type === 'tool_use' && b.name === 'entregar_estimaciones');
      if (!uso) { messages.push({ role: 'assistant', content: data.content || [] }); messages.push({ role: 'user', content: 'Entrega ahora el resultado con la herramienta entregar_estimaciones.' }); }
    }
    const est = limpiarEstimaciones(uso && uso.input && uso.input.estimaciones);
    if (!est.length) throw new Error('la IA no entregó estimaciones');
    const extra = { estimaciones: est, notaEst: txt(uso.input.nota, 400), estimadoEl: hoy, estimadoTs: Date.now(), estimadoPor: por, estimadoSinBuscar: true, app: app || doc.ultimo.app || null, tokInEst: tokIn, tokOutEst: tokOut };
    const ultimo = Object.assign({}, doc.ultimo, extra), historial = Array.isArray(doc.historial) ? doc.historial.slice() : [];
    if (historial[0] && historial[0].ts === doc.ultimo.ts) historial[0] = Object.assign({}, historial[0], extra);
    await guardar(id, { estimando: 0, finEst: Date.now(), errorEst: '', ultimo, historial });
  } catch (e) {
    const msg = errorClaro(e.message);
    await guardar(id, { estimando: 0, finEst: Date.now(), errorEst: txt(msg, 300) });
    return { error: msg, detener: SIN_SALDO.test(e.message) || /x-api-key|authentication/i.test(e.message) };
  }
  return {};
}

export default async function handler(req) {
  if (req.method !== 'POST') return new Response('Método no permitido', { status: 405 });
  const env = k => ((globalThis.Netlify && Netlify.env.get(k)) || process.env[k] || '').trim();
  let b = {}; try { b = await req.json(); } catch (e) {}
  const prod = PRODUCTOS[b.producto] ? b.producto : 'avellana', P = PRODUCTOS[prod], ahora = Date.now(), por = txt(b.usuario, 60);
  const cola = (Array.isArray(b.cola) ? b.cola : []).filter(x => PRODUCTOS[x] && x !== prod).slice(0, 14);
  const contextos = b.contextos && typeof b.contextos === 'object' ? b.contextos : {};
  const est = b.modo === 'estimar';
  const marcar = async (x, msg) => guardar(PRODUCTOS[x].doc, est ? { estimando: 0, finEst: ahora, errorEst: msg } : { estado: 'error', error: msg, fin: ahora, por });
  const marcarCola = async msg => { for (const x of cola) await marcar(x, msg); };
  if (!(await pinValido(String(b.pin || '').trim(), env('ADMIN_PIN')))) { await marcar(prod, 'PIN no válido para usar la IA'); await marcarCola('PIN no válido para usar la IA'); return; }
  const apiKey = env('ANTHROPIC_API_KEY');
  if (!apiKey) { await marcar(prod, 'Falta la clave de IA en Netlify (ANTHROPIC_API_KEY)'); await marcarCola('Falta la clave de IA en Netlify'); return; }
  const apps = b.apps && typeof b.apps === 'object' ? b.apps : {};
  if (b.modo === 'estimar') {
    for (const x of [prod, ...cola]) {
      const r = await estimar(x, { apiKey, por, contexto: txt(contextos[x], 3500), app: limpiarApp(apps[x]) }) || {};
      if (r.detener) { for (const y of [prod, ...cola].slice([prod, ...cola].indexOf(x) + 1)) await guardar(PRODUCTOS[y].doc, { estimando: 0, finEst: Date.now(), errorEst: r.error }); break; }
    }
    return;
  }
  const res = await procesar(prod, { apiKey, por, contexto: txt(contextos[prod] != null ? contextos[prod] : b.contexto, 3500), ahora, app: limpiarApp(apps[prod]) }) || {};
  // Sin saldo o con la clave mala no tiene sentido seguir con la cola
  if (res.detener && cola.length) { await marcarCola(res.error); return; }
  // Siguiente producto de la cola: se llama a sí misma (otra ejecución en segundo plano, con sus propios 15 minutos)
  if (cola.length) {
    try {
      await fetch(new URL('/api/mercado-mundo', req.url).toString(), { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ usuario: b.usuario, pin: b.pin, producto: cola[0], cola: cola.slice(1), contextos, apps }) });
    } catch (e) { await marcarCola('No se pudo seguir con la cola: ' + txt(e.message, 120)); }
  }
}
