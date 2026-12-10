// Apartado temporal de botellas mientras están en el carrito
import type { ItemCarrito } from '../types';

/** Código de etiqueta de un ítem de bebida de bodega; null si es un plato. */
export const codigoDeBodega = (i: Pick<ItemCarrito, 'tipo' | 'id' | 'etiquetaId'>): string | null =>
  i.tipo === 'PLATO' ? null : i.etiquetaId ?? i.id.replace(/-(copa|botella)$/, '');

/** Botellas que el carrito pide de cada etiqueta (copa y botella cuentan igual que al confirmar). */
export function botellasEnCarrito(carrito: ItemCarrito[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const i of carrito) {
    const c = codigoDeBodega(i);
    if (c) m.set(c, (m.get(c) ?? 0) + i.cantidad);
  }
  return m;
}

/** Recorta las líneas de una etiqueta para que en total no pasen de `maximo`. */
export function recortarEtiqueta(carrito: ItemCarrito[], codigo: string, maximo: number): ItemCarrito[] {
  let queda = maximo;
  return carrito.flatMap((i) => {
    if (codigoDeBodega(i) !== codigo) return [i];
    const n = Math.min(i.cantidad, queda);
    queda -= n;
    return n > 0 ? [{ ...i, cantidad: n }] : [];
  });
}
