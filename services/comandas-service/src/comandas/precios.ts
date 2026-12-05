/**
 * precios.ts — El precio y el nombre de cada ítem salen de la carta y de la bodega, nunca del celular del comensal.
 */
export interface PlatoCarta { id: string; nombre: string; precioBase: number }
export interface EtiquetaBodega { id: string; codigoInterno: string; nombre: string; tipo: string; precioLista: number }
export interface ItemAValorar { platoId: string; platoNombre: string; precioUnit: number; etiquetaId?: string; etiquetaNombre?: string }

const igual = (a: number, b: number) => Math.abs(a - b) < 0.005;

/** Presentaciones que se venden de una etiqueta: botella y, en los vinos, copa (un cuarto de botella, igual que la carta). */
export function presentaciones(e: EtiquetaBodega): { nombre: string; precio: number }[] {
  const botella = { nombre: `${e.nombre} (Botella)`, precio: Number(e.precioLista) };
  if (e.tipo.startsWith('PISCO')) return [botella];
  return [botella, { nombre: `${e.nombre} (Copa)`, precio: Math.round(Number(e.precioLista) / 4) }];
}

/**
 * Devuelve el ítem con el nombre y precio oficiales, o null si no está en la carta o el precio no coincide.
 * En las bebidas, el precio cobrado decide la presentación y su nombre: no se puede pagar una copa y pedir una botella.
 */
export function valorarItem<T extends ItemAValorar>(item: T, platos: PlatoCarta[], etiquetas: EtiquetaBodega[]): T | null {
  if (item.etiquetaId) {
    const e = etiquetas.find((x) => x.codigoInterno === item.etiquetaId || x.id === item.etiquetaId);
    const p = e && presentaciones(e).find((x) => igual(x.precio, item.precioUnit));
    return p ? { ...item, platoId: item.etiquetaId, platoNombre: p.nombre, etiquetaNombre: p.nombre, precioUnit: p.precio } : null;
  }
  const plato = platos.find((x) => x.id === item.platoId);
  return plato && igual(Number(plato.precioBase), item.precioUnit)
    ? { ...item, platoNombre: plato.nombre, precioUnit: Number(plato.precioBase) }
    : null;
}
