// La verificación del token vive en @tacamamesa/shared-errors (una sola copia para todos los servicios)
export { sesionDelToken, claveDeServicio, CABECERA_SERVICIO } from '@tacamamesa/shared-errors';
export type { SesionPersonal } from '@tacamamesa/shared-errors';
export { rolDelToken, esTokenDeMesa } from '@tacamamesa/shared-errors';
