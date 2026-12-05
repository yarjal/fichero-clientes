import { db, auth } from "./firebase-config.js";
import {
  collection, addDoc, updateDoc, deleteDoc, doc, onSnapshot, query, orderBy, where, limit,
  getDocs, setDoc, runTransaction, serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js";
import { onAuthStateChanged, signInWithEmailAndPassword, signOut } from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {
  TARIFAS_IVA, FORMAS_PAGO, CONSUMIDOR_FINAL, LIMITE_CONSUMIDOR_FINAL,
  tarifaPorCodigo, redondear, rellenar, generarClaveAcceso, calcularTotales, generarXmlFactura, identificacionValida,
} from "./sri.js";

// ------------------------------------------------------------
//  Utilidades
// ------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const dinero = (v) => '$' + (Number(v) || 0).toFixed(2);
function esc(t = '') { const d = document.createElement('div'); d.textContent = String(t ?? ''); return d.innerHTML; }
function hoyISO() {
  const a = new Date();
  return `${a.getFullYear()}-${String(a.getMonth() + 1).padStart(2, '0')}-${String(a.getDate()).padStart(2, '0')}`;
}
function fechaCorta(iso) { if (!iso) return ''; const [a, m, d] = iso.split('-'); return `${d}/${m}/${a}`; }
function mensaje(el, texto, tipo = '') { el.textContent = texto; el.className = 'mensaje ' + tipo; }

const refs = {
  clientes: collection(db, 'clientes'),
  productos: collection(db, 'productos'),
  facturas: collection(db, 'facturas'),
  hoy: collection(db, 'atendidosHoy'),
  emisor: doc(db, 'config', 'emisor'),
};

const estado = {
  clientes: [],
  productos: [],
  facturas: [],
  hoy: [],
  emisor: null,
  contador: null,
};
let escuchas = [];

// ------------------------------------------------------------
//  Acceso
// ------------------------------------------------------------
$('formAcceso').addEventListener('submit', async (e) => {
  e.preventDefault();
  mensaje($('mensajeAcceso'), '');
  try {
    await signInWithEmailAndPassword(auth, $('correoAcceso').value.trim(), $('claveAcceso').value);
  } catch {
    mensaje($('mensajeAcceso'), 'Correo o contraseña incorrectos.', 'error');
  }
});
$('botonSalir').addEventListener('click', () => signOut(auth));

onAuthStateChanged(auth, (usuario) => {
  $('pantallaAcceso').hidden = !!usuario;
  $('appPrincipal').hidden = !usuario;
  if (usuario) {
    $('correoUsuario').textContent = usuario.email;
    if (!escuchas.length) iniciarEscuchas();
    mostrarRuta();
  } else {
    escuchas.forEach((f) => f());
    escuchas = [];
  }
});

function iniciarEscuchas() {
  const conexion = $('estadoConexion');
  const alError = (que) => (err) => {
    console.error(que, err);
    conexion.className = 'conexion error';
    conexion.querySelector('.texto').textContent = 'Sin permiso o sin conexión (revisa las reglas de Firestore)';
  };
  escuchas.push(onSnapshot(query(refs.clientes, orderBy('createdAt', 'desc')), (s) => {
    conexion.className = 'conexion ok';
    conexion.querySelector('.texto').textContent = 'Conectado';
    estado.clientes = s.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderClientes(); renderInicio(); llenarDatalistClientes();
  }, alError('clientes')));
  escuchas.push(onSnapshot(query(refs.productos, orderBy('descripcion')), (s) => {
    estado.productos = s.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderProductos(); llenarDatalistProductos();
  }, alError('productos')));
  escuchas.push(onSnapshot(query(refs.facturas, orderBy('createdAt', 'desc'), limit(1000)), (s) => {
    estado.facturas = s.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderFacturas(); renderInicio();
  }, alError('facturas')));
  escuchas.push(onSnapshot(refs.emisor, (s) => {
    estado.emisor = s.exists() ? s.data() : null;
    cargarEmisorEnFormulario(); actualizarIndicadores(); escucharContador();
  }, alError('emisor')));

  limpiarHoyAnterior();
  escuchas.push(onSnapshot(query(refs.hoy, where('fecha', '==', hoyISO())), (s) => {
    estado.hoy = s.docs.map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (a.agregadoEn?.seconds || 0) - (b.agregadoEn?.seconds || 0));
    renderHoy(); renderClientes();
  }, alError('hoy')));
}

let dejarContador = null;
function idContador() {
  const e = estado.emisor || {};
  return `factura-${rellenar(e.estab || '001', 3)}-${rellenar(e.ptoEmi || '001', 3)}`;
}
function escucharContador() {
  if (dejarContador) dejarContador();
  dejarContador = onSnapshot(doc(db, 'contadores', idContador()), (s) => {
    estado.contador = s.exists() ? s.data().siguiente : null;
    actualizarNumeroPrevio();
    $('emSecuencial').value = estado.contador || 1;
  });
}

