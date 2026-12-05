// ============================================================
//  Reglas del SRI (Ecuador) para la factura electrónica:
//  clave de acceso de 49 dígitos y XML del comprobante (v1.1.0).
//  Este archivo no usa Firebase: solo cálculos y texto.
// ============================================================

export const TARIFAS_IVA = [
  { codigo: '4', tarifa: 15, nombre: 'IVA 15%' },
  { codigo: '5', tarifa: 5, nombre: 'IVA 5%' },
  { codigo: '0', tarifa: 0, nombre: 'IVA 0%' },
  { codigo: '6', tarifa: 0, nombre: 'No objeto de IVA' },
  { codigo: '7', tarifa: 0, nombre: 'Exento de IVA' },
];

export const FORMAS_PAGO = [
  { codigo: '01', nombre: 'Efectivo (sin sistema financiero)' },
  { codigo: '20', nombre: 'Transferencia / otros con sistema financiero' },
  { codigo: '16', nombre: 'Tarjeta de débito' },
  { codigo: '19', nombre: 'Tarjeta de crédito' },
  { codigo: '17', nombre: 'Dinero electrónico' },
];

// Código del SRI para el tipo de identificación del comprador
export const TIPOS_IDENTIFICACION = {
  RUC: '04',
  'Cédula': '05',
  Pasaporte: '06',
  'Consumidor final': '07',
  Exterior: '08',
};

export const CONSUMIDOR_FINAL = {
  tipoIdentificacion: 'Consumidor final',
  identificacion: '9999999999999',
  nombreCompleto: 'CONSUMIDOR FINAL',
  direccion: '',
  telefono: '',
  correo: '',
};

// El SRI no permite facturas a consumidor final por más de este valor
export const LIMITE_CONSUMIDOR_FINAL = 50;

export function tarifaPorCodigo(codigo) {
  return TARIFAS_IVA.find((t) => t.codigo === String(codigo)) || TARIFAS_IVA[0];
}

export function redondear(valor, decimales = 2) {
  const f = 10 ** decimales;
  return Math.round((Number(valor) + Number.EPSILON) * f) / f;
}

export function rellenar(valor, largo) {
  return String(valor ?? '').replace(/\D/g, '').padStart(largo, '0').slice(-largo);
}

// Dígito verificador "módulo 11" que pide el SRI
export function digitoModulo11(cadena) {
  let suma = 0;
  let peso = 2;
  for (let i = cadena.length - 1; i >= 0; i--) {
    suma += Number(cadena[i]) * peso;
    peso = peso === 7 ? 2 : peso + 1;
  }
  const resultado = 11 - (suma % 11);
  if (resultado === 11) return 0;
  if (resultado === 10) return 1;
  return resultado;
}

// fecha: 'AAAA-MM-DD'
export function generarClaveAcceso({ fecha, tipoComprobante = '01', ruc, ambiente, estab, ptoEmi, secuencial, codigoNumerico, tipoEmision = '1' }) {
  const [a, m, d] = fecha.split('-');
  const codigo = codigoNumerico || String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
  const base =
    `${d}${m}${a}` +
    rellenar(tipoComprobante, 2) +
    rellenar(ruc, 13) +
    String(ambiente) +
    rellenar(estab, 3) +
    rellenar(ptoEmi, 3) +
    rellenar(secuencial, 9) +
    rellenar(codigo, 8) +
    String(tipoEmision);
  if (base.length !== 48) throw new Error('Datos incompletos para la clave de acceso');
  return base + digitoModulo11(base);
}

