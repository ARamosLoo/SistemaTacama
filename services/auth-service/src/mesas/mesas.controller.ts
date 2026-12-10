/**
 * mesas.controller.ts — Endpoint para obtener sesión por QR.
 * GET /api/v1/mesas/{codigoQR}/sesion
 * Endpoint público: el comensal no tiene token previo.
 */

import { Controller, Get, Param, Delete, Patch, Body, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiParam, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { AuthService } from '../auth/auth.service';
import { MesasService } from './mesas.service';
import { TokenMesaResponseDto } from '../auth/dto/auth-response.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { RolUsuario } from '@tacamamesa/shared-types';
import { IsBoolean } from 'class-validator';
import { Transform } from 'class-transformer';

class AperturaMesaDto {
  // Sin conversión implícita: el texto "false" no debe abrir la mesa
  @Transform(({ obj }) => obj.abierta) @IsBoolean() abierta!: boolean;
}

@ApiTags('mesas')
@Controller('mesas')
export class MesasController {
  constructor(
    private readonly authService: AuthService,
    private readonly mesasService: MesasService,
  ) {}

  /** GET /api/v1/mesas — lista de mesas activas (portal de salón). Exige sesión: incluye los códigos QR. */
  @UseGuards(JwtAuthGuard)
  @Get()
  @ApiBearerAuth('JWT')
  @ApiOperation({ summary: 'Listar mesas activas' })
  async listar() {
    return { data: await this.mesasService.findAllActivas() };
  }

  /**
   * GET /api/v1/mesas/:codigoQR/sesion
   * El comensal escanea el QR y obtiene su token de mesa.
   * No requiere autenticación previa.
   */
  @Public()
  @Get(':codigoQR/sesion')
  @ApiOperation({
    summary: 'Obtener sesión de mesa por QR',
    description:
      'Al escanear el código QR de la mesa, el comensal recibe un token temporal ' +
      'válido por 4 horas para acceder a la carta y realizar pedidos.',
  })
  @ApiParam({
    name: 'codigoQR',
    example: 'QR-MESA-002',
    description: 'Código QR impreso en la mesa',
  })
  @ApiResponse({
    status: 200,
    description: 'Token de mesa generado exitosamente',
    type: TokenMesaResponseDto,
  })
  @ApiResponse({
    status: 404,
    description: 'QR inválido o mesa inactiva',
    schema: {
      example: {
        statusCode: 404,
        error: 'NOT_FOUND',
        mensaje: 'El código QR no corresponde a ninguna mesa activa',
        codigo: 'AUTH_005',
        timestamp: '2024-01-15T12:00:00.000Z',
        path: '/api/v1/mesas/QR-INVALIDO/sesion',
      },
    },
  })
  obtenerSesion(
    @Param('codigoQR') codigoQR: string,
  ): Promise<TokenMesaResponseDto> {
    return this.authService.generarTokenMesa(codigoQR);
  }

  /** PATCH /api/v1/mesas/:mesaId/apertura — el personal de salón abre o cierra la mesa en su turno. */
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(RolUsuario.ANFITRION, RolUsuario.MOZO, RolUsuario.JEFE_SALON, RolUsuario.ADMINISTRADOR)
  @Patch(':mesaId/apertura')
  @ApiBearerAuth('JWT')
  @ApiOperation({ summary: 'Abrir o cerrar una mesa para pedidos' })
  async apertura(@Param('mesaId') mesaId: string, @Body() dto: AperturaMesaDto) {
    return { data: await this.mesasService.cambiarApertura(mesaId, dto.abierta) };
  }

  /**
   * DELETE /api/v1/mesas/:mesaId/sesion
   * Cierra la sesión activa de una mesa (anfitrión, mozo o jefatura: el mozo asume las funciones de anfitrión).
   */
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(RolUsuario.ANFITRION, RolUsuario.MOZO, RolUsuario.JEFE_SALON, RolUsuario.ADMINISTRADOR)
  @Delete(':mesaId/sesion')
  @ApiBearerAuth('JWT')
  @ApiOperation({
    summary: 'Cerrar sesión de mesa',
    description: 'El anfitrión cierra la sesión de una mesa al liberar la cuenta.',
  })
  @ApiResponse({ status: 200, description: 'Sesión cerrada' })
  async cerrarSesion(@Param('mesaId') mesaId: string) {
    await this.authService.cerrarSesionMesa(mesaId);
    return { data: { mensaje: 'Sesión de mesa cerrada correctamente' } };
  }
}