// ------------------------------------------------------------
//  Navegación
// ------------------------------------------------------------
const TITULOS = {
  inicio: 'Inicio', facturas: 'Facturas', nueva: 'Nueva factura', hoy: 'Atención de hoy',
  reportes: 'Reporte de ventas', clientes: 'Clientes', productos: 'Productos', emisor: 'Datos del emisor',
};
function mostrarRuta() {
  const ruta = (location.hash.replace('#/', '') || 'inicio').split('?')[0];
  const r = TITULOS[ruta] ? ruta : 'inicio';
  document.querySelectorAll('.pagina').forEach((p) => p.classList.toggle('visible', p.dataset.pagina === r));
  document.querySelectorAll('#menu a').forEach((a) => a.classList.toggle('activo', a.dataset.ruta === r));
  $('tituloPagina').textContent = TITULOS[r];
  $('appPrincipal').classList.remove('menu-abierto');
  if (r === 'nueva' && !$('fechaFactura').value) $('fechaFactura').value = hoyISO();
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', mostrarRuta);
$('botonMenu').addEventListener('click', () => $('appPrincipal').classList.add('menu-abierto'));
$('capaMovil').addEventListener('click', () => $('appPrincipal').classList.remove('menu-abierto'));

// ------------------------------------------------------------
//  Emisor
// ------------------------------------------------------------
function emisorCompleto() {
  const e = estado.emisor;
  return !!(e && e.ruc && e.razonSocial && e.dirMatriz);
}
function actualizarIndicadores() {
  const e = estado.emisor || {};
  const prod = String(e.ambiente) === '2';
  const ind = $('indicadorAmbiente');
  ind.textContent = prod ? 'AMBIENTE: PRODUCCIÓN' : 'AMBIENTE: PRUEBAS';
  ind.classList.toggle('produccion', prod);
  $('marcaRuc').textContent = e.ruc ? `RUC ${e.ruc}` : 'Facturación';
  $('avisoEmisor').hidden = emisorCompleto();
}
function cargarEmisorEnFormulario() {
  const e = estado.emisor || {};
  $('emRuc').value = e.ruc || '';
  $('emRazon').value = e.razonSocial || '';
  $('emComercial').value = e.nombreComercial || 'Super Encebollados Luigi';
  $('emMatriz').value = e.dirMatriz || '';
  $('emDirEstab').value = e.dirEstablecimiento || '';
  $('emEstab').value = e.estab || '001';
  $('emPto').value = e.ptoEmi || '001';
  $('emContab').value = e.obligadoContabilidad || 'NO';
  $('emRimpe').value = e.rimpe || '';
  $('emEspecial').value = e.contribuyenteEspecial || '';
  $('emAmbiente').value = String(e.ambiente || '1');
}
$('formEmisor').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const msg = $('mensajeEmisor');
  const datos = {
    ruc: $('emRuc').value.trim(),
    razonSocial: $('emRazon').value.trim().toUpperCase(),
    nombreComercial: $('emComercial').value.trim(),
    dirMatriz: $('emMatriz').value.trim(),
    dirEstablecimiento: $('emDirEstab').value.trim(),
    estab: rellenar($('emEstab').value || '1', 3),
    ptoEmi: rellenar($('emPto').value || '1', 3),
    obligadoContabilidad: $('emContab').value,
    rimpe: $('emRimpe').value,
    contribuyenteEspecial: $('emEspecial').value.trim(),
    ambiente: $('emAmbiente').value,
  };
  if (!/^\d{13}$/.test(datos.ruc) || !datos.ruc.endsWith('001')) return mensaje(msg, 'El RUC debe tener 13 dígitos y terminar en 001.', 'error');
  if (!datos.razonSocial || !datos.dirMatriz) return mensaje(msg, 'Completa la razón social y la dirección matriz.', 'error');
  if (datos.ambiente === '2' && String(estado.emisor?.ambiente) !== '2' &&
      !confirm('¿Pasar a PRODUCCIÓN? Las facturas nuevas tendrán validez tributaria cuando se envíen al SRI.')) return;
  try {
    await setDoc(refs.emisor, { ...datos, actualizado: serverTimestamp() }, { merge: true });
    const sig = parseInt($('emSecuencial').value, 10);
    const idC = `factura-${datos.estab}-${datos.ptoEmi}`;
    if (sig > 0 && sig !== estado.contador) await setDoc(doc(db, 'contadores', idC), { siguiente: sig }, { merge: true });
    mensaje(msg, 'Datos guardados.', 'ok');
  } catch (err) {
    mensaje(msg, 'No se pudo guardar: ' + err.message, 'error');
  }
});

// ------------------------------------------------------------
//  Clientes
// ------------------------------------------------------------
let clienteEnEdicion = null;
function filtrarClientes(t) {
  if (!t) return estado.clientes;
  t = t.toLowerCase();
  return estado.clientes.filter((c) => [c.nombreCompleto, c.identificacion, c.telefono, c.ciudad]
    .filter(Boolean).some((x) => x.toLowerCase().includes(t)));
}
function renderClientes() {
  const lista = filtrarClientes($('buscadorClientes').value.trim());
  $('contadorClientes').textContent = `(${estado.clientes.length})`;
  if (!lista.length) { $('tablaClientes').innerHTML = '<tr><td class="vacio">No hay clientes.</td></tr>'; return; }
  $('tablaClientes').innerHTML = `<thead><tr><th>Cliente</th><th>Identificación</th><th>Teléfono</th><th></th></tr></thead><tbody>` +
    lista.map((c) => {
      const enHoy = estado.hoy.some((h) => h.clienteId === c.id);
      return `<tr>
        <td><strong>${esc(c.nombreCompleto)}</strong><br><small>${esc(c.direccion || '')}</small></td>
        <td class="mono">${esc(c.tipoIdentificacion || '')} ${esc(c.identificacion)}</td>
        <td>${esc(c.telefono || '')}</td>
        <td><div class="acciones-fila">
          <button class="boton mini primario" data-accion="facturar" data-id="${c.id}">Facturar</button>
          <button class="boton mini" data-accion="hoy" data-id="${c.id}">${enHoy ? '✓ Hoy' : '+ Hoy'}</button>
          <button class="boton mini" data-accion="editar" data-id="${c.id}">Editar</button>
          <button class="boton mini peligro" data-accion="eliminar" data-id="${c.id}">✕</button>
        </div></td></tr>`;
    }).join('') + '</tbody>';
}
$('buscadorClientes').addEventListener('input', renderClientes);

function limpiarFormCliente() {
  $('formCliente').reset();
  clienteEnEdicion = null;
  $('tituloFormCliente').textContent = 'Nuevo cliente';
  $('botonGuardarCliente').textContent = 'Guardar cliente';
  $('botonCancelarCliente').hidden = true;
}
$('botonCancelarCliente').addEventListener('click', limpiarFormCliente);

