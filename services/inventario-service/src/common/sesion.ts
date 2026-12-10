// La verificación del token vive en @tacamamesa/shared-errors (una sola copia para todos los servicios)
import { sesionDelToken as sesionCompleta } from '@tacamamesa/shared-errors';
export { esServicioInterno, mesaDelToken } from '@tacamamesa/shared-errors';

/** Aquí la sesión es solo quién es y con qué rol. */
export function sesionDelToken(authorization?: string): { id: string; rol: string } | null {
  const s = sesionCompleta(authorization);
  return s ? { id: s.id, rol: s.rol } : null;
}