// Calcula los valores de cada línea y los totales de la factura.
// items: [{ codigo, descripcion, cantidad, precioUnitario (sin IVA), descuento, codigoIva }]
export function calcularTotales(items, propina = 0) {
  const detalles = items.map((it) => {
    const cantidad = Number(it.cantidad) || 0;
    const precioUnitario = Number(it.precioUnitario) || 0;
    const descuento = redondear(Number(it.descuento) || 0);
    const base = redondear(cantidad * precioUnitario - descuento);
    const t = tarifaPorCodigo(it.codigoIva);
    const iva = redondear((base * t.tarifa) / 100);
    return { ...it, cantidad, precioUnitario, descuento, base, iva, tarifa: t.tarifa, codigoIva: t.codigo };
  });

  const porTarifa = {};
  for (const d of detalles) {
    const k = d.codigoIva;
    porTarifa[k] = porTarifa[k] || { codigoIva: k, tarifa: d.tarifa, base: 0, iva: 0 };
    porTarifa[k].base = redondear(porTarifa[k].base + d.base);
  }
  // El IVA total se calcula sobre la base de cada tarifa (así lo valida el SRI)
  Object.values(porTarifa).forEach((g) => (g.iva = redondear((g.base * g.tarifa) / 100)));

  const subtotal = redondear(detalles.reduce((s, d) => s + d.base, 0));
  const totalDescuento = redondear(detalles.reduce((s, d) => s + d.descuento, 0));
  const iva = redondear(Object.values(porTarifa).reduce((s, g) => s + g.iva, 0));
  const total = redondear(subtotal + iva + (Number(propina) || 0));
  return { detalles, porTarifa: Object.values(porTarifa), subtotal, totalDescuento, iva, propina: redondear(propina || 0), total };
}

