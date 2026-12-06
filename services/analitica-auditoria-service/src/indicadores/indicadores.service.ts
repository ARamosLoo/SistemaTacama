/**
 * indicadores.service.ts — Cálculo de KPIs y métricas del restaurante.
 * - Tasa de venta cruzada (maridajes)
 * - Ticket promedio y volumen de comandas
 * - Satisfacción del cliente (CSAT)
 */

import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class IndicadoresService {
  private readonly logger = new Logger(IndicadoresService.name);

  constructor(private readonly prisma: PrismaService) {}

  async obtenerVentaCruzada(fechaInicio?: string, fechaFin?: string) {
    // Se calcula desde los eventos registrados (por día de Lima); la base de datos agrupa y cuenta
    const desde = fechaInicio ? new Date(fechaInicio) : null;
    const hasta = fechaFin ? new Date(fechaFin) : null;
    const filas = await this.prisma.$queryRaw<{ fecha: string; emitidas: number; aceptadas: number }[]>`
      SELECT to_char("timestamp" AT TIME ZONE 'UTC' AT TIME ZONE 'America/Lima', 'YYYY-MM-DD') AS fecha,
             (COUNT(*) FILTER (WHERE tipo = 'maridaje.recomendado'))::int AS emitidas,
             (COUNT(*) FILTER (WHERE tipo = 'maridaje.aceptado'))::int AS aceptadas
      FROM analitica.eventos_negocio
      WHERE tipo IN ('maridaje.recomendado', 'maridaje.aceptado')
        AND (${desde}::timestamp IS NULL OR "timestamp" >= ${desde}::timestamp)
        AND (${hasta}::timestamp IS NULL OR "timestamp" <= ${hasta}::timestamp)
      GROUP BY 1
      ORDER BY 1 DESC`;

    const porcentaje = (aceptadas: number, emitidas: number) =>
      emitidas > 0 ? Number(((aceptadas / emitidas) * 100).toFixed(2)) : 0;
    const totalRecomendadas = filas.reduce((acc, r) => acc + r.emitidas, 0);
    const totalAceptadas = filas.reduce((acc, r) => acc + r.aceptadas, 0);

    return {
      recomendacionesEmitidas: totalRecomendadas,
      recomendacionesAceptadas: totalAceptadas,
      tasaConversionPorcentaje: porcentaje(totalAceptadas, totalRecomendadas),
      historico: filas.map((r) => ({ fecha: r.fecha, emitidas: r.emitidas, aceptadas: r.aceptadas, tasa: porcentaje(r.aceptadas, r.emitidas) })),
    };
  }

  async registrarEvento(tipo: string, payload: object) {
    await this.prisma.eventoNegocio.create({ data: { tipo, payload: payload as any, procesado: true } });
    return { ok: true };
  }

  /**
   * KPIs generales. Las cuentas y la suma de ventas las hace la base de datos (GROUP BY y SUM):
   * traer todos los eventos a memoria tardaba más de un segundo con 50 usuarios simultáneos.
   */
  async obtenerKpisGenerales() {
    const filas = await this.prisma.eventoNegocio.groupBy({
      by: ['tipo'],
      where: { tipo: { in: ['comanda.anulada', 'maridaje.recomendado', 'maridaje.aceptado'] } },
      _count: { _all: true },
    });
    const cuenta = (tipo: string) => filas.find((x) => x.tipo === tipo)?._count._all ?? 0;

    // Una comanda anulada no es venta: se excluye aunque antes se haya confirmado
    const ventas = await this.prisma.$queryRaw<{ total: number; vigentes: number }[]>`
      SELECT COALESCE(SUM(CASE WHEN c.payload->>'total' ~ '^[0-9]+(\\.[0-9]+)?$' THEN (c.payload->>'total')::numeric END), 0)::float8 AS total,
             COUNT(*)::int AS vigentes
      FROM analitica.eventos_negocio c
      WHERE c.tipo = 'comanda.confirmada'
        AND NOT EXISTS (
          SELECT 1 FROM analitica.eventos_negocio a
          WHERE a.tipo = 'comanda.anulada' AND a.payload->>'comandaId' = c.payload->>'comandaId')`;
    const totalVentaPEN = Number(ventas[0]?.total ?? 0);

    const confirmadas = Number(ventas[0]?.vigentes ?? 0);
    const anuladas = cuenta('comanda.anulada');
    const ticketPromedio = confirmadas > 0 ? totalVentaPEN / confirmadas : 0;

    const maridajesEmitidos = cuenta('maridaje.recomendado');
    const maridajesAceptados = cuenta('maridaje.aceptado');
    const tasaMaridaje = maridajesEmitidos > 0 ? (maridajesAceptados / maridajesEmitidos) * 100 : 0;

    return {
      totalComandas: confirmadas + anuladas,
      comandasConfirmadas: confirmadas,
      comandasAnuladas: anuladas,
      ventaTotalPEN: Number(totalVentaPEN.toFixed(2)),
      ticketPromedioPEN: Number(ticketPromedio.toFixed(2)),
      maridajesEmitidos,
      maridajesAceptados,
      tasaMaridajePorcentaje: Number(tasaMaridaje.toFixed(2)),
    };
  }

  async obtenerCsat() {
    const logsValoracion = await this.prisma.logAuditoria.findMany({
      where: { categoria: 'VALORACION' },
    });

    let sumaPuntuaciones = 0;
    let totalValoraciones = 0;

    for (const log of logsValoracion) {
      const datos = log.datosDespues as any;
      if (datos && datos.puntuacion) {
        sumaPuntuaciones += Number(datos.puntuacion);
        totalValoraciones++;
      }
    }

    const csatPromedio = totalValoraciones > 0 ? sumaPuntuaciones / totalValoraciones : 0;

    return {
      totalValoraciones,
      csatPromedio: Number(csatPromedio.toFixed(2)),
      escala: '1 a 5 estrellas',
    };
  }
}
