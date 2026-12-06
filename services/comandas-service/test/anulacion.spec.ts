/** Permiso para anular una comanda completa: solo jefe de salón y administrador. */
import { createHmac } from 'crypto';
import { ComandasController } from '../src/comandas/comandas.controller';

const SECRETO = 'secreto-de-prueba';
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
function bearer(rol: string) {
  const h = b64({ alg: 'HS256', typ: 'JWT' }), p = b64({ sub: 'u1', rol, nombre: 'Prueba', exp: Math.floor(Date.now() / 1000) + 3600 });
  return `Bearer ${h}.${p}.${createHmac('sha256', SECRETO).update(`${h}.${p}`).digest('base64url')}`;
}

describe('DELETE /comandas/:id', () => {
  beforeEach(() => { process.env.JWT_SECRET = SECRETO; });
  afterAll(() => { delete process.env.JWT_SECRET; });
  const controlador = () => new ComandasController({ anular: async () => ({ estado: 'ANULADA' }) } as any, {} as any);

  it('permite anular al jefe de salón y al administrador', async () => {
    for (const rol of ['JEFE_SALON', 'ADMINISTRADOR']) {
      await expect(controlador().anularComanda('c1', 'motivo', bearer(rol))).resolves.toEqual({ data: { estado: 'ANULADA' } });
    }
  });
  it('rechaza a los demás roles y a quien no tiene sesión (CMD_011)', async () => {
    for (const cabecera of [...['MOZO', 'CAJA', 'COCINA', 'SOMMELIER', 'ALMACEN', 'ANFITRION'].map(bearer), undefined]) {
      await expect(controlador().anularComanda('c1', 'motivo', cabecera)).rejects.toMatchObject({ response: { codigo: 'CMD_011' } });
    }
  });
});

describe('GET /comandas (PS-02)', () => {
  beforeEach(() => { process.env.JWT_SECRET = SECRETO; });
  afterAll(() => { delete process.env.JWT_SECRET; });
  const controlador = () => new ComandasController({ listar: async () => [] } as any, {} as any);

  it('sin token o con token falso responde 401', async () => {
    for (const cabecera of [undefined, 'Bearer a.b.c']) {
      await expect(controlador().listar(undefined, cabecera)).rejects.toMatchObject({ status: 401, response: { codigo: 'AUTH_002' } });
    }
  });
  it('el personal consulta la lista', async () => {
    await expect(controlador().listar(undefined, bearer('MOZO'))).resolves.toEqual({ data: [] });
  });
});
