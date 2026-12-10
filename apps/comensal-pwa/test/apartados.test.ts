import { describe, it, expect } from 'vitest';
import { botellasEnCarrito, recortarEtiqueta } from '../src/lib/apartados';
import type { ItemCarrito } from '../src/types';

const item = (id: string, cantidad: number, tipo: ItemCarrito['tipo'] = 'VINO'): ItemCarrito => ({ id, tipo, nombre: id, precioPEN: 1, cantidad });

describe('apartado de botellas del carrito', () => {
  it('suma copa y botella de la misma etiqueta e ignora platos', () => {
    const m = botellasEnCarrito([item('TIN-DMT-copa', 1), item('TIN-DMT-botella', 2), item('plato', 3, 'PLATO')]);
    expect([...m]).toEqual([['TIN-DMT', 3]]);
  });
  it('recorta solo la etiqueta rechazada', () => {
    const r = recortarEtiqueta([item('A-botella', 2), item('B-botella', 1), item('A-copa', 2)], 'A', 1);
    expect(r.map((i) => [i.id, i.cantidad])).toEqual([['A-botella', 1], ['B-botella', 1]]);
  });
  it('quita la línea cuando el máximo es cero', () => {
    expect(recortarEtiqueta([item('A-botella', 1)], 'A', 0)).toEqual([]);
  });
});
