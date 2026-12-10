import { createHmac, timingSafeEqual } from 'crypto';

// Sin secreto, el servicio aceptaría cualquier token firmado a mano: en producción no se permite arrancar así
if (process.env.NODE_ENV === 'production' && !process.env.JWT_SECRET) {
  throw new Error('JWT_SECRET es obligatorio en producción: sin él no se puede verificar la firma de los tokens');
}

/**
 * Decodifica el JWT del personal. Si JWT_SECRET está definido (siempre en producción) verifica la firma HS256 y la
 * expiración; un token falsificado o vencido se trata como si no hubiera sesión. Sin JWT_SECRET (desarrollo local
 * sin .env) solo decodifica.
 */
function payloadDelToken(authorization?: string, secreto = process.env.JWT_SECRET): Record<string, unknown> | null {
  const token = authorization?.replace(/^Bearer\s+/i, '');
  if (!token) return null;
  try {
    const [h, p, s] = token.split('.');
    if (!h || !p) return null;
    if (secreto) {
      const esperado = createHmac('sha256', secreto).update(`${h}.${p}`).digest();
      const recibido = Buffer.from(s ?? '', 'base64url');
      if (recibido.length !== esperado.length || !timingSafeEqual(recibido, esperado)) return null;
    }
    const payload = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
    // Con la firma verificada, el token debe traer vencimiento y no estar vencido
    if (secreto && (typeof payload.exp !== 'number' || payload.exp * 1000 < Date.now())) return null;
    return payload;
  } catch {
    return null;
  }
}

export interface SesionPersonal {
  id: string;
  rol: string;
  nombre: string;
}

export function sesionDelToken(authorization?: string): SesionPersonal | null {
  const p = payloadDelToken(authorization);
  if (!p || typeof p.sub !== 'string' || typeof p.rol !== 'string') return null;
  return { id: p.sub, rol: p.rol, nombre: typeof p.nombre === 'string' ? p.nombre : typeof p.email === 'string' ? p.email : 'Mozo' };
}

/** Rol del personal tomado del JWT verificado. */
export function rolDelToken(authorization?: string): string | null {
  const p = payloadDelToken(authorization);
  return p && typeof p.rol === 'string' ? p.rol : null;
}

/** Token de mesa del comensal (QR), firmado con JWT_MESA_SECRET. */
export function esTokenDeMesa(authorization?: string): boolean {
  const p = payloadDelToken(authorization, process.env.JWT_MESA_SECRET);
  return !!p && p.tipo === 'mesa';
}

/** Mesa y dispositivo de un comensal, tomados del token de mesa firmado. */
export function mesaDelToken(authorization?: string): { mesaId: string; sesion: string } | null {
  const p = payloadDelToken(authorization, process.env.JWT_MESA_SECRET);
  if (!p || p.tipo !== 'mesa' || typeof p.mesaId !== 'string') return null;
  // La sesión (últimos 32 del token) distingue dos celulares de la misma mesa
  return { mesaId: p.mesaId, sesion: authorization!.replace(/^Bearer\s+/i, '').slice(-32) };
}

// Credencial entre microservicios (se deriva de JWT_SECRET: no hay otra variable que configurar)
export const CABECERA_SERVICIO = 'x-clave-servicio';

export function claveDeServicio(): string {
  const secreto = process.env.JWT_SECRET;
  return secreto ? createHmac('sha256', secreto).update('tacamamesa:servicio-interno').digest('hex') : '';
}

/** Sin JWT_SECRET (desarrollo sin .env) no se exige; en producción el secreto es obligatorio. */
export function esServicioInterno(clave?: string): boolean {
  const esperada = claveDeServicio();
  if (!esperada) return true;
  const a = Buffer.from(clave ?? ''), b = Buffer.from(esperada);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Un token presente pero alterado o vencido responde 401 (no autenticado); el 403 queda para falta de permiso. */
export function rechazarTokenInvalido(req: any, res: any, next: () => void) {
  const auth: string | undefined = req.headers?.authorization;
  if (process.env.JWT_SECRET && /^Bearer\s+\S/i.test(auth ?? '') && !sesionDelToken(auth) && !esTokenDeMesa(auth)) {
    res.status(401).json({ statusCode: 401, mensaje: 'Sesión no válida o vencida', codigo: 'AUTH_001' });
    return;
  }
  next();
}
