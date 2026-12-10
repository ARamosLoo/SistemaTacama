/**
 * Prueba real: una sola botella y dos mesas a la vez.
 * También comprueba el tope por mesa, la liberación por bodega y que GET /mesas exija sesión.
 *
 * Requiere los servicios en localhost (auth 3001, catálogo 3002, maridaje 3003, comandas 3004, inventario 3005)
 * con datos de seed. Para probar el vencimiento, inventario debe arrancar con APARTADO_CARRITO_MS=6000.
 *
 *   node scripts/prueba-ultima-botella.js
 *
 * Usa solo localhost: modifica el stock de la etiqueta de prueba.
 */
const url = (puerto, ruta) => `http://localhost:${puerto}/api/v1${ruta}`;
const SKU = process.env.SKU ?? 'TIN-DMT';
const RONDAS = Number(process.env.RONDAS ?? 25);
const VENCE_MS = Number(process.env.APARTADO_CARRITO_MS ?? 0); // 0: no se espera el vencimiento

async function pedir(puerto, ruta, { method = 'GET', body, token } = {}) {
  const r = await fetch(url(puerto, ruta), {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, json: await r.json().catch(() => ({})) };
}

let fallos = 0;
const comprobar = (nombre, ok, detalle = '') => {
  console.log(`${ok ? 'OK   ' : 'FALLA'} ${nombre}${detalle ? ` — ${detalle}` : ''}`);
  if (!ok) fallos++;
};
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const login = await pedir(3001, '/auth/login', { method: 'POST', body: { email: 'admin@tacama.pe', password: process.env.CLAVE_ADMIN ?? 'Admin2024!' } });
  const admin = login.json.accessToken;
  if (!admin) throw new Error(`No se pudo ingresar como administrador de prueba (${login.status})`);

  // Solo una mesa abierta por el personal recibe pedidos
  for (const m of (await pedir(3001, '/mesas', { token: admin })).json.data) {
    await pedir(3001, `/mesas/${m.id}/apertura`, { method: 'PATCH', token: admin, body: { abierta: true } });
  }

  const mesa = async (n) => {
    const r = await pedir(3001, `/mesas/QR-MESA-00${n}/sesion`);
    const d = r.json.data ?? r.json;
    return { token: d.tokenMesa, mesaId: d.mesaId, sesion: d.tokenMesa.slice(-32), nombre: `Mesa ${n}` };
  };
  const A = await mesa(1);
  const A2 = await mesa(1); // segundo celular de la mesa 1
  const B = await mesa(2);
  const stockInicial = (await pedir(3005, `/existencias?etiqueta=${SKU}`)).json.data.stockActual;

  const fijarStock = (n) => pedir(3005, `/existencias/${SKU}`, { method: 'PUT', token: admin, body: { stockActual: n, motivo: 'Prueba última botella' } });
  const stock = async () => (await pedir(3005, `/existencias?etiqueta=${SKU}`)).json.data.stockActual;
  const apartar = (m, cantidad) => pedir(3005, '/existencias/apartados/mesa', { method: 'PUT', token: m.token, body: { etiquetaId: SKU, cantidad } });
  const loQueVe = async (m) => (await pedir(3005, '/existencias/todas', { token: m.token })).json.data.find((x) => x.sku === SKU);
  const liberar = () => Promise.all([apartar(A, 0), apartar(A2, 0), apartar(B, 0)]);

  // Crea una comanda en borrador con una botella y las alergias declaradas
  const borrador = async (m) => {
    const c = await pedir(3004, '/comandas', {
      method: 'POST',
      body: {
        claveIdempotencia: `prueba-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        mesaId: m.mesaId, sesionMesaId: m.sesion, mayorEdad: true,
        items: [{ platoId: SKU, platoNombre: 'Botella de prueba', precioUnit: 125, cantidad: 1, esAlcohol: true, etiquetaId: SKU, etiquetaNombre: 'Botella de prueba' }],
      },
    });
    if (!c.json.data?.id) throw new Error(`No se creó la comanda: ${c.status} ${JSON.stringify(c.json)}`);
    const id = c.json.data.id;
    await pedir(3004, `/comandas/${id}/restricciones`, { method: 'POST', body: { alergenos: [], consentimiento: false, versionTerminos: '2026-10' } });
    return id;
  };
  const confirmar = (id) => pedir(3004, `/comandas/${id}`, { method: 'PATCH', body: { estado: 'PENDIENTE' } });

  console.log(`\n1. Dos mesas meten la última botella al carrito al mismo tiempo (${RONDAS} rondas)`);
  await fijarStock(1);
  let exactos = 0;
  for (let i = 0; i < RONDAS; i++) {
    await liberar();
    const r = await Promise.all([apartar(A, 1), apartar(B, 1)]);
    const codigos = r.map((x) => x.status).sort().join(',');
    if (codigos === '200,409') exactos++;
  }
  comprobar('solo una mesa logra apartarla en cada ronda', exactos === RONDAS, `${exactos}/${RONDAS}`);

  console.log('\n2. Mientras una la tiene en el carrito, para la otra "desaparece"');
  await liberar();
  await apartar(A, 1);
  const veB = await loQueVe(B);
  const veA = await loQueVe(A);
  comprobar('la mesa 2 ve 0 botellas libres', veB.libres === 0, `libres ${veB.libres}`);
  comprobar('la mesa 1 no se descuenta a sí misma', veA.libres === 1, `libres ${veA.libres}`);
  comprobar('el otro celular de la mesa 1 no queda bloqueado', (await apartar(A2, 1)).status === 200);
  await apartar(A2, 0);
  comprobar('el stock físico no se toca', (await stock()) === 1);

  console.log('\n3. La mesa sin apartado intenta comprarla igual');
  const cb = await borrador(B);
  const intentoB = await confirmar(cb);
  comprobar('su pedido se rechaza (CMD_023)', intentoB.status === 409 && intentoB.json.codigo === 'CMD_023', `${intentoB.status} ${intentoB.json.codigo ?? ''}`);
  const ca = await borrador(A);
  const intentoA = await confirmar(ca);
  comprobar('la mesa que la apartó sí la compra', intentoA.status === 200, String(intentoA.status));
  comprobar('el stock queda en 0', (await stock()) === 0);

  console.log(`\n4. Sin apartado previo, dos mesas confirman la última a la vez (${RONDAS} rondas)`);
  let unico = 0;
  let nuncaNegativo = true;
  for (let i = 0; i < RONDAS; i++) {
    await liberar();
    await fijarStock(1);
    const [x, y] = await Promise.all([borrador(A), borrador(B)]);
    const r = await Promise.all([confirmar(x), confirmar(y)]);
    const codigos = r.map((z) => z.status).sort().join(',');
    const queda = await stock();
    if (codigos === '200,409' && queda === 0) unico++;
    if (queda < 0) nuncaNegativo = false;
  }
  comprobar('exactamente una compra por ronda', unico === RONDAS, `${unico}/${RONDAS}`);
  comprobar('el stock nunca queda negativo', nuncaNegativo);

  console.log('\n5. La botella vuelve a aparecer');
  await fijarStock(1);
  await liberar();
  await apartar(A, 1);
  await apartar(A, 0);
  comprobar('al quitarla del carrito, la otra mesa puede apartarla', (await apartar(B, 1)).status === 200);
  await liberar();
  await apartar(A, 1);
  comprobar('antes de vencer, la otra mesa no puede', (await apartar(B, 1)).status === 409);
  if (VENCE_MS) {
    await esperar(VENCE_MS + 800);
    comprobar(`al vencer el apartado (${VENCE_MS / 1000} s en la prueba), la otra mesa sí puede`, (await apartar(B, 1)).status === 200);
  } else console.log('--    vencimiento no probado (arranque inventario y esta prueba con APARTADO_CARRITO_MS=6000)');

  console.log('\n6. Mensajes, tope y control de la bodega');
  await liberar();
  await fijarStock(2);
  const falta = await apartar(A, 3);
  comprobar('pedir más de lo que hay no culpa a otra mesa (INV_011)', falta.json.codigo === 'INV_011' && falta.json.libres === 2, falta.json.codigo);
  await fijarStock(40);
  await apartar(A, 6);
  const tope = await apartar(A2, 1);
  comprobar('una mesa no puede acaparar (INV_012)', tope.json.codigo === 'INV_012', tope.json.codigo);
  const liberado = await pedir(3005, `/existencias/apartados/${SKU}`, { method: 'DELETE', token: admin });
  comprobar('la bodega libera los apartados', liberado.status === 200 && (await loQueVe(B)).libres === 40);

  console.log('\n7. Accesos');
  const sinToken = await pedir(3005, '/existencias/apartados/mesa', { method: 'PUT', body: { etiquetaId: SKU, cantidad: 1 } });
  comprobar('sin sesión de mesa se rechaza', sinToken.status === 403, String(sinToken.status));

  comprobar('la lista de mesas (con sus QR) exige sesión', (await pedir(3001, '/mesas')).status === 401);
  comprobar('el personal sí la ve', (await pedir(3001, '/mesas', { token: admin })).status === 200);

  await liberar();
  await fijarStock(stockInicial);
  console.log(fallos ? `\n${fallos} comprobaciones fallaron` : '\nTodas las comprobaciones pasaron');
  process.exit(fallos ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