$('formCliente').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const msg = $('mensajeCliente');
  const datos = {
    nombreCompleto: $('nombreCompleto').value.trim(),
    tipoIdentificacion: $('tipoIdentificacion').value,
    identificacion: $('identificacion').value.trim(),
    direccion: $('direccion').value.trim(),
    telefono: $('telefono').value.trim(),
    ciudad: $('ciudad').value.trim(),
    correo: $('correo').value.trim(),
  };
  if (!datos.nombreCompleto || !datos.identificacion || !datos.direccion) return mensaje(msg, 'Completa nombre, identificación y dirección.', 'error');
  if (!identificacionValida(datos.tipoIdentificacion, datos.identificacion)) {
    return mensaje(msg, datos.tipoIdentificacion === 'RUC' ? 'El RUC debe tener 13 dígitos y terminar en 001.' : 'La cédula no es válida (revisa los 10 dígitos).', 'error');
  }
  const repetido = estado.clientes.find((c) => c.identificacion === datos.identificacion && c.id !== clienteEnEdicion);
  if (repetido) return mensaje(msg, `Ya existe un cliente con esa identificación: ${repetido.nombreCompleto}.`, 'error');
  try {
    if (clienteEnEdicion) {
      await updateDoc(doc(db, 'clientes', clienteEnEdicion), { ...datos, updatedAt: serverTimestamp() });
      mensaje(msg, 'Cliente actualizado.', 'ok');
    } else {
      const nuevo = await addDoc(refs.clientes, { ...datos, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
      mensaje(msg, 'Cliente guardado.', 'ok');
      if (sessionStorage.getItem('volverAFactura')) {
        sessionStorage.removeItem('volverAFactura');
        elegirCliente({ id: nuevo.id, ...datos });
        location.hash = '#/nueva';
      }
    }
    limpiarFormCliente();
  } catch (err) { mensaje(msg, 'No se pudo guardar: ' + err.message, 'error'); }
});

$('tablaClientes').addEventListener('click', async (ev) => {
  const b = ev.target.closest('button'); if (!b) return;
  const c = estado.clientes.find((x) => x.id === b.dataset.id); if (!c) return;
  if (b.dataset.accion === 'editar') {
    clienteEnEdicion = c.id;
    ['nombreCompleto', 'identificacion', 'direccion', 'telefono', 'ciudad', 'correo'].forEach((k) => ($(k).value = c[k] || ''));
    $('tipoIdentificacion').value = c.tipoIdentificacion || 'Cédula';
    $('tituloFormCliente').textContent = 'Editar cliente';
    $('botonGuardarCliente').textContent = 'Actualizar cliente';
    $('botonCancelarCliente').hidden = false;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  if (b.dataset.accion === 'eliminar' && confirm(`¿Eliminar a ${c.nombreCompleto}? Sus facturas ya emitidas no se borran.`)) {
    await deleteDoc(doc(db, 'clientes', c.id));
  }
  if (b.dataset.accion === 'facturar') { elegirCliente(c); location.hash = '#/nueva'; }
  if (b.dataset.accion === 'hoy') {
    const ya = estado.hoy.find((h) => h.clienteId === c.id);
    if (ya) await deleteDoc(doc(db, 'atendidosHoy', ya.id));
    else await addDoc(refs.hoy, { clienteId: c.id, nombreCompleto: c.nombreCompleto, identificacion: c.identificacion,
      fecha: hoyISO(), facturado: false, montoConsumo: 0, agregadoEn: serverTimestamp() });
  }
});

// ------------------------------------------------------------
//  Productos
// ------------------------------------------------------------
let productoEnEdicion = null;
$('ivaProducto').innerHTML = TARIFAS_IVA.map((t) => `<option value="${t.codigo}">${t.nombre}</option>`).join('');
function precioSinIva(pvp, codigoIva) { return redondear(Number(pvp) / (1 + tarifaPorCodigo(codigoIva).tarifa / 100), 6); }
function mostrarPrecioBase() {
  const pvp = Number($('pvpProducto').value);
  $('precioBaseProducto').textContent = pvp > 0
    ? `Precio sin IVA: $${precioSinIva(pvp, $('ivaProducto').value).toFixed(4)} — así se registra en la factura.` : '';
}
$('pvpProducto').addEventListener('input', mostrarPrecioBase);
$('ivaProducto').addEventListener('change', mostrarPrecioBase);

function renderProductos() {
  $('contadorProductos').textContent = `(${estado.productos.length})`;
  if (!estado.productos.length) { $('tablaProductos').innerHTML = '<tr><td class="vacio">Agrega tus platos y bebidas.</td></tr>'; return; }
  $('tablaProductos').innerHTML = `<thead><tr><th>Código</th><th>Descripción</th><th>IVA</th><th class="der">PVP</th><th></th></tr></thead><tbody>` +
    estado.productos.map((p) => `<tr>
      <td class="mono">${esc(p.codigo || '')}</td><td>${esc(p.descripcion)}</td>
      <td>${tarifaPorCodigo(p.codigoIva).nombre}</td><td class="der mono">${dinero(p.pvp)}</td>
      <td><div class="acciones-fila">
        <button class="boton mini" data-accion="editar" data-id="${p.id}">Editar</button>
        <button class="boton mini peligro" data-accion="eliminar" data-id="${p.id}">✕</button></div></td></tr>`).join('') + '</tbody>';
}
function limpiarFormProducto() {
  $('formProducto').reset(); productoEnEdicion = null; $('precioBaseProducto').textContent = '';
  $('tituloFormProducto').textContent = 'Nuevo producto'; $('botonCancelarProducto').hidden = true;
}
$('botonCancelarProducto').addEventListener('click', limpiarFormProducto);
$('formProducto').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const msg = $('mensajeProducto');
  const datos = {
    codigo: $('codigoProducto').value.trim().toUpperCase(),
    descripcion: $('nombreProducto').value.trim(),
    pvp: redondear($('pvpProducto').value),
    codigoIva: $('ivaProducto').value,
  };
  if (!datos.descripcion || !(datos.pvp > 0)) return mensaje(msg, 'Escribe la descripción y un precio mayor a 0.', 'error');
  if (!datos.codigo) datos.codigo = datos.descripcion.normalize('NFD').replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 10) || 'PROD';
  datos.precioUnitario = precioSinIva(datos.pvp, datos.codigoIva);
  try {
    if (productoEnEdicion) await updateDoc(doc(db, 'productos', productoEnEdicion), datos);
    else await addDoc(refs.productos, { ...datos, createdAt: serverTimestamp() });
    mensaje(msg, 'Producto guardado.', 'ok');
    limpiarFormProducto();
  } catch (err) { mensaje(msg, 'No se pudo guardar: ' + err.message, 'error'); }
});
$('tablaProductos').addEventListener('click', async (ev) => {
  const b = ev.target.closest('button'); if (!b) return;
  const p = estado.productos.find((x) => x.id === b.dataset.id); if (!p) return;
  if (b.dataset.accion === 'editar') {
    productoEnEdicion = p.id;
    $('codigoProducto').value = p.codigo || ''; $('nombreProducto').value = p.descripcion;
    $('pvpProducto').value = p.pvp; $('ivaProducto').value = p.codigoIva;
    $('tituloFormProducto').textContent = 'Editar producto'; $('botonCancelarProducto').hidden = false;
    mostrarPrecioBase();
  }
  if (b.dataset.accion === 'eliminar' && confirm(`¿Eliminar "${p.descripcion}"?`)) await deleteDoc(doc(db, 'productos', p.id));
});

