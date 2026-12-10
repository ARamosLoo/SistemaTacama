/** Pruebas unitarias de inventario: RN06, RN07 (idempotente), RN10 (umbrales) y alertas. */
import { createHmac } from 'crypto';
import { ExistenciasService } from '../src/existencias/existencias.service';
import { ExistenciasController } from '../src/existencias/existencias.controller';

const SECRETO = 'secreto-de-prueba';
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
function token(rol: string) {
  const h = b64({ alg: 'HS256', typ: 'JWT' }), p = b64({ sub: 'u1', rol, exp: Math.floor(Date.now() / 1000) + 3600 });
  return `Bearer ${h}.${p}.${createHmac('sha256', SECRETO).update(`${h}.${p}`).digest('base64url')}`;
}
const codigoDe = async (p: Promise<unknown>) => { try { await p; return null; } catch (e: any) { return e?.response?.codigo ?? e?.message; } };

/** Tabla de apartados en memoria que sí aplica los filtros: si el servicio filtra mal, la prueba falla. */
function apartadosEnMemoria() {
  let filas: any[] = [];
  const cumple = (a: any, w: any = {}) => Object.entries(w).every(([k, v]: [string, any]) => {
    if (v && typeof v === 'object') {
      if ('gt' in v) return a[k] > v.gt;
      if ('lte' in v) return a[k] <= v.lte;
      if ('not' in v) return a[k] !== v.not;
    }
    return a[k] === v;
  });
  return {
    filas: () => filas,
    findMany: jest.fn(async ({ where }: any = {}) => filas.filter((a) => cumple(a, where))),
    deleteMany: jest.fn(async ({ where }: any = {}) => {
      const antes = filas.length;
      filas = filas.filter((a) => !cumple(a, where));
      return { count: antes - filas.length };
    }),
    upsert: jest.fn(async ({ where, create, update }: any) => {
      const k = where.etiquetaId_sesion;
      const previo = filas.find((a) => a.etiquetaId === k.etiquetaId && a.sesion === k.sesion);
      if (previo) Object.assign(previo, update);
      else filas.push({ ...create });
    }),
  };
}

