/**
 * Pruebas de los servicios web (rutas, errores y permisos). SOLO contra la copia local: crea un pedido de prueba.
 *   node scripts/pruebas-servicios.js [archivo-de-resultados.json]
 * Las cuentas son las de la semilla (services/auth-service/prisma/seed.ts); se pueden cambiar con CLAVE_<usuario>.
 */
const fs = require('fs');
const path = require('path');

const PUERTOS = { auth: 3001, catalogo: 3002, maridaje: 3003, comandas: 3004, inventario: 3005, analitica: 3006 };
const semilla = fs.readFileSync(path.join(__dirname, '..', 'services/auth-service/prisma/seed.ts'), 'utf8');
function clave(usuario) {
  const propia = process.env['CLAVE_' + usuario.toUpperCase()];
  return propia ?? semilla.match(new RegExp(`email: '${usuario}@tacama\\.pe',\\s*password: '([^']+)'`))[1];
}

async function pedir(servicio, ruta, { method = 'GET', body, token, idioma } = {}) {
  const r = await fetch(`http://localhost:${PUERTOS[servicio]}/api/v1${ruta}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(idioma ? { 'Accept-Language': idioma } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const json = await r.json().catch(() => ({}));
  return { status: r.status, json, data: json.data ?? json };
}

const resultados = [];
/** Registra un caso: pasa si el estado HTTP es el esperado y, si se indica, también se cumple la comprobación. */
async function caso(servicio, descripcion, ruta, esperado, opciones = {}, comprobar) {
  let r, ok = false, detalle = '';
  try {
    r = await pedir(servicio, ruta, opciones);
    ok = [].concat(esperado).includes(r.status);
    if (ok && comprobar) ok = !!comprobar(r);
    if (!ok) detalle = JSON.stringify(r.json).slice(0, 200);
  } catch (e) { detalle = e.message; }
  resultados.push({ id: `SW-${String(resultados.length + 1).padStart(2, '0')}`, servicio, descripcion, metodo: opciones.method ?? 'GET', ruta: ruta.split('?')[0], esperado: [].concat(esperado).join('/'), obtenido: r?.status ?? 'sin respuesta', aprobado: ok, detalle });
  return r;
}

async function entrar(usuario) {
  const r = await pedir('auth', '/auth/login', { method: 'POST', body: { email: `${usuario}@tacama.pe`, password: clave(usuario) } });
  const token = r.data.accessToken ?? r.data.access_token ?? r.data.token;
  if (!token) throw new Error(`No se pudo iniciar sesión como ${usuario} (HTTP ${r.status})`);
  return token;
}

(async () => {
  // ── Autenticación y mesas ──
  await caso('auth', 'Inicio de sesión correcto', '/auth/login', 200, { method: 'POST', body: { email: 'mozo1@tacama.pe', password: clave('mozo1') } });
  await caso('auth', 'Contraseña incorrecta rechazada', '/auth/login', 401, { method: 'POST', body: { email: 'mozo1@tacama.pe', password: 'incorrecta-123' } });
  const [mozo, admin, sommelier, almacen, cocina, jefe] = await Promise.all(['mozo1', 'admin', 'sommelier', 'almacen', 'cocina', 'jefe'].map(entrar));
  await caso('auth', 'Perfil con sesión', '/auth/me', 200, { token: mozo });
  await caso('auth', 'Perfil sin sesión rechazado', '/auth/me', 401);
  await caso('auth', 'El administrador lista las cuentas', '/auth/usuarios', 200, { token: admin });
  await caso('auth', 'Un mozo no puede listar cuentas', '/auth/usuarios', 403, { token: mozo });
  const mesas = await caso('auth', 'El personal lista las mesas', '/mesas', 200, { token: mozo });
  await caso('auth', 'Lista de mesas sin sesión rechazada', '/mesas', 401);
  await caso('auth', 'Código QR inexistente', '/mesas/QR-MESA-999/sesion', 404);
  const mesa = mesas.data.find((m) => m.numero === 1);
  const otraMesa = mesas.data.find((m) => m.numero === 2);
  const qr = (m) => m.codigoQR ?? m.codigoQr;
  await caso('auth', 'Abrir mesa sin sesión rechazado', `/mesas/${mesa.id}/apertura`, 401, { method: 'PATCH', body: { abierta: true } });
  await caso('auth', 'El mozo abre la mesa', `/mesas/${mesa.id}/apertura`, 200, { method: 'PATCH', token: mozo, body: { abierta: true } });
  const sesion = await caso('auth', 'El comensal obtiene su sesión por QR', `/mesas/${qr(mesa)}/sesion`, 200);
  const sesion2 = await pedir('auth', `/mesas/${qr(otraMesa)}/sesion`);
  const tokenMesa = sesion.data.tokenMesa;
  const tokenOtra = sesion2.data.tokenMesa;

  // ── Carta ──
  const carta = await caso('catalogo', 'Carta en español', '/carta', 200, {}, (r) => r.data.length > 0);
  await caso('catalogo', 'Carta en inglés', '/carta', 200, { idioma: 'en' }, (r) => r.data[0].idioma === 'en');
  const plato = carta.data.find((p) => p.codigoInterno === 'TAC-001') ?? carta.data[0];
  await caso('catalogo', 'Detalle de un plato', `/platos/${plato.id}`, 200);
  await caso('catalogo', 'Plato inexistente', '/platos/no-existe', 404);
  await caso('catalogo', 'Administrar carta sin permiso', '/admin/platos', 403, { token: mozo });
  await caso('catalogo', 'El administrador ve la carta de gestión', '/admin/platos', 200, { token: admin });

  // ── Maridaje ──
  await caso('maridaje', 'Recomendación de maridaje (máximo 3)', `/maridajes?plato=${plato.codigoInterno}`, 200, {}, (r) => r.data.length > 0 && r.data.length <= 3);
  await caso('maridaje', 'Recomendación sin indicar el plato', '/maridajes', 400);
  await caso('maridaje', 'Catálogo de etiquetas', '/etiquetas', 200, {}, (r) => r.data.length > 0);
  await caso('maridaje', 'Guion del mozo sin etiqueta', '/maridajes/guion', 400, { token: mozo });
  const reglas = await caso('maridaje', 'El sommelier lista las reglas', '/reglas-maridaje', 200, { token: sommelier });
  await caso('maridaje', 'Un mozo no puede ver las reglas', '/reglas-maridaje', 403, { token: mozo });
  await caso('maridaje', 'Respuesta a una sugerencia sin sesión', '/maridajes/respuesta', 403, { method: 'POST', body: { reglaId: reglas.data[0].id, sesionMesaId: 'prueba', respuesta: 'ACEPTADA' } });
  await caso('maridaje', 'Respuesta a una sugerencia no válida', '/maridajes/respuesta', 400, { method: 'POST', token: tokenMesa, body: { reglaId: reglas.data[0].id, sesionMesaId: 'prueba', respuesta: 'OTRA' } });
  await caso('maridaje', 'El comensal rechaza una sugerencia', '/maridajes/respuesta', 201, { method: 'POST', token: tokenMesa, body: { reglaId: reglas.data[0].id, sesionMesaId: 'prueba', respuesta: 'RECHAZADA' } });
  await caso('maridaje', 'Resumen de respuestas (RF08)', '/reglas-maridaje/respuestas', 200, { token: sommelier }, (r) => r.data.total > 0);

  // ── Inventario ──
  const existencias = await caso('inventario', 'Lista de existencias', '/existencias/todas', 200, {}, (r) => r.data.length > 0);
  const [e1, e2] = existencias.data;
  await caso('inventario', 'Existencia de una etiqueta', `/existencias?etiqueta=${e1.sku}`, 200);
  await caso('inventario', 'Etiqueta inexistente', '/existencias?etiqueta=NO-EXISTE', 404);
  await caso('inventario', 'Consulta sin etiqueta', '/existencias', 400);
  await caso('inventario', 'Varias etiquetas en una llamada', `/existencias/lote?etiquetas=${e1.sku},${e2.sku},NO-EXISTE`, 200, {}, (r) => r.data.length === 2);
  await caso('inventario', 'Lote vacío rechazado', '/existencias/lote?etiquetas=', 400);
  await caso('inventario', 'Cambiar stock sin permiso', `/existencias/${e1.sku}`, 403, { method: 'PUT', token: mozo, body: { stockActual: 1 } });
  await caso('inventario', 'Reserva sin credencial de servicio', '/existencias/reservas', 403, { method: 'POST', body: { comandaId: 'x', items: [] } });
  await caso('inventario', 'Movimiento no válido', '/existencias/movimientos', 400, { method: 'POST', token: almacen, body: { etiquetaId: e1.etiquetaId, tipo: 'OTRO', cantidad: 1 } });

  // ── Comandas: flujo completo ──
  const item = { platoId: plato.id, platoNombre: plato.nombre, precioUnit: plato.precioBase, cantidad: 1 };
  const nueva = { mesaId: mesa.id, sesionMesaId: tokenMesa.slice(-32), items: [item] };
  await caso('comandas', 'Pedido sin platos rechazado', '/comandas', 400, { method: 'POST', body: { ...nueva, items: [] } });
  const comanda = await caso('comandas', 'Crear el pedido', '/comandas', 201, { method: 'POST', token: tokenMesa, body: nueva });
  const id = comanda.data.id;
  await caso('comandas', 'Confirmar sin declarar alergias (RN01)', `/comandas/${id}`, 400, { method: 'PATCH', token: tokenMesa, body: { estado: 'PENDIENTE' } });
  await caso('comandas', 'Declarar alergias con consentimiento', `/comandas/${id}/restricciones`, 201, { method: 'POST', token: tokenMesa, body: { alergenos: [], consentimiento: true } });
  await caso('comandas', 'Enviar el pedido a cocina', `/comandas/${id}`, 200, { method: 'PATCH', token: tokenMesa, body: { estado: 'PENDIENTE' } });
  await caso('comandas', 'Otra mesa no puede ver el pedido', `/comandas/${id}`, 403, { token: tokenOtra });
  await caso('comandas', 'Lista de pedidos sin sesión', '/comandas', 401);
  await caso('comandas', 'El personal lista los pedidos', '/comandas', 200, { token: cocina });
  await caso('comandas', 'Cocina empieza la preparación', `/comandas/${id}`, 200, { method: 'PATCH', token: cocina, body: { estado: 'EN_PREPARACION' } });
  await caso('comandas', 'Cocina marca el pedido listo', `/comandas/${id}`, 200, { method: 'PATCH', token: cocina, body: { estado: 'LISTA' } });
  await caso('comandas', 'Cocina no puede marcar la entrega', `/comandas/${id}`, 403, { method: 'PATCH', token: cocina, body: { estado: 'ENTREGADA' } });
  await caso('comandas', 'El mozo toma la mesa', `/comandas/${id}/atender`, [200, 201], { method: 'POST', token: mozo });
  await caso('comandas', 'El mozo confirma la entrega', `/comandas/${id}`, 200, { method: 'PATCH', token: mozo, body: { estado: 'ENTREGADA' } });
  await caso('comandas', 'El comensal califica el servicio', '/valoraciones', 201, { method: 'POST', token: tokenMesa, body: { comandaId: id, mesaId: mesa.id, puntuacion: 5 } });
  await caso('comandas', 'El comensal pide la cuenta', `/comandas/${id}/cuenta`, 200, { method: 'POST', token: tokenMesa, body: { metodoPago: 'TARJETA' } });
  await caso('comandas', 'El mozo cobra y cierra la mesa', `/comandas/${id}/cerrar`, 200, { method: 'POST', token: mozo });

  // ── Analítica y auditoría ──
  await caso('analitica', 'Indicadores para jefatura', '/indicadores/kpis', 200, { token: jefe });
  await caso('analitica', 'Indicadores sin sesión', '/indicadores/kpis', [401, 403]);
  await caso('analitica', 'Indicadores sin permiso (mozo)', '/indicadores/venta-cruzada', 403, { token: mozo });
  await caso('analitica', 'Auditoría para el administrador', '/auditoria?limit=5', 200, { token: admin });
  await caso('analitica', 'Registrar auditoría sin ser un servicio', '/auditoria', 403, { method: 'POST', body: { entidad: 'x', accion: 'y' } });

  await pedir('auth', `/mesas/${mesa.id}/apertura`, { method: 'PATCH', token: mozo, body: { abierta: false } });

  for (const r of resultados) console.log(`${r.aprobado ? 'OK   ' : 'FALLA'} ${r.id} ${r.servicio.padEnd(10)} ${r.descripcion} [esperado ${r.esperado}, obtenido ${r.obtenido}]${r.aprobado ? '' : ' ' + r.detalle}`);
  const aprobados = resultados.filter((r) => r.aprobado).length;
  console.log(`\n${aprobados} de ${resultados.length} casos aprobados`);
  if (process.argv[2]) fs.writeFileSync(process.argv[2], JSON.stringify(resultados, null, 1));
  process.exitCode = aprobados === resultados.length ? 0 : 1;
})().catch((e) => { console.error('No se pudo ejecutar:', e.message); process.exitCode = 1; });