// ------------------------------------------------------------
//  Nueva factura
// ------------------------------------------------------------
const factura = { cliente: null, items: [], entradaHoyId: null };
$('formaPago').innerHTML = FORMAS_PAGO.map((f) => `<option value="${f.codigo}">${f.nombre}</option>`).join('');

const etiquetaCliente = (c) => `${c.nombreCompleto} — ${c.identificacion}`;
const etiquetaProducto = (p) => `${p.descripcion} — ${dinero(p.pvp)}`;
function llenarDatalistClientes() {
  $('listaClientesDatalist').innerHTML = estado.clientes.map((c) => `<option value="${esc(etiquetaCliente(c))}"></option>`).join('');
}
function llenarDatalistProductos() {
  $('listaProductosDatalist').innerHTML = estado.productos.map((p) => `<option value="${esc(etiquetaProducto(p))}"></option>`).join('');
}
$('buscarCliente').addEventListener('input', (ev) => {
  const c = estado.clientes.find((x) => etiquetaCliente(x) === ev.target.value);
  if (c) { elegirCliente(c); ev.target.value = ''; }
});
$('buscarProducto').addEventListener('input', (ev) => {
  const p = estado.productos.find((x) => etiquetaProducto(x) === ev.target.value);
  if (!p) return;
  const existente = factura.items.find((i) => i.productoId === p.id);
  if (existente) existente.cantidad += 1;
  else factura.items.push({ productoId: p.id, codigo: p.codigo, descripcion: p.descripcion, cantidad: 1,
    precioUnitario: p.precioUnitario ?? precioSinIva(p.pvp, p.codigoIva), descuento: 0, codigoIva: p.codigoIva });
  ev.target.value = '';
  renderItems();
});
$('botonLineaLibre').addEventListener('click', () => {
  factura.items.push({ codigo: 'VARIOS', descripcion: '', cantidad: 1, precioUnitario: 0, descuento: 0, codigoIva: '4' });
  renderItems();
  $('itemsFactura').querySelector('tr:last-child input')?.focus();
});
$('botonConsumidorFinal').addEventListener('click', () => elegirCliente({ ...CONSUMIDOR_FINAL }));
document.querySelector('[data-pagina="nueva"] a[href="#/clientes"]').addEventListener('click', () => sessionStorage.setItem('volverAFactura', '1'));

function elegirCliente(c) {
  factura.cliente = c;
  const cf = c.tipoIdentificacion === 'Consumidor final';
  $('clienteElegido').innerHTML = `<h3>${esc(c.nombreCompleto)}</h3>
    <p>${esc(c.tipoIdentificacion)}: <span class="mono">${esc(c.identificacion)}</span></p>
    ${cf ? `<p>Máximo ${dinero(LIMITE_CONSUMIDOR_FINAL)} por factura a consumidor final.</p>` : `<p>${esc(c.direccion || '')}${c.telefono ? ' · ' + esc(c.telefono) : ''}${c.correo ? ' · ' + esc(c.correo) : ''}</p>`}`;
  renderTotales();
}

function renderItems() {
  const opcionesIva = (sel) => TARIFAS_IVA.map((t) => `<option value="${t.codigo}" ${t.codigo === sel ? 'selected' : ''}>${t.tarifa}%${t.codigo === '6' ? ' NO' : t.codigo === '7' ? ' EX' : ''}</option>`).join('');
  const { detalles } = calcularTotales(factura.items);
  $('itemsFactura').innerHTML = factura.items.length
    ? factura.items.map((it, i) => `<tr data-i="${i}">
        <td><input data-campo="descripcion" value="${esc(it.descripcion)}" placeholder="Descripción" /></td>
        <td><input data-campo="cantidad" type="number" min="0" step="1" value="${it.cantidad}" /></td>
        <td><input data-campo="precioUnitario" type="number" min="0" step="0.0001" value="${redondear(it.precioUnitario, 4)}" /></td>
        <td><input data-campo="descuento" type="number" min="0" step="0.01" value="${it.descuento || ''}" placeholder="0.00" /></td>
        <td><select data-campo="codigoIva">${opcionesIva(it.codigoIva)}</select></td>
        <td class="der mono" data-sub>${dinero(detalles[i].base)}</td>
        <td><button type="button" class="quitar" data-quitar="${i}" title="Quitar">✕</button></td></tr>`).join('')
    : '<tr><td colspan="7" class="vacio">Agrega productos a la factura.</td></tr>';
  renderTotales();
}
$('itemsFactura').addEventListener('input', (ev) => {
  const tr = ev.target.closest('tr'); const campo = ev.target.dataset.campo;
  if (!tr || !campo) return;
  const it = factura.items[tr.dataset.i];
  it[campo] = campo === 'descripcion' || campo === 'codigoIva' ? ev.target.value : Number(ev.target.value) || 0;
  const { detalles } = calcularTotales(factura.items);
  tr.querySelector('[data-sub]').textContent = dinero(detalles[tr.dataset.i].base);
  renderTotales();
});
$('itemsFactura').addEventListener('click', (ev) => {
  const i = ev.target.dataset.quitar; if (i === undefined) return;
  factura.items.splice(Number(i), 1); renderItems();
});

