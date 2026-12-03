/** Lectura del vencimiento del token del personal (base de la renovación automática de sesión). */
import { describe, it, expect } from 'vitest';
import { venceEn } from '../src/lib/auth';

const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const token = (payload: object) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(payload)}.firma`;

describe('venceEn', () => {
  it('devuelve el vencimiento en milisegundos', () => {
    expect(venceEn(token({ sub: 'u1', exp: 1_800_000_000 }))).toBe(1_800_000_000_000);
  });
  it('devuelve null si el token no trae vencimiento', () => {
    expect(venceEn(token({ sub: 'u1' }))).toBeNull();
  });
  it('devuelve null si el token está mal formado', () => {
    expect(venceEn('no-es-un-token')).toBeNull();
    expect(venceEn('')).toBeNull();
  });
});
