import { Logger } from '@nestjs/common';
import { sesionDelToken, claveDeServicio, CABECERA_SERVICIO } from './sesion';

/** Registra en la auditoría quién cambió la carta. No bloquea el cambio si analítica no responde. */
export function auditarCarta(authorization: string | undefined, accion: string, platoId: string | undefined, datos: object): void {
  const base = process.env.ANALITICA_SERVICE_URL ?? 'http://localhost:3006';
  const aviso = (m: string) => new Logger('AuditoriaCarta').warn(`No se registró ${accion}: ${m}`);
  fetch(`${base}/api/v1/auditoria`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', [CABECERA_SERVICIO]: claveDeServicio() },
    body: JSON.stringify({
      entidad: 'Plato', entidadId: platoId, accion, datosDespues: datos,
      usuarioId: sesionDelToken(authorization)?.id, categoria: 'CATALOGO', servicio: 'catalogo-i18n-service',
    }),
    signal: AbortSignal.timeout(1500),
  }).then((r) => { if (r && !r.ok) aviso(`HTTP ${r.status}`); }).catch((e) => aviso(e.message));
}
