/**
 * existencias.service.ts — ConsultarExistencia + descuento + devolución.
 * Implementa RN06 y RN07. Emite alerta si stock < umbralMinimo.
 */

import {
  Injectable, NotFoundException, BadRequestException, Logger, Optional,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { BodegaSandboxAdapter } from '../sandbox/bodega-sandbox.adapter';
import { apartadasPorOtras, apartarEnTransaccion, bloquearExistencia } from './apartados';

@Injectable()
export class ExistenciasService {
  private readonly logger = new Logger(ExistenciasService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly bodega?: BodegaSandboxAdapter,
  ) {}

  /** RF14: deja la alerta de reposición en el registro cuando una etiqueta llega a su umbral. */
  private async avisarSiStockBajo(etiquetaId: string) {
    try {
      const e = await this.prisma.existencia.findUnique({ where: { etiquetaId }, include: { etiqueta: true } });
      if (e && e.stockActual <= e.etiqueta.umbralMinimo) {
        this.logger.warn(`STOCK BAJO: ${e.etiqueta.nombre} — ${e.stockActual} uds. (umbral: ${e.etiqueta.umbralMinimo})`);
      }
    } catch (err) {
      this.logger.warn(`No se pudo revisar el umbral: ${(err as Error).message}`);
    }
  }

  /** Consulta y notifica a la bodega (sandbox) sin hacer esperar a la operación ni hacerla fallar. */
  private notificarBodega(etiquetaId: string, tipo: 'entrada' | 'salida', cantidad: number, referencia: string) {
    const bodega = this.bodega;
    if (!bodega) return;
    void (async () => {
      const e = await this.prisma.etiqueta.findFirst({ where: { id: etiquetaId }, select: { codigoInterno: true } });
      const codigoInterno = e?.codigoInterno ?? etiquetaId;
      await bodega.consultarStockExterno(codigoInterno);
      await bodega.notificarMovimiento({ codigoInterno, tipo, cantidad, referencia });
    })().catch((err) => this.logger.warn(`Bodega no notificada: ${(err as Error).message}`));
  }

  /** GET /api/v1/existencias?etiqueta={id} */
  /** Resuelve UUID o código interno (VIN-BL-001) al id de etiqueta de este servicio */
  private async resolverEtiquetaId(ref: string): Promise<string> {
    const e = await this.prisma.etiqueta.findFirst({
      where: { OR: [{ codigoInterno: ref }, { id: ref }] },
      select: { id: true },
    }).catch(() => null);
    return e?.id ?? ref;
  }

  /**
   * Consumo promedio por hora de cada etiqueta según la frecuencia real de los pedidos:
   * se toma el mayor entre el ritmo de las últimas 6 horas y el promedio de la última semana
   * (10 horas de servicio por día). Las devoluciones y los platos anulados restan.
   */
  private async ritmosDeConsumo(): Promise<Map<string, number>> {
    const ahora = Date.now();
    const desde7d = new Date(ahora - 7 * 24 * 3600 * 1000);
    const desde6h = new Date(ahora - 6 * 3600 * 1000);
    const movs = await this.prisma.movimientoInventario.findMany({
      where: { timestamp: { gte: desde7d }, OR: [{ tipo: 'SALIDA' }, { tipo: 'DEVOLUCION' }, { tipo: 'ENTRADA', motivo: { startsWith: 'Ítem anulado' } }] },
      select: { etiquetaId: true, tipo: true, cantidad: true, timestamp: true },
    });
    const c7 = new Map<string, number>();
    const c6 = new Map<string, number>();
    for (const m of movs) {
      const consumo = m.tipo === 'SALIDA' ? -m.cantidad : -Math.abs(m.cantidad); // salidas suman; devoluciones restan
      c7.set(m.etiquetaId, (c7.get(m.etiquetaId) ?? 0) + consumo);
      if (m.timestamp >= desde6h) c6.set(m.etiquetaId, (c6.get(m.etiquetaId) ?? 0) + consumo);
    }
    const out = new Map<string, number>();
    for (const id of new Set([...c7.keys(), ...c6.keys()])) {
      const porHora6 = Math.max(0, c6.get(id) ?? 0) / 6;
      const porHora7 = Math.max(0, c7.get(id) ?? 0) / (7 * 10);
      out.set(id, Math.max(porHora6, porHora7));
    }
    return out;
  }

  /** Con mesaId, lo apartado por esa mesa no se le descuenta a ella misma. */
  async listarTodas(mesaId?: string) {
    const [filas, ritmos, apartadas] = await Promise.all([
      this.prisma.existencia.findMany({ include: { etiqueta: true }, orderBy: { etiqueta: { nombre: 'asc' } } }),
      this.ritmosDeConsumo(),
      apartadasPorOtras(this.prisma, mesaId),
    ]);
    return filas.map((e) => {
      const ritmo = ritmos.get(e.etiquetaId) ?? 0;
      const agotado = e.stockActual <= 0 || !e.etiqueta.activa;
      const minutosRestantes = !agotado && ritmo > 0 ? Math.round((e.stockActual / ritmo) * 60) : null;
      // Mensaje dinámico: depende del stock y de qué tan rápido se está pidiendo
      const nivel = agotado
        ? 'AGOTADO'
        : (minutosRestantes !== null && minutosRestantes <= 60) || e.stockActual <= 2
          ? 'CRITICO'
          : (minutosRestantes !== null && minutosRestantes <= 180) || e.stockActual <= e.etiqueta.umbralMinimo
            ? 'BAJO'
            : 'OK';
      return {
        etiquetaId: e.etiquetaId,
        sku: e.etiqueta.codigoInterno,
        nombre: e.etiqueta.nombre,
        tipo: e.etiqueta.tipo,
        stockActual: e.stockActual,
        apartadas: apartadas.get(e.etiquetaId) ?? 0,
        libres: Math.max(0, e.stockActual - (apartadas.get(e.etiquetaId) ?? 0)),
        umbralMinimo: e.etiqueta.umbralMinimo,
        activa: e.etiqueta.activa,
        agotado,
        disponible: !agotado,
        stockBajo: e.stockActual <= e.etiqueta.umbralMinimo,
        ritmoPorHora: Math.round(ritmo * 100) / 100,
        minutosRestantes,
        nivel,
        ultimaActualizacion: e.ultimaActualizacion,
      };
    });
  }

  /**
   * Administración de bodega: fija el stock exacto, el umbral de alerta y/o marca la etiqueta como agotada.
   * Deja un movimiento de AJUSTE para conservar la trazabilidad.
   */
  async actualizarEtiqueta(
    ref: string,
    dto: { stockActual?: number; umbralMinimo?: number; agotado?: boolean; motivo?: string },
    usuarioId?: string,
  ) {
    const etiquetaId = await this.resolverEtiquetaId(ref);
    const existencia = await this.prisma.existencia.findUnique({ where: { etiquetaId }, include: { etiqueta: true } });
    if (!existencia) throw new NotFoundException({ mensaje: 'Etiqueta no encontrada en inventario', codigo: 'INV_001' });

    if (dto.stockActual !== undefined) {
      if (!Number.isInteger(dto.stockActual) || dto.stockActual < 0 || dto.stockActual > 10000) {
        throw new BadRequestException({ mensaje: 'El stock debe ser un entero entre 0 y 10000', codigo: 'INV_003' });
      }
      const delta = dto.stockActual - existencia.stockActual;
      if (delta !== 0) {
        await this.prisma.existencia.update({ where: { etiquetaId }, data: { stockActual: dto.stockActual } });
        await this.prisma.movimientoInventario.create({
          data: { etiquetaId, tipo: 'AJUSTE', cantidad: delta, motivo: dto.motivo ?? 'Ajuste de stock desde administración', usuarioId },
        });
      }
    }
    const datosEtiqueta: { umbralMinimo?: number; activa?: boolean } = {};
    if (dto.umbralMinimo !== undefined) {
      if (!Number.isInteger(dto.umbralMinimo) || dto.umbralMinimo < 0 || dto.umbralMinimo > 1000) {
        throw new BadRequestException({ mensaje: 'El umbral debe ser un entero entre 0 y 1000', codigo: 'INV_004' });
      }
      datosEtiqueta.umbralMinimo = dto.umbralMinimo;
    }
    if (dto.agotado !== undefined) datosEtiqueta.activa = !dto.agotado;
    if (Object.keys(datosEtiqueta).length) await this.prisma.etiqueta.update({ where: { id: etiquetaId }, data: datosEtiqueta });
    if (dto.stockActual !== undefined || dto.umbralMinimo !== undefined) await this.avisarSiStockBajo(etiquetaId);

    this.logger.log(`Etiqueta ${existencia.etiqueta.nombre} actualizada: ${JSON.stringify(dto)}`);
    return (await this.listarTodas()).find((e) => e.etiquetaId === etiquetaId);
  }

  async consultar(etiquetaRef: string) {
    // Acepta UUID de etiqueta o código interno (p. ej. VIN-BL-001), ya que cada servicio genera sus propios UUID
    const etiqueta = await this.prisma.etiqueta.findFirst({
      where: { OR: [{ id: etiquetaRef }, { codigoInterno: etiquetaRef }] },
      select: { id: true },
    }).catch(() => null);
    const etiquetaId = etiqueta?.id ?? etiquetaRef;
    const existencia = await this.prisma.existencia.findUnique({
      where: { etiquetaId },
      include: { etiqueta: { select: { nombre: true, tipo: true, umbralMinimo: true, activa: true } } },
    });

    if (!existencia) {
      throw new NotFoundException({ mensaje: 'Etiqueta no encontrada en inventario', codigo: 'INV_001' });
    }

    return {
      etiquetaId,
      nombre:       existencia.etiqueta.nombre,
      tipo:         existencia.etiqueta.tipo,
      // Una etiqueta marcada como agotada se informa sin stock para que no se ofrezca
      stockActual:  existencia.etiqueta.activa ? existencia.stockActual : 0,
      umbralMinimo: existencia.etiqueta.umbralMinimo,
      stockBajo:    existencia.stockActual <= existencia.etiqueta.umbralMinimo,
    };
  }

  /**
   * RNF02: existencias de varias etiquetas en una sola consulta, para que el maridaje no pregunte una por una.
   * Las referencias desconocidas simplemente no aparecen; una etiqueta marcada como agotada se informa sin stock.
   */
  async consultarLote(refs: string[]) {
    const filas = await this.prisma.existencia.findMany({
      where: { etiqueta: { OR: [{ codigoInterno: { in: refs } }, { id: { in: refs } }] } },
      select: { etiquetaId: true, stockActual: true, etiqueta: { select: { codigoInterno: true, activa: true } } },
    });
    return filas.map((e) => ({
      etiquetaId: e.etiquetaId,
      codigoInterno: e.etiqueta.codigoInterno,
      stockActual: e.etiqueta.activa ? e.stockActual : 0,
    }));
  }

  /** Resta en una sola escritura condicionada: dos salidas simultáneas no pueden dejar el stock bajo cero. */
  private async restarSiAlcanza(etiquetaId: string, cantidad: number) {
    const r = await this.prisma.existencia.updateMany({
      where: { etiquetaId, stockActual: { gte: cantidad } },
      data: { stockActual: { decrement: cantidad } },
    });
    if (r.count === 0) {
      throw new BadRequestException({ mensaje: 'Stock insuficiente para completar el pedido', codigo: 'INV_002' });
    }
  }

  /**
   * Aparta o libera lo que una mesa tiene en su carrito. La fila de existencias se bloquea primero: si dos mesas
   * piden la última botella a la vez, la segunda ya ve el apartado de la primera.
   */
  async apartar(dto: { mesaId: string; sesion: string; etiquetaId: string; cantidad: number }) {
    const etiquetaId = await this.resolverEtiquetaId(dto.etiquetaId);
    return this.prisma.$transaction(async (tx) => {
      if (!(await bloquearExistencia(tx, etiquetaId))) {
        throw new NotFoundException({ mensaje: 'Etiqueta no encontrada en inventario', codigo: 'INV_001' });
      }
      return apartarEnTransaccion(tx, { ...dto, etiquetaId });
    });
  }

  /** Bodega: suelta las botellas de una etiqueta que quedaron apartadas en carritos. */
  async liberarApartados(ref: string) {
    const etiquetaId = await this.resolverEtiquetaId(ref);
    const r = await this.prisma.apartadoCarrito.deleteMany({ where: { etiquetaId } });
    this.logger.warn(`Apartados liberados por bodega: ${etiquetaId} (${r.count})`);
    return { liberados: r.count };
  }

  /**
   * RN03/RN06: aparta las botellas en el momento de confirmar la comanda, en una sola transacción.
   * Así una segunda comanda ya ve el stock descontado y no puede confirmarse sin existencias.
   * Es idempotente por comanda y etiqueta: un reintento no descuenta dos veces.
   */
  async reservar(dto: { comandaId: string; items: { etiquetaId: string; cantidad: number }[]; sesion?: string; mesaId?: string }) {
    const porEtiqueta = new Map<string, number>();
    for (const i of dto.items) {
      const id = await this.resolverEtiquetaId(i.etiquetaId);
      porEtiqueta.set(id, (porEtiqueta.get(id) ?? 0) + i.cantidad);
    }
    const apartadas: [string, number][] = [];
    await this.prisma.$transaction(async (tx) => {
      // Orden fijo: dos comandas con las mismas etiquetas no se bloquean entre sí
      for (const [etiquetaId, cantidad] of [...porEtiqueta].sort(([a], [b]) => a.localeCompare(b))) {
        // Bloquea la fila antes de mirar si esta comanda ya la había reservado
        if (!(await bloquearExistencia(tx, etiquetaId))) continue; // etiqueta que no está en inventario: no se controla
        const previa = await tx.movimientoInventario.findFirst({ where: { comandaId: dto.comandaId, etiquetaId, tipo: 'SALIDA' } });
        if (previa) continue;
        // No se venden las botellas que otra mesa tiene apartadas en su carrito
        const ajenas = (await apartadasPorOtras(tx, dto.mesaId, etiquetaId)).get(etiquetaId) ?? 0;
        const r = await tx.existencia.updateMany({
          where: { etiquetaId, stockActual: { gte: cantidad + ajenas }, etiqueta: { activa: true } },
          data: { stockActual: { decrement: cantidad } },
        });
        if (r.count === 0) {
          throw new BadRequestException({ mensaje: 'Stock insuficiente para completar el pedido', codigo: 'INV_002', etiquetaId });
        }
        await tx.movimientoInventario.create({
          data: { etiquetaId, tipo: 'SALIDA', cantidad: -cantidad, comandaId: dto.comandaId, motivo: `Comanda confirmada: ${dto.comandaId}` },
        });
        // La venta consume el apartado de esta mesa
        if (dto.sesion) await tx.apartadoCarrito.deleteMany({ where: { etiquetaId, sesion: dto.sesion } });
        apartadas.push([etiquetaId, cantidad]);
      }
    });
    // Solo después de confirmar la transacción: alerta de reposición y aviso a la bodega
    for (const [etiquetaId, cantidad] of apartadas) {
      await this.avisarSiStockBajo(etiquetaId);
      this.notificarBodega(etiquetaId, 'salida', cantidad, dto.comandaId);
    }
    return { reservado: true };
  }

  /** RN06: descuenta stock al confirmar comanda */
  async descontarStock(dto: {
    etiquetaId: string;
    cantidad: number;
    comandaId: string;
    motivo: string;
  }) {
    dto.etiquetaId = await this.resolverEtiquetaId(dto.etiquetaId);
    // Obtener existencia actual
    const existencia = await this.prisma.existencia.findUnique({
      where: { etiquetaId: dto.etiquetaId },
      include: { etiqueta: true },
    });

    if (!existencia) {
      this.logger.warn(`Etiqueta ${dto.etiquetaId} no encontrada en inventario`);
      return;
    }

    // Ya se apartó al confirmar (reservar) o el evento llegó repetido
    const previa = await this.prisma.movimientoInventario.findFirst({
      where: { comandaId: dto.comandaId, etiquetaId: dto.etiquetaId, tipo: 'SALIDA' },
    });
    if (previa) return;

    if (existencia.stockActual < dto.cantidad) {
      throw new BadRequestException({ mensaje: 'Stock insuficiente para completar el pedido', codigo: 'INV_002' });
    }

    const nuevoStock = existencia.stockActual - dto.cantidad;

    await this.restarSiAlcanza(dto.etiquetaId, dto.cantidad);

    // Registrar movimiento (insert-only para trazabilidad)
    await this.prisma.movimientoInventario.create({
      data: {
        etiquetaId: dto.etiquetaId,
        tipo:       'SALIDA',
        cantidad:   -dto.cantidad,
        comandaId:  dto.comandaId,
        motivo:     dto.motivo,
      },
    });

    this.logger.log(`Stock descontado: ${existencia.etiqueta.nombre} → ${nuevoStock} uds.`);

    // Verificar umbral de alerta
    if (nuevoStock <= existencia.etiqueta.umbralMinimo) {
      this.logger.warn(
        `STOCK BAJO: ${existencia.etiqueta.nombre} — ` +
        `${nuevoStock} uds. (umbral: ${existencia.etiqueta.umbralMinimo})`,
      );
      // En fase 2: publicar evento StockBajo en RabbitMQ
    }
    this.notificarBodega(dto.etiquetaId, 'salida', dto.cantidad, dto.comandaId);
  }

  /**
   * RN07: revierte las salidas de una comanda anulada. Es idempotente: solo repone lo que aún no se devolvió
   * (descontando devoluciones previas y los ítems que el comensal ya anuló por separado).
   */
  async registrarDevolucion(dto: { comandaId: string; motivo: string }) {
    const movimientos = await this.prisma.movimientoInventario.findMany({
      where: {
        OR: [
          { comandaId: dto.comandaId, tipo: { in: ['SALIDA', 'DEVOLUCION'] } },
          { referencia: dto.comandaId, tipo: 'ENTRADA', motivo: { startsWith: 'Ítem anulado' } },
        ],
      },
    });

    // Neto por etiqueta: salidas (negativas) + devoluciones/entradas (positivas)
    const pendiente = new Map<string, number>();
    for (const m of movimientos) {
      pendiente.set(m.etiquetaId, (pendiente.get(m.etiquetaId) ?? 0) - m.cantidad);
    }

    for (const [etiquetaId, cantidadARevertir] of pendiente) {
      if (cantidadARevertir <= 0) continue;

      await this.prisma.existencia.update({
        where: { etiquetaId },
        data: { stockActual: { increment: cantidadARevertir } },
      });
      await this.prisma.movimientoInventario.create({
        data: {
          etiquetaId,
          tipo:      'DEVOLUCION',
          cantidad:  cantidadARevertir,
          comandaId: dto.comandaId,
          motivo:    dto.motivo,
        },
      });
      this.logger.log(`Stock revertido (RN07): +${cantidadARevertir} para comanda ${dto.comandaId}`);
      this.notificarBodega(etiquetaId, 'entrada', cantidadARevertir, dto.comandaId);
    }
  }

  /** POST /api/v1/existencias/movimientos — registro manual (almacén) */
  async registrarMovimiento(dto: {
    etiquetaId: string;
    tipo: string;
    cantidad: number;
    referencia?: string;
    motivo?: string;
    usuarioId?: string;
  }) {
    dto.etiquetaId = await this.resolverEtiquetaId(dto.etiquetaId);
    const existencia = await this.prisma.existencia.findUnique({ where: { etiquetaId: dto.etiquetaId } });
    if (!existencia) throw new NotFoundException({ mensaje: 'Etiqueta no encontrada', codigo: 'INV_001' });

    const delta = dto.tipo === 'ENTRADA' ? dto.cantidad : -dto.cantidad;
    if (delta < 0) await this.restarSiAlcanza(dto.etiquetaId, -delta);
    else await this.prisma.existencia.update({ where: { etiquetaId: dto.etiquetaId }, data: { stockActual: { increment: delta } } });

    const movimiento = await this.prisma.movimientoInventario.create({
      data: {
        etiquetaId:  dto.etiquetaId,
        tipo:        dto.tipo as any,
        cantidad:    delta,
        referencia:  dto.referencia,
        motivo:      dto.motivo,
        usuarioId:   dto.usuarioId,
      },
    });
    if (delta < 0) await this.avisarSiStockBajo(dto.etiquetaId);
    this.notificarBodega(dto.etiquetaId, delta < 0 ? 'salida' : 'entrada', Math.abs(delta), dto.referencia ?? 'movimiento-manual');
    return movimiento;
  }
}
