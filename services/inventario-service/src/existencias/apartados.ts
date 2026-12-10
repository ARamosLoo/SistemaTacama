/**
 * Apartado temporal de botellas mientras están en el carrito de una mesa.
 * Todas las funciones que escriben se llaman dentro de una transacción con la fila de existencias bloqueada.
 */
import { ConflictException, ForbiddenException } from '@nestjs/common';

export const MAX_POR_ETIQUETA = 6; // botellas de una etiqueta que una mesa puede tener apartadas
export const MAX_POR_MESA = 12; // total entre todas las etiquetas

/** Cuánto dura apartada una botella desde la última renovación. */
export function duracionApartadoMs() {
  const ms = Number(process.env.APARTADO_CARRITO_MS);
  return Number.isFinite(ms) && ms > 0 ? ms : 5 * 60 * 1000;
}

/** Bloquea la fila de existencias hasta el fin de la transacción. false si la etiqueta no está en inventario. */
export async function bloquearExistencia(tx: any, etiquetaId: string): Promise<boolean> {
  // SELECT ... FOR UPDATE: no cambia la fila (ni su fecha de última actualización)
  const filas = await tx.$queryRaw`SELECT 1 FROM "inventario"."existencias" WHERE "etiqueta_id" = ${etiquetaId} FOR UPDATE`;
  return filas.length > 0;
}

/** Botellas apartadas y vigentes por mesas distintas de la indicada, por etiqueta. */
export async function apartadasPorOtras(db: any, mesaId?: string, etiquetaId?: string): Promise<Map<string, number>> {
  const filas = await db.apartadoCarrito.findMany({
    where: { expiraEn: { gt: new Date() }, ...(etiquetaId ? { etiquetaId } : {}), ...(mesaId ? { mesaId: { not: mesaId } } : {}) },
  });
  const m = new Map<string, number>();
  for (const a of filas) m.set(a.etiquetaId, (m.get(a.etiquetaId) ?? 0) + a.cantidad);
  return m;
}

const rechazo = (codigo: string, mensaje: string, libres: number) =>
  new ConflictException({ mensaje, codigo, libres: Math.max(0, libres) });

/** Aparta (o libera, con cantidad 0) lo que un celular de la mesa tiene en su carrito de una etiqueta. */
export async function apartarEnTransaccion(
  tx: any,
  dto: { mesaId: string; sesion: string; etiquetaId: string; cantidad: number },
) {
  const { etiquetaId, sesion, mesaId, cantidad } = dto;
  await tx.apartadoCarrito.deleteMany({ where: { etiquetaId, expiraEn: { lte: new Date() } } });
  if (cantidad === 0) {
    await tx.apartadoCarrito.deleteMany({ where: { etiquetaId, sesion } });
    return { apartado: 0, expiraEn: null };
  }

  // Una mesa cerrada no puede retener botellas
  const mesa = await tx.$queryRaw`SELECT abierta FROM "auth"."mesas" WHERE id = ${mesaId}`;
  if (!mesa[0]?.abierta) {
    throw new ForbiddenException({ mensaje: 'La mesa está cerrada: pida a su mozo que la active', codigo: 'INV_013' });
  }

  const e = await tx.existencia.findUnique({ where: { etiquetaId }, include: { etiqueta: true } });
  const ajenas = (await apartadasPorOtras(tx, mesaId, etiquetaId)).get(etiquetaId) ?? 0;
  const libres = e && e.etiqueta.activa ? e.stockActual - ajenas : 0;
  if (libres < cantidad) {
    throw ajenas > 0
      ? rechazo('INV_009', 'Otra mesa tiene apartadas las botellas que quedan', libres)
      : rechazo('INV_011', 'No quedan tantas botellas', libres);
  }

  // Tope por mesa: cuenta lo que ya tienen sus celulares (sin la fila que se está reemplazando)
  const deLaMesa = await tx.apartadoCarrito.findMany({ where: { mesaId, expiraEn: { gt: new Date() } } });
  const otras = deLaMesa.filter((a: any) => !(a.etiquetaId === etiquetaId && a.sesion === sesion));
  const deEstaEtiqueta = otras.filter((a: any) => a.etiquetaId === etiquetaId).reduce((s: number, a: any) => s + a.cantidad, 0);
  const total = otras.reduce((s: number, a: any) => s + a.cantidad, 0);
  const permitido = Math.min(MAX_POR_ETIQUETA - deEstaEtiqueta, MAX_POR_MESA - total);
  if (cantidad > permitido) throw rechazo('INV_012', 'Esta mesa alcanzó el máximo de botellas apartadas', permitido);

  const expiraEn = new Date(Date.now() + duracionApartadoMs());
  await tx.apartadoCarrito.upsert({
    where: { etiquetaId_sesion: { etiquetaId, sesion } },
    create: { etiquetaId, sesion, mesaId, cantidad, expiraEn },
    update: { cantidad, expiraEn },
  });
  return { apartado: cantidad, expiraEn };
}