function renderTotales() {
  const t = calcularTotales(factura.items);
  const filas = [['Subtotal sin impuestos', t.subtotal]];
  t.porTarifa.forEach((g) => filas.push([`Subtotal ${tarifaPorCodigo(g.codigoIva).nombre}`, g.base]));
  if (t.totalDescuento) filas.push(['Descuento', t.totalDescuento]);
  t.porTarifa.filter((g) => g.tarifa > 0).forEach((g) => filas.push([`IVA ${g.tarifa}%`, g.iva]));
  $('totalesFactura').innerHTML = filas.map(([k, v]) => `<dt>${k}</dt><dd>${dinero(v)}</dd>`).join('') +
    `<dt class="total">TOTAL</dt><dd class="total">${dinero(t.total)}</dd>`;
}

function actualizarNumeroPrevio() {
  const e = estado.emisor || {};
  $('numeroPrevio').textContent = `${rellenar(e.estab || '001', 3)}-${rellenar(e.ptoEmi || '001', 3)}-${rellenar(estado.contador || 1, 9)}`;
}

function limpiarFactura() {
  factura.cliente = null; factura.items = []; factura.entradaHoyId = null;
  $('clienteElegido').innerHTML = '<p class="vacio">Ningún cliente elegido.</p>';
  $('observacion').value = ''; $('fechaFactura').value = hoyISO(); $('formaPago').value = '01';
  renderItems();
}

$('formFactura').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const msg = $('mensajeFactura');
  const emisor = estado.emisor;
  if (!emisorCompleto()) return mensaje(msg, 'Primero completa los datos del emisor.', 'error');
  if (!factura.cliente) return mensaje(msg, 'Elige un cliente o consumidor final.', 'error');
  const items = factura.items.filter((i) => i.cantidad > 0);
  if (!items.length) return mensaje(msg, 'Agrega al menos un producto con cantidad.', 'error');
  if (items.some((i) => !i.descripcion.trim())) return mensaje(msg, 'Hay una línea sin descripción.', 'error');
  const totales = calcularTotales(items);
  if (totales.total <= 0) return mensaje(msg, 'El total debe ser mayor a 0.', 'error');
  if (factura.cliente.tipoIdentificacion === 'Consumidor final' && totales.total > LIMITE_CONSUMIDOR_FINAL) {
    return mensaje(msg, `A consumidor final no se puede facturar más de ${dinero(LIMITE_CONSUMIDOR_FINAL)}. Pide los datos del cliente.`, 'error');
  }
  const fecha = $('fechaFactura').value;
  if (!fecha || fecha > hoyISO()) return mensaje(msg, 'La fecha no puede ser futura.', 'error');

  $('botonEmitir').disabled = true;
  mensaje(msg, 'Guardando…');
  const estab = rellenar(emisor.estab || '001', 3);
  const ptoEmi = rellenar(emisor.ptoEmi || '001', 3);
  const refContador = doc(db, 'contadores', `factura-${estab}-${ptoEmi}`);
  try {
    const numero = await runTransaction(db, async (tx) => {
      const snap = await tx.get(refContador);
      const n = snap.exists() ? snap.data().siguiente : 1;
      const secuencial = rellenar(n, 9);
      const numero = `${estab}-${ptoEmi}-${secuencial}`;
      const refFactura = doc(db, 'facturas', numero);
      const ya = await tx.get(refFactura);
      if (ya.exists()) throw new Error(`La factura ${numero} ya existe. Revisa el “siguiente número” en Datos del emisor.`);
      const c = factura.cliente;
      const datos = {
        numero, estab, ptoEmi, secuencial, fecha,
        ambiente: String(emisor.ambiente || '1'),
        cliente: { id: c.id || null, nombreCompleto: c.nombreCompleto, tipoIdentificacion: c.tipoIdentificacion,
          identificacion: c.identificacion, direccion: c.direccion || '', telefono: c.telefono || '', correo: c.correo || '' },
        totales: { ...totales, detalles: totales.detalles.map(({ productoId, ...d }) => ({ ...d, productoId: productoId || null })) },
        formaPago: $('formaPago').value,
        observacion: $('observacion').value.trim(),
        estado: 'CREADA',
      };
      datos.claveAcceso = generarClaveAcceso({ fecha, ruc: emisor.ruc, ambiente: datos.ambiente, estab, ptoEmi, secuencial });
      datos.xml = generarXmlFactura(datos, emisor);
      datos.emisor = { ruc: emisor.ruc, razonSocial: emisor.razonSocial, nombreComercial: emisor.nombreComercial || '',
        dirMatriz: emisor.dirMatriz, dirEstablecimiento: emisor.dirEstablecimiento || '', obligadoContabilidad: emisor.obligadoContabilidad || 'NO',
        rimpe: emisor.rimpe || '', contribuyenteEspecial: emisor.contribuyenteEspecial || '' };
      tx.set(refFactura, { ...datos, createdAt: serverTimestamp(), creadoPor: auth.currentUser?.email || '' });
      tx.set(refContador, { siguiente: n + 1 }, { merge: true });
      return numero;
    });
    if (factura.entradaHoyId) await updateDoc(doc(db, 'atendidosHoy', factura.entradaHoyId), { facturado: true }).catch(() => {});
    mensaje(msg, `Factura ${numero} guardada.`, 'ok');
    limpiarFactura();
    abrirFactura(numero);
  } catch (err) {
    console.error(err);
    mensaje(msg, 'No se pudo guardar: ' + err.message, 'error');
  } finally {
    $('botonEmitir').disabled = false;
  }
});