function crear() {
  const prisma: any = {
    apartadoCarrito: apartadosEnMemoria(),
    $queryRaw: jest.fn().mockResolvedValue([{ uno: 1, abierta: true }]),
    etiqueta: { findFirst: jest.fn().mockResolvedValue({ id: 'e1' }), update: jest.fn() },
    existencia: { findUnique: jest.fn(), update: jest.fn(), updateMany: jest.fn().mockResolvedValue({ count: 1 }), findMany: jest.fn().mockResolvedValue([]) },
    movimientoInventario: { create: jest.fn(), findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
  };
  prisma.$transaction = jest.fn((fn: any) => fn(prisma));
  return { svc: new ExistenciasService(prisma), prisma };
}
const existencia = (stock: number, extra: object = {}) => ({ etiquetaId: 'e1', stockActual: stock, etiqueta: { nombre: 'Blanco', tipo: 'VINO', umbralMinimo: 2, activa: true, ...extra } });

describe('RN06 · descuento de existencias', () => {
  it('descuenta y registra una SALIDA trazable', async () => {
    const { svc, prisma } = crear();
    prisma.existencia.findUnique.mockResolvedValue(existencia(5));
    await svc.descontarStock({ etiquetaId: 'VIN-BL-001', cantidad: 2, comandaId: 'c1', motivo: 'Comanda confirmada' });
    expect(prisma.existencia.updateMany).toHaveBeenCalledWith({ where: { etiquetaId: 'e1', stockActual: { gte: 2 } }, data: { stockActual: { decrement: 2 } } });
    expect(prisma.movimientoInventario.create).toHaveBeenCalledWith({ data: expect.objectContaining({ tipo: 'SALIDA', cantidad: -2, comandaId: 'c1' }) });
  });
  it('rechaza si no hay stock suficiente (INV_002)', async () => {
    const { svc, prisma } = crear();
    prisma.existencia.findUnique.mockResolvedValue(existencia(1));
    expect(await codigoDe(svc.descontarStock({ etiquetaId: 'e1', cantidad: 2, comandaId: 'c1', motivo: 'x' }))).toBe('INV_002');
    expect(prisma.existencia.updateMany).not.toHaveBeenCalled();
  });
  it('si otra salida simultánea se llevó la última botella, esta se rechaza', async () => {
    const { svc, prisma } = crear();
    prisma.existencia.findUnique.mockResolvedValue(existencia(1));
    prisma.existencia.updateMany.mockResolvedValue({ count: 0 });
    expect(await codigoDe(svc.descontarStock({ etiquetaId: 'e1', cantidad: 1, comandaId: 'c2', motivo: 'x' }))).toBe('INV_002');
    expect(prisma.movimientoInventario.create).not.toHaveBeenCalled();
  });
  it('una etiqueta desconocida se ignora sin romper el flujo', async () => {
    const { svc, prisma } = crear();
    prisma.existencia.findUnique.mockResolvedValue(null);
    await expect(svc.descontarStock({ etiquetaId: 'x', cantidad: 1, comandaId: 'c1', motivo: 'x' })).resolves.toBeUndefined();
  });
});

describe('RN03 · reserva al confirmar la comanda', () => {
  const pedido = { comandaId: 'c1', items: [{ etiquetaId: 'VIN-BL-001', cantidad: 1 }, { etiquetaId: 'VIN-BL-001', cantidad: 2 }] };
  it('aparta la suma por etiqueta y deja la SALIDA', async () => {
    const { svc, prisma } = crear();
    await expect(svc.reservar(pedido)).resolves.toEqual({ reservado: true });
    expect(prisma.existencia.updateMany).toHaveBeenCalledWith({ where: { etiquetaId: 'e1', stockActual: { gte: 3 }, etiqueta: { activa: true } }, data: { stockActual: { decrement: 3 } } });
    expect(prisma.movimientoInventario.create).toHaveBeenCalledWith({ data: expect.objectContaining({ tipo: 'SALIDA', cantidad: -3, comandaId: 'c1' }) });
  });
  it('la segunda comanda sin stock se rechaza (INV_002)', async () => {
    const { svc, prisma } = crear();
    prisma.existencia.updateMany.mockResolvedValue({ count: 0 }); // la fila ya no cumple la condición
    expect(await codigoDe(svc.reservar(pedido))).toBe('INV_002');
    expect(prisma.movimientoInventario.create).not.toHaveBeenCalled();
  });
  it('un reintento o el evento posterior no descuentan dos veces', async () => {
    const { svc, prisma } = crear();
    prisma.movimientoInventario.findFirst.mockResolvedValue({ id: 'm' });
    await svc.reservar(pedido);
    prisma.existencia.findUnique.mockResolvedValue(existencia(5));
    await svc.descontarStock({ etiquetaId: 'e1', cantidad: 3, comandaId: 'c1', motivo: 'x' });
    expect(prisma.movimientoInventario.create).not.toHaveBeenCalled();
    expect(prisma.existencia.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({ data: { stockActual: { decrement: 3 } } }));
  });
});

describe('RN07 · devolución idempotente', () => {
  it('repone lo descontado por la comanda', async () => {
    const { svc, prisma } = crear();
    prisma.movimientoInventario.findMany.mockResolvedValue([{ etiquetaId: 'e1', tipo: 'SALIDA', cantidad: -2 }]);
    await svc.registrarDevolucion({ comandaId: 'c1', motivo: 'Comanda anulada' });
    expect(prisma.existencia.update).toHaveBeenCalledWith({ where: { etiquetaId: 'e1' }, data: { stockActual: { increment: 2 } } });
    expect(prisma.movimientoInventario.create).toHaveBeenCalledWith({ data: expect.objectContaining({ tipo: 'DEVOLUCION', cantidad: 2 }) });
  });
  it('no devuelve dos veces si el evento llega repetido', async () => {
    const { svc, prisma } = crear();
    prisma.movimientoInventario.findMany.mockResolvedValue([
      { etiquetaId: 'e1', tipo: 'SALIDA', cantidad: -2 },
      { etiquetaId: 'e1', tipo: 'DEVOLUCION', cantidad: 2 },
    ]);
    await svc.registrarDevolucion({ comandaId: 'c1', motivo: 'Comanda anulada' });
    expect(prisma.existencia.update).not.toHaveBeenCalled();
  });
  it('descuenta lo que el comensal ya anuló por separado', async () => {
    const { svc, prisma } = crear();
    prisma.movimientoInventario.findMany.mockResolvedValue([
      { etiquetaId: 'e1', tipo: 'SALIDA', cantidad: -3 },
      { etiquetaId: 'e1', tipo: 'ENTRADA', cantidad: 1 },
    ]);
    await svc.registrarDevolucion({ comandaId: 'c1', motivo: 'Comanda anulada' });
    expect(prisma.existencia.update).toHaveBeenCalledWith({ where: { etiquetaId: 'e1' }, data: { stockActual: { increment: 2 } } });
  });
});

describe('Consulta y alertas', () => {
  it('una etiqueta marcada como agotada se informa sin stock', async () => {
    const { svc, prisma } = crear();
    prisma.existencia.findUnique.mockResolvedValue(existencia(7, { activa: false }));
    expect((await svc.consultar('VIN-BL-001')).stockActual).toBe(0);
  });
  it('consultar una etiqueta inexistente da INV_001', async () => {
    const { svc, prisma } = crear();
    prisma.existencia.findUnique.mockResolvedValue(null);
    expect(await codigoDe(svc.consultar('x'))).toBe('INV_001');
  });
  it('el listado marca el nivel de reposición según stock y umbral', async () => {
    const { svc, prisma } = crear();
    const fila = (n: string, stock: number) => ({ etiquetaId: n.toLowerCase(), stockActual: stock, etiqueta: { nombre: n, tipo: 'VINO', umbralMinimo: 5, activa: true, codigoInterno: n } });
    prisma.existencia.findMany.mockResolvedValue([fila('A', 0), fila('B', 1), fila('C', 4), fila('D', 30)]);
    const niveles = Object.fromEntries((await svc.listarTodas()).map((x) => [x.sku, x.nivel]));
    expect(niveles).toEqual({ A: 'AGOTADO', B: 'CRITICO', C: 'BAJO', D: 'OK' });
  });
  it('valida el rango del stock y del umbral', async () => {
    const { svc, prisma } = crear();
    prisma.existencia.findUnique.mockResolvedValue(existencia(5));
    expect(await codigoDe(svc.actualizarEtiqueta('e1', { stockActual: -1 }))).toBe('INV_003');
    expect(await codigoDe(svc.actualizarEtiqueta('e1', { umbralMinimo: 5000 }))).toBe('INV_004');
  });
  it('un ajuste de stock deja un movimiento AJUSTE', async () => {
    const { svc, prisma } = crear();
    prisma.existencia.findUnique.mockResolvedValue(existencia(5));
    await svc.actualizarEtiqueta('e1', { stockActual: 9, motivo: 'Inventario físico' }, 'u1');
    expect(prisma.movimientoInventario.create).toHaveBeenCalledWith({ data: expect.objectContaining({ tipo: 'AJUSTE', cantidad: 4, usuarioId: 'u1' }) });
  });
});

describe('RN10 · umbrales de reposición solo para jefatura', () => {
  beforeEach(() => { process.env.JWT_SECRET = SECRETO; });
  afterAll(() => { delete process.env.JWT_SECRET; });
  const crearControlador = () => {
    const servicio = { actualizarEtiqueta: jest.fn().mockResolvedValue({ ok: true }) };
    return { ctl: new ExistenciasController(servicio as any), servicio };
  };
  it.each(['ALMACEN', 'SOMMELIER'])('%s no puede cambiar el umbral (INV_006)', async (rol) => {
    const { ctl } = crearControlador();
    expect(await codigoDe(ctl.actualizar('VIN-BL-001', { umbralMinimo: 3 }, token(rol)))).toBe('INV_006');
  });
  it.each(['JEFE_SALON', 'ADMINISTRADOR'])('%s sí puede cambiar el umbral', async (rol) => {
    const { ctl, servicio } = crearControlador();
    await ctl.actualizar('VIN-BL-001', { umbralMinimo: 3 }, token(rol));
    expect(servicio.actualizarEtiqueta).toHaveBeenCalled();
  });
  it('almacén sí puede ajustar el stock', async () => {
    const { ctl, servicio } = crearControlador();
    await ctl.actualizar('VIN-BL-001', { stockActual: 10 }, token('ALMACEN'));
    expect(servicio.actualizarEtiqueta).toHaveBeenCalled();
  });
  it('un mozo no puede modificar el stock (INV_005)', async () => {
    const { ctl } = crearControlador();
    expect(await codigoDe(ctl.actualizar('VIN-BL-001', { stockActual: 10 }, token('MOZO')))).toBe('INV_005');
  });
  it('sin sesión se rechaza (INV_005)', async () => {
    const { ctl } = crearControlador();
    expect(await codigoDe(ctl.actualizar('VIN-BL-001', { stockActual: 10 }, undefined))).toBe('INV_005');
  });
});

describe('RF14 y bodega', () => {
  it('al reservar deja la alerta de stock bajo y notifica a la bodega', async () => {
    const { prisma } = crear();
    const bodega: any = { consultarStockExterno: jest.fn().mockResolvedValue(null), notificarMovimiento: jest.fn().mockResolvedValue('m1') };
    const svc = new ExistenciasService(prisma, bodega);
    const aviso = jest.fn();
    (svc as any).logger = { warn: aviso, log: jest.fn() };
    prisma.existencia.findUnique.mockResolvedValue(existencia(1));
    await svc.reservar({ comandaId: 'c1', items: [{ etiquetaId: 'e1', cantidad: 1 }] });
    await new Promise((r) => setTimeout(r, 10));
    expect(aviso).toHaveBeenCalledWith(expect.stringContaining('STOCK BAJO'));
    expect(bodega.notificarMovimiento).toHaveBeenCalledWith(expect.objectContaining({ tipo: 'salida', cantidad: 1, referencia: 'c1' }));
  });
  it('si la bodega falla, la operación continúa', async () => {
    const { prisma } = crear();
    const bodega: any = { consultarStockExterno: jest.fn().mockRejectedValue(new Error('caída')), notificarMovimiento: jest.fn() };
    const svc = new ExistenciasService(prisma, bodega);
    (svc as any).logger = { warn: jest.fn(), log: jest.fn() };
    prisma.existencia.findUnique.mockResolvedValue(existencia(20));
    await expect(svc.reservar({ comandaId: 'c2', items: [{ etiquetaId: 'e1', cantidad: 1 }] })).resolves.toEqual({ reservado: true });
  });
});

describe('Apartado temporal mientras la botella está en el carrito', () => {
  const A = { mesaId: 'm1', sesion: 'cel-1' };
  const A2 = { mesaId: 'm1', sesion: 'cel-2' }; // otro celular de la misma mesa
  const B = { mesaId: 'm2', sesion: 'cel-3' };
  const conStock = (stock: number, extra: object = {}) => {
    const c = crear();
    c.prisma.existencia.findUnique.mockResolvedValue(existencia(stock, extra));
    return c;
  };
  const apartar = (svc: ExistenciasService, quien: { mesaId: string; sesion: string }, cantidad: number) =>
    svc.apartar({ ...quien, etiquetaId: 'e1', cantidad });
  afterEach(() => jest.useRealTimers());

  it('otra mesa no puede apartar la botella ya apartada (INV_009)', async () => {
    const { svc } = conStock(1);
    await apartar(svc, A, 1);
    expect(await codigoDe(apartar(svc, B, 1))).toBe('INV_009');
  });
  it('si solo falta stock, no se culpa a otra mesa (INV_011)', async () => {
    const { svc } = conStock(2);
    expect(await codigoDe(apartar(svc, A, 3))).toBe('INV_011');
  });
  it('dos celulares de la misma mesa no se bloquean entre sí', async () => {
    const { svc } = conStock(1);
    await apartar(svc, A, 1);
    expect(await codigoDe(apartar(svc, A2, 1))).toBeNull();
  });
  it('una mesa no puede acaparar: tope por etiqueta sumando sus celulares (INV_012)', async () => {
    const { svc } = conStock(40);
    await apartar(svc, A, 4);
    expect(await codigoDe(apartar(svc, A2, 3))).toBe('INV_012');
    expect(await codigoDe(apartar(svc, A2, 2))).toBeNull();
  });
  it('vence a los 5 minutos y deja de bloquear', async () => {
    jest.useFakeTimers({ now: 1_000_000 });
    const { svc } = conStock(1);
    await apartar(svc, A, 1);
    jest.setSystemTime(1_000_000 + 5 * 60 * 1000 - 1000);
    expect(await codigoDe(apartar(svc, B, 1))).toBe('INV_009');
    jest.setSystemTime(1_000_000 + 5 * 60 * 1000 + 1000);
    expect(await codigoDe(apartar(svc, B, 1))).toBeNull();
  });
  it('cantidad 0 libera', async () => {
    const { svc, prisma } = conStock(1);
    await apartar(svc, A, 1);
    await apartar(svc, A, 0);
    expect(prisma.apartadoCarrito.filas()).toHaveLength(0);
  });
  it('al confirmar no se venden las apartadas por otra mesa y se consume la propia', async () => {
    const { svc, prisma } = conStock(3);
    await apartar(svc, B, 2);
    await apartar(svc, A, 1);
    await svc.reservar({ comandaId: 'c9', ...A, items: [{ etiquetaId: 'e1', cantidad: 1 }] });
    expect(prisma.existencia.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ stockActual: { gte: 3 } }) }));
    expect(prisma.apartadoCarrito.filas().map((a: any) => a.sesion)).toEqual(['cel-3']);
  });
  it('la bodega puede liberar lo apartado', async () => {
    const { svc, prisma } = conStock(2);
    await apartar(svc, A, 1);
    await apartar(svc, B, 1);
    await expect(svc.liberarApartados('e1')).resolves.toEqual({ liberados: 2 });
    expect(prisma.apartadoCarrito.filas()).toHaveLength(0);
  });
});