function esc(texto) {
  return String(texto ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    .trim();
}

const n2 = (v) => Number(v).toFixed(2);
const n6 = (v) => Number(v).toFixed(6);

function fechaSRI(fecha) {
  const [a, m, d] = fecha.split('-');
  return `${d}/${m}/${a}`;
}

const TEXTO_RIMPE = {
  emprendedor: 'CONTRIBUYENTE RÉGIMEN RIMPE',
  popular: 'CONTRIBUYENTE NEGOCIO POPULAR - RÉGIMEN RIMPE',
};

// Arma el XML de la factura tal como lo pide el SRI (sin firmar)
export function generarXmlFactura(factura, emisor) {
  const c = factura.cliente;
  const t = factura.totales;
  const imp = (g) =>
    `<totalImpuesto><codigo>2</codigo><codigoPorcentaje>${g.codigoIva}</codigoPorcentaje><baseImponible>${n2(g.base)}</baseImponible><valor>${n2(g.iva)}</valor></totalImpuesto>`;

  const detalles = t.detalles
    .map(
      (d) =>
        `<detalle>` +
        `<codigoPrincipal>${esc(d.codigo || 'SIN-COD')}</codigoPrincipal>` +
        `<descripcion>${esc(d.descripcion)}</descripcion>` +
        `<cantidad>${n6(d.cantidad)}</cantidad>` +
        `<precioUnitario>${n6(d.precioUnitario)}</precioUnitario>` +
        `<descuento>${n2(d.descuento)}</descuento>` +
        `<precioTotalSinImpuesto>${n2(d.base)}</precioTotalSinImpuesto>` +
        `<impuestos><impuesto><codigo>2</codigo><codigoPorcentaje>${d.codigoIva}</codigoPorcentaje><tarifa>${d.tarifa}</tarifa><baseImponible>${n2(d.base)}</baseImponible><valor>${n2(d.iva)}</valor></impuesto></impuestos>` +
        `</detalle>`
    )
    .join('');

  const adicionales = [
    c.direccion && ['Direccion', c.direccion],
    c.telefono && ['Telefono', c.telefono],
    c.correo && ['Email', c.correo],
    factura.observacion && ['Observacion', factura.observacion],
  ].filter(Boolean);

  const rimpe = TEXTO_RIMPE[emisor.rimpe] ? `<contribuyenteRimpe>${TEXTO_RIMPE[emisor.rimpe]}</contribuyenteRimpe>` : '';

  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<factura id="comprobante" version="1.1.0">` +
    `<infoTributaria>` +
    `<ambiente>${factura.ambiente}</ambiente>` +
    `<tipoEmision>1</tipoEmision>` +
    `<razonSocial>${esc(emisor.razonSocial)}</razonSocial>` +
    (emisor.nombreComercial ? `<nombreComercial>${esc(emisor.nombreComercial)}</nombreComercial>` : '') +
    `<ruc>${esc(emisor.ruc)}</ruc>` +
    `<claveAcceso>${factura.claveAcceso}</claveAcceso>` +
    `<codDoc>01</codDoc>` +
    `<estab>${factura.estab}</estab>` +
    `<ptoEmi>${factura.ptoEmi}</ptoEmi>` +
    `<secuencial>${factura.secuencial}</secuencial>` +
    `<dirMatriz>${esc(emisor.dirMatriz)}</dirMatriz>` +
    rimpe +
    `</infoTributaria>` +
    `<infoFactura>` +
    `<fechaEmision>${fechaSRI(factura.fecha)}</fechaEmision>` +
    (emisor.dirEstablecimiento ? `<dirEstablecimiento>${esc(emisor.dirEstablecimiento)}</dirEstablecimiento>` : '') +
    (emisor.contribuyenteEspecial ? `<contribuyenteEspecial>${esc(emisor.contribuyenteEspecial)}</contribuyenteEspecial>` : '') +
    `<obligadoContabilidad>${emisor.obligadoContabilidad === 'SI' ? 'SI' : 'NO'}</obligadoContabilidad>` +
    `<tipoIdentificacionComprador>${TIPOS_IDENTIFICACION[c.tipoIdentificacion] || '05'}</tipoIdentificacionComprador>` +
    `<razonSocialComprador>${esc(c.nombreCompleto)}</razonSocialComprador>` +
    `<identificacionComprador>${esc(c.identificacion)}</identificacionComprador>` +
    (c.direccion ? `<direccionComprador>${esc(c.direccion)}</direccionComprador>` : '') +
    `<totalSinImpuestos>${n2(t.subtotal)}</totalSinImpuestos>` +
    `<totalDescuento>${n2(t.totalDescuento)}</totalDescuento>` +
    `<totalConImpuestos>${t.porTarifa.map(imp).join('')}</totalConImpuestos>` +
    `<propina>${n2(t.propina)}</propina>` +
    `<importeTotal>${n2(t.total)}</importeTotal>` +
    `<moneda>DOLAR</moneda>` +
    `<pagos><pago><formaPago>${factura.formaPago}</formaPago><total>${n2(t.total)}</total></pago></pagos>` +
    `</infoFactura>` +
    `<detalles>${detalles}</detalles>` +
    (adicionales.length
      ? `<infoAdicional>${adicionales.map(([n, v]) => `<campoAdicional nombre="${n}">${esc(v)}</campoAdicional>`).join('')}</infoAdicional>`
      : '') +
    `</factura>`
  );
}

// Valida una cédula ecuatoriana (10 dígitos) o el RUC de persona natural / sociedad
export function identificacionValida(tipo, numero) {
  const n = String(numero || '').trim();
  if (tipo === 'Consumidor final') return n === '9999999999999';
  if (tipo === 'Pasaporte' || tipo === 'Exterior') return n.length >= 3;
  if (!/^\d+$/.test(n)) return false;
  if (tipo === 'Cédula') return n.length === 10 && cedulaValida(n);
  if (tipo === 'RUC') return n.length === 13 && n.endsWith('001');
  return true;
}

function cedulaValida(c) {
  const provincia = Number(c.slice(0, 2));
  if (provincia < 1 || (provincia > 24 && provincia !== 30)) return false;
  let suma = 0;
  for (let i = 0; i < 9; i++) {
    let v = Number(c[i]) * (i % 2 === 0 ? 2 : 1);
    if (v > 9) v -= 9;
    suma += v;
  }
  return (10 - (suma % 10)) % 10 === Number(c[9]);
}