// ------------------------------------------------------------
//  Listado de facturas
// ------------------------------------------------------------
function filaFactura(f) {
  return `<tr>
    <td class="mono">${esc(f.numero)}</td><td>${fechaCorta(f.fecha)}</td>
    <td>${esc(f.cliente?.nombreCompleto)}</td><td class="der mono">${dinero(f.totales?.total)}</td>
    <td><span class="estado ${esc(f.estado)}">${esc(f.estado)}</span></td>
    <td><div class="acciones-fila"><button class="boton mini" data-ver="${esc(f.id)}">Ver</button></div></td></tr>`;
}
const cabeceraFacturas = '<thead><tr><th>#</th><th>Fecha</th><th>Cliente</th><th class="der">Total</th><th>Estado</th><th></th></tr></thead>';

function renderFacturas() {
  const est = $('filtroEstado').value, desde = $('filtroDesde').value, hasta = $('filtroHasta').value;
  const t = $('filtroTexto').value.trim().toLowerCase();
  const lista = estado.facturas.filter((f) =>
    (!est || f.estado === est) && (!desde || f.fecha >= desde) && (!hasta || f.fecha <= hasta) &&
    (!t || [f.numero, f.cliente?.nombreCompleto, f.cliente?.identificacion].some((x) => (x || '').toLowerCase().includes(t))));
  const suma = lista.filter((f) => f.estado !== 'ANULADA').reduce((s, f) => s + (f.totales?.total || 0), 0);
  $('resumenFacturas').textContent = `${lista.length} factura${lista.length === 1 ? '' : 's'} · Total (sin anuladas): ${dinero(suma)}`;
  $('tablaFacturas').innerHTML = lista.length ? cabeceraFacturas + '<tbody>' + lista.map(filaFactura).join('') + '</tbody>'
    : '<tr><td class="vacio">No hay facturas con esos filtros.</td></tr>';
}
['filtroEstado', 'filtroDesde', 'filtroHasta', 'filtroTexto'].forEach((id) => $(id).addEventListener('input', renderFacturas));

function renderInicio() {
  const hoy = hoyISO(), mes = hoy.slice(0, 7);
  const validas = estado.facturas.filter((f) => f.estado !== 'ANULADA');
  const deHoy = validas.filter((f) => f.fecha === hoy);
  const delMes = validas.filter((f) => f.fecha?.startsWith(mes));
  const s = (arr, k) => arr.reduce((a, f) => a + (f.totales?.[k] || 0), 0);
  $('kpiHoy').textContent = dinero(s(deHoy, 'total')); $('kpiHoyN').textContent = `${deHoy.length} factura${deHoy.length === 1 ? '' : 's'}`;
  $('kpiMes').textContent = dinero(s(delMes, 'total')); $('kpiMesN').textContent = `${delMes.length} factura${delMes.length === 1 ? '' : 's'}`;
  $('kpiIva').textContent = dinero(s(delMes, 'iva'));
  $('kpiClientes').textContent = estado.clientes.length;
  const ult = estado.facturas.slice(0, 6);
  $('tablaUltimas').innerHTML = ult.length ? cabeceraFacturas + '<tbody>' + ult.map(filaFactura).join('') + '</tbody>'
    : '<tr><td class="vacio">Todavía no hay facturas. ¡Haz la primera!</td></tr>';
}

document.addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-ver]'); if (b) abrirFactura(b.dataset.ver);
});

