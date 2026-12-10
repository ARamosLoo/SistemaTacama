/**
 * existencias.controller.ts
 * GET  /api/v1/existencias?etiqueta={id}
 * POST /api/v1/existencias/movimientos
 */

import { Controller, Get, Post, Put, Delete, Param, Query, Body, Headers, ForbiddenException, BadRequestException } from '@nestjs/common';
import { IsBoolean, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { sesionDelToken, esServicioInterno, mesaDelToken } from '../common/sesion';
import { ApiTags, ApiOperation, ApiQuery, ApiBody, ApiResponse } from '@nestjs/swagger';
import { ExistenciasService } from './existencias.service';

class ActualizarEtiquetaDto {
  @IsOptional() @IsInt() stockActual?: number;
  @IsOptional() @IsInt() umbralMinimo?: number;
  @IsOptional() @IsBoolean() agotado?: boolean;
  @IsOptional() @IsString() motivo?: string;
}

class ApartarDto {
  @IsString() etiquetaId: string;
  @IsInt() @Min(0) @Max(99) cantidad: number;
}

const ROLES_BODEGA = ['ADMINISTRADOR', 'JEFE_SALON', 'SOMMELIER', 'ALMACEN'];
// RN10: solo el jefe de salón y el administrador modifican los umbrales de reposición
const ROLES_UMBRAL = ['ADMINISTRADOR', 'JEFE_SALON'];

@ApiTags('inventario')
@Controller('existencias')
export class ExistenciasController {
  constructor(private readonly existenciasService: ExistenciasService) {}

  @Get('todas')
  @ApiOperation({ summary: 'Listar existencias de todas las etiquetas' })
  async listarTodas(@Headers('authorization') authorization?: string) {
    return { data: await this.existenciasService.listarTodas(mesaDelToken(authorization)?.mesaId) };
  }

  @Get('lote')
  @ApiOperation({ summary: 'Consultar la existencia de varias etiquetas en una sola llamada' })
  @ApiQuery({ name: 'etiquetas', description: 'Códigos internos o UUID separados por comas (máximo 50)', required: true })
  async consultarLote(@Query('etiquetas') etiquetas?: string) {
    const refs = [...new Set((typeof etiquetas === 'string' ? etiquetas : '').split(',').map((r) => r.trim()).filter(Boolean))];
    if (refs.length === 0 || refs.length > 50) {
      throw new BadRequestException({ mensaje: 'Indique entre 1 y 50 etiquetas en "etiquetas"', codigo: 'GEN_002' });
    }
    return { data: await this.existenciasService.consultarLote(refs) };
  }

  @Put(':ref')
  @ApiOperation({ summary: 'Ajustar stock, umbral o marcar agotado (bodega)' })
  async actualizar(@Param('ref') ref: string, @Body() dto: ActualizarEtiquetaDto, @Headers('authorization') authorization?: string) {
    const sesion = sesionDelToken(authorization);
    if (!sesion || !ROLES_BODEGA.includes(sesion.rol)) {
      throw new ForbiddenException({ mensaje: 'Solo bodega y administración pueden modificar el stock', codigo: 'INV_005' });
    }
    if (dto.umbralMinimo !== undefined && !ROLES_UMBRAL.includes(sesion.rol)) {
      throw new ForbiddenException({ mensaje: 'Solo el jefe de salón y el administrador pueden modificar los umbrales de reposición (RN10)', codigo: 'INV_006' });
    }
    return { data: await this.existenciasService.actualizarEtiqueta(ref, dto, sesion.id) };
  }

  @Get()
  @ApiOperation({ summary: 'Consultar existencia de una etiqueta' })
  @ApiQuery({ name: 'etiqueta', description: 'UUID de la etiqueta', required: true })
  @ApiResponse({ status: 200, description: 'Stock actual y umbral' })
  async consultar(@Query('etiqueta') etiquetaId: string) {
    if (!etiquetaId) throw new BadRequestException({ mensaje: 'El parámetro "etiqueta" es obligatorio', codigo: 'GEN_002' });
    return { data: await this.existenciasService.consultar(etiquetaId) };
  }

  @Put('apartados/mesa')
  @ApiOperation({ summary: 'Apartar o liberar una etiqueta mientras está en el carrito de la mesa' })
  async apartar(@Body() dto: ApartarDto, @Headers('authorization') authorization?: string) {
    // La mesa sale del token firmado, nunca de lo que envíe el cliente
    const mesa = mesaDelToken(authorization);
    if (!mesa) throw new ForbiddenException({ mensaje: 'Se requiere la sesión de la mesa', codigo: 'INV_010' });
    return { data: await this.existenciasService.apartar({ ...mesa, etiquetaId: dto.etiquetaId, cantidad: dto.cantidad }) };
  }

  @Delete('apartados/:ref')
  @ApiOperation({ summary: 'Liberar las botellas de una etiqueta apartadas en carritos (bodega)' })
  async liberar(@Param('ref') ref: string, @Headers('authorization') authorization?: string) {
    const sesion = sesionDelToken(authorization);
    if (!sesion || !ROLES_BODEGA.includes(sesion.rol)) {
      throw new ForbiddenException({ mensaje: 'Solo bodega y administración pueden liberar apartados', codigo: 'INV_005' });
    }
    return { data: await this.existenciasService.liberarApartados(ref) };
  }

  @Post('reservas')
  @ApiOperation({ summary: 'Apartar stock al confirmar una comanda (solo servicio de comandas)' })
  async reservar(@Body() dto: { comandaId: string; items: { etiquetaId: string; cantidad: number }[]; sesion?: string; mesaId?: string }, @Headers('x-clave-servicio') clave?: string) {
    if (!esServicioInterno(clave)) {
      throw new ForbiddenException({ mensaje: 'Se requiere credencial de servicio', codigo: 'INV_007' });
    }
    const valido = typeof dto?.comandaId === 'string' && Array.isArray(dto.items) && dto.items.length > 0
      && dto.items.every((i) => typeof i?.etiquetaId === 'string' && Number.isInteger(i.cantidad) && i.cantidad > 0 && i.cantidad <= 10000);
    if (!valido) throw new BadRequestException({ mensaje: 'Reserva no válida', codigo: 'INV_008' });
    return { data: await this.existenciasService.reservar(dto) };
  }

  @Post('movimientos')
  @ApiOperation({ summary: 'Registrar movimiento manual (almacén)' })
  @ApiBody({
    schema: {
      example: {
        etiquetaId: 'uuid', tipo: 'ENTRADA', cantidad: 12,
        referencia: 'COMPRA-2024-001', motivo: 'Reposición de bodega',
      },
    },
  })
  async registrarMovimiento(@Body() dto: {
    etiquetaId: string; tipo: string; cantidad: number;
    referencia?: string; motivo?: string; usuarioId?: string;
  }, @Headers('authorization') authorization?: string, @Headers('x-clave-servicio') clave?: string) {
    // Solo el personal de bodega o el servicio de comandas pueden mover el stock
    const sesion = sesionDelToken(authorization);
    if (!(sesion && ROLES_BODEGA.includes(sesion.rol)) && !esServicioInterno(clave)) {
      throw new ForbiddenException({ mensaje: 'Se requiere sesión de bodega o credencial de servicio', codigo: 'INV_007' });
    }
    if (!['ENTRADA', 'SALIDA', 'AJUSTE', 'DEVOLUCION'].includes(dto.tipo) || !Number.isInteger(dto.cantidad) || dto.cantidad <= 0 || dto.cantidad > 10000) {
      throw new BadRequestException({ mensaje: 'Tipo o cantidad de movimiento no válidos', codigo: 'INV_008' });
    }
    // Todo movimiento queda con responsable: el usuario de la sesión o el servicio que lo pidió
    return { data: await this.existenciasService.registrarMovimiento({ ...dto, usuarioId: sesion?.id ?? 'servicio:comandas' }) };
  }
}
