import { describe, it, expect } from 'vitest';
import { conCopia, guardarEnBd, leerDeBd } from '../src/lib/bd';

describe('RNF14 · copia local', () => {
  it('sin IndexedDB no rompe: no guarda y devuelve null', async () => {
    await expect(guardarEnBd('k', 1)).resolves.toBeUndefined();
    await expect(leerDeBd('k')).resolves.toBeNull();
  });
  it('con red devuelve lo recibido', async () => {
    await expect(conCopia('k', async () => [1])).resolves.toEqual({ datos: [1], deCopia: false });
  });
  it('sin red y sin copia propaga el error', async () => {
    await expect(conCopia('k', async () => { throw new TypeError('sin red'); })).rejects.toThrow('sin red');
  });
});