// ------------------------------------------------------------
//  Ver factura (RIDE), XML, anular
// ------------------------------------------------------------
let facturaAbierta = null;
function abrirFactura(id) {
  // La factura recién creada puede tardar un instante en llegar por la escucha
  const f = estado.facturas.find((x) => x.id === id);
  if (!f) { setTimeout(() => abrirFactura(id), 300); return; }
  facturaAbierta = f;
  const e = f.emisor || estado.emisor || {};
  const t = f.totales;
  const forma = FORMAS_PAGO.find((x) => x.codigo === f.formaPago)?.nombre || f.formaPago;
  const rimpe = e.rimpe === 'popular' ? 'CONTRIBUYENTE NEGOCIO POPULAR - RÉGIMEN RIMPE' : e.rimpe === 'emprendedor' ? 'CONTRIBUYENTE RÉGIMEN RIMPE' : '';
  $('ride').innerHTML = `
    ${f.estado === 'ANULADA' ? '<div class="marca-agua">ANULADA</div>' : ''}
    ${f.ambiente !== '2' ? '<div class="marca-agua">AMBIENTE DE PRUEBAS — SIN VALOR TRIBUTARIO</div>' : ''}
    <div class="ride-cabecera">
      <div class="ride-caja">
        <h3>${esc(e.nombreComercial || e.razonSocial)}</h3>
        <p><strong>${esc(e.razonSocial)}</strong></p>
        <p>Matriz: ${esc(e.dirMatriz)}</p>
        ${e.dirEstablecimiento ? `<p>Sucursal: ${esc(e.dirEstablecimiento)}</p>` : ''}
        <p>Obligado a llevar contabilidad: ${esc(e.obligadoContabilidad || 'NO')}</p>
        ${rimpe ? `<p><strong>${rimpe}</strong></p>` : ''}
      </div>
      <div class="ride-caja">
        <p><strong>R.U.C.:</strong> ${esc(e.ruc)}</p>
        <h3>FACTURA</h3>
        <p><strong>No.</strong> <span class="mono">${esc(f.numero)}</span></p>
        <p><strong>Estado:</strong> <span class="estado ${esc(f.estado)}">${esc(f.estado)}</span></p>
        <p><strong>Ambiente:</strong> ${f.ambiente === '2' ? 'PRODUCCIÓN' : 'PRUEBAS'} · <strong>Emisión:</strong> NORMAL</p>
        <p><strong>Clave de acceso:</strong></p><p class="clave">${esc(f.claveAcceso)}</p>
      </div>
    </div>
    <div class="ride-caja">
      <p><strong>Cliente:</strong> ${esc(f.cliente.nombreCompleto)} &nbsp; <strong>${esc(f.cliente.tipoIdentificacion)}:</strong> ${esc(f.cliente.identificacion)}</p>
      <p><strong>Fecha de emisión:</strong> ${fechaCorta(f.fecha)} ${f.cliente.direccion ? ` &nbsp; <strong>Dirección:</strong> ${esc(f.cliente.direccion)}` : ''}</p>
    </div>
    <table>
      <thead><tr><th>Código</th><th>Cant.</th><th>Descripción</th><th>P. unitario</th><th>Desc.</th><th>Total</th></tr></thead>
      <tbody>${t.detalles.map((d) => `<tr><td>${esc(d.codigo || '')}</td><td class="der">${d.cantidad}</td><td>${esc(d.descripcion)}</td>
        <td class="der">${Number(d.precioUnitario).toFixed(4)}</td><td class="der">${Number(d.descuento).toFixed(2)}</td><td class="der">${Number(d.base).toFixed(2)}</td></tr>`).join('')}</tbody>
    </table>
    <div class="ride-pie">
      <div>
        <table><thead><tr><th>Forma de pago</th><th>Valor</th></tr></thead><tbody><tr><td>${esc(forma)}</td><td class="der">${Number(t.total).toFixed(2)}</td></tr></tbody></table>
        <table><thead><tr><th colspan="2">Información adicional</th></tr></thead><tbody>
          ${f.cliente.telefono ? `<tr><td>Teléfono</td><td>${esc(f.cliente.telefono)}</td></tr>` : ''}
          ${f.cliente.correo ? `<tr><td>Email</td><td>${esc(f.cliente.correo)}</td></tr>` : ''}
          ${f.observacion ? `<tr><td>Observación</td><td>${esc(f.observacion)}</td></tr>` : ''}
        </tbody></table>
      </div>
      <table class="ride-totales"><tbody>
        ${t.porTarifa.map((g) => `<tr><td>SUBTOTAL ${tarifaPorCodigo(g.codigoIva).nombre.toUpperCase()}</td><td class="der">${Number(g.base).toFixed(2)}</td></tr>`).join('')}
        <tr><td>SUBTOTAL SIN IMPUESTOS</td><td class="der">${Number(t.subtotal).toFixed(2)}</td></tr>
        <tr><td>DESCUENTO</td><td class="der">${Number(t.totalDescuento).toFixed(2)}</td></tr>
        ${t.porTarifa.filter((g) => g.tarifa > 0).map((g) => `<tr><td>IVA ${g.tarifa}%</td><td class="der">${Number(g.iva).toFixed(2)}</td></tr>`).join('')}
        <tr><td>PROPINA</td><td class="der">${Number(t.propina || 0).toFixed(2)}</td></tr>
        <tr><td><strong>VALOR TOTAL</strong></td><td class="der"><strong>${Number(t.total).toFixed(2)}</strong></td></tr>
      </tbody></table>
    </div>`;
  $('botonAnular').hidden = f.estado === 'ANULADA';
  if (!$('dialogoFactura').open) $('dialogoFactura').showModal();
}
$('botonCerrarDialogo').addEventListener('click', () => $('dialogoFactura').close());
$('botonImprimir').addEventListener('click', () => window.print());
$('botonXml').addEventListener('click', () => {
  if (!facturaAbierta) return;
  const blob = new Blob([facturaAbierta.xml], { type: 'application/xml' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `factura-${facturaAbierta.numero}.xml`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
$('botonAnular').addEventListener('click', async () => {
  const f = facturaAbierta; if (!f) return;
  const aviso = f.estado === 'AUTORIZADO'
    ? `¿Marcar la factura ${f.numero} como ANULADA?\n\nComo ya está autorizada, también debes anularla en SRI en Línea (o emitir una nota de crédito).`
    : `¿Marcar la factura ${f.numero} como ANULADA? Ya no contará en tus ventas.`;
  if (!confirm(aviso)) return;
  await updateDoc(doc(db, 'facturas', f.id), { estado: 'ANULADA', anuladaEn: serverTimestamp() });
  $('dialogoFactura').close();
});

// ------------------------------------------------------------
//  Atención de hoy
// ------------------------------------------------------------
async function limpiarHoyAnterior() {
  try {
    const hoy = hoyISO();
    const todos = await getDocs(refs.hoy);
    await Promise.all(todos.docs.filter((d) => d.data().fecha !== hoy).map((d) => deleteDoc(d.ref)));
  } catch (err) { console.error('No se pudo limpiar la lista de días anteriores:', err); }
}
function renderHoy() {
  $('fechaHoy').textContent = new Date().toLocaleDateString('es-EC', { weekday: 'long', day: 'numeric', month: 'long' });
  const total = estado.hoy.reduce((s, e) => s + (Number(e.montoConsumo) || 0), 0);
  $('totalHoy').textContent = `Total del día: ${dinero(total)}`;
  $('listaHoy').innerHTML = estado.hoy.length ? estado.hoy.map((e) => `
    <div class="fila-hoy ${e.facturado ? 'facturado' : ''}">
      <label><input type="checkbox" data-facturado="${e.id}" ${e.facturado ? 'checked' : ''}/>
        <span><strong>${esc(e.nombreCompleto)}</strong> <small>${esc(e.identificacion || '')}</small></span></label>
      <span>$</span><input class="monto" type="number" min="0" step="0.01" data-monto="${e.id}" value="${e.montoConsumo || ''}" placeholder="0.00"/>
      <button type="button" class="boton mini primario" data-facturar-hoy="${e.id}" ${e.facturado ? 'disabled' : ''}>Facturar</button>
      <button type="button" class="quitar" data-quitar-hoy="${e.id}" title="Quitar">✕</button>
    </div>`).join('') : '<p class="vacio">Aún no has agregado clientes a la lista de hoy.</p>';
}
$('listaHoy').addEventListener('change', async (ev) => {
  const t = ev.target;
  if (t.dataset.facturado) await updateDoc(doc(db, 'atendidosHoy', t.dataset.facturado), { facturado: t.checked });
  if (t.dataset.monto) { const v = parseFloat(t.value); await updateDoc(doc(db, 'atendidosHoy', t.dataset.monto), { montoConsumo: isNaN(v) ? 0 : v }); }
});
$('listaHoy').addEventListener('click', async (ev) => {
  const q = ev.target.dataset.quitarHoy, f = ev.target.dataset.facturarHoy;
  if (q) await deleteDoc(doc(db, 'atendidosHoy', q));
  if (f) {
    const e = estado.hoy.find((x) => x.id === f);
    const c = estado.clientes.find((x) => x.id === e.clienteId);
    if (!c) return alert('Ese cliente ya no existe en Clientes.');
    limpiarFactura();
    elegirCliente(c);
    factura.entradaHoyId = e.id;
    if (Number(e.montoConsumo) > 0) {
      factura.items.push({ codigo: 'CONSUMO', descripcion: 'Consumo de alimentos', cantidad: 1,
        precioUnitario: precioSinIva(e.montoConsumo, '4'), descuento: 0, codigoIva: '4' });
    }
    renderItems();
    location.hash = '#/nueva';
  }
});

// ------------------------------------------------------------
//  Reportes
// ------------------------------------------------------------
let ultimoReporte = [];
(function fechasReporte() {
  const h = hoyISO();
  $('repDesde').value = h.slice(0, 8) + '01';
  $('repHasta').value = h;
})();
$('botonReporte').addEventListener('click', async () => {
  const desde = $('repDesde').value, hasta = $('repHasta').value;
  if (!desde || !hasta || desde > hasta) return alert('Revisa el rango de fechas.');
  $('botonReporte').disabled = true;
  try {
    const snap = await getDocs(query(refs.facturas, where('fecha', '>=', desde), where('fecha', '<=', hasta)));
    const facturas = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((f) => f.estado !== 'ANULADA')
      .sort((a, b) => a.numero.localeCompare(b.numero));
    ultimoReporte = facturas;
    const s = (k) => facturas.reduce((a, f) => a + (f.totales?.[k] || 0), 0);
    const kpis = [['Facturas', facturas.length, false], ['Subtotal', s('subtotal'), true], ['IVA', s('iva'), true], ['Total vendido', s('total'), true]];
    $('kpiReporte').innerHTML = kpis.map(([k, v, m]) => `<div class="kpi"><span>${k}</span><strong>${m ? dinero(v) : v}</strong></div>`).join('');

    const porDia = {};
    facturas.forEach((f) => (porDia[f.fecha] = (porDia[f.fecha] || 0) + f.totales.total));
    const dias = Object.keys(porDia).sort();
    const max = Math.max(1, ...Object.values(porDia));
    $('graficoDias').innerHTML = dias.length ? dias.map((d) =>
      `<div class="barra-grafico" style="height:${(porDia[d] / max) * 100}%" title="${fechaCorta(d)}: ${dinero(porDia[d])}"><span>${d.slice(8)}</span></div>`).join('')
      : '<p class="vacio">Sin ventas en ese rango.</p>';

    const prod = {};
    facturas.forEach((f) => f.totales.detalles.forEach((d) => {
      const k = d.descripcion;
      prod[k] = prod[k] || { cantidad: 0, total: 0 };
      prod[k].cantidad += d.cantidad; prod[k].total += d.base + d.iva;
    }));
    const top = Object.entries(prod).sort((a, b) => b[1].total - a[1].total).slice(0, 10);
    $('tablaTop').innerHTML = top.length ? '<thead><tr><th>Producto</th><th class="der">Cant.</th><th class="der">Total</th></tr></thead><tbody>' +
      top.map(([n, v]) => `<tr><td>${esc(n)}</td><td class="der">${v.cantidad}</td><td class="der mono">${dinero(v.total)}</td></tr>`).join('') + '</tbody>'
      : '<tr><td class="vacio">Sin datos.</td></tr>';
    $('botonCsv').disabled = !facturas.length;
  } catch (err) {
    alert('No se pudo generar el reporte: ' + err.message);
  } finally {
    $('botonReporte').disabled = false;
  }
});
$('botonCsv').addEventListener('click', () => {
  const col = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const filas = [['Numero', 'Fecha', 'Cliente', 'Identificacion', 'Subtotal', 'IVA', 'Total', 'Estado', 'Clave de acceso']]
    .concat(ultimoReporte.map((f) => [f.numero, fechaCorta(f.fecha), f.cliente.nombreCompleto, f.cliente.identificacion,
      f.totales.subtotal.toFixed(2), f.totales.iva.toFixed(2), f.totales.total.toFixed(2), f.estado, "'" + f.claveAcceso]));
  const csv = '﻿' + filas.map((r) => r.map(col).join(';')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `ventas_${$('repDesde').value}_a_${$('repHasta').value}.csv`;
  a.click();
});

// Primer pintado
renderItems();
actualizarNumeroPrevio();
