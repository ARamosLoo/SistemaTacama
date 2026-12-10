/**
 * comandas.service.ts — RegistrarComanda + ValidarAlergenos
 *
 * Flujo:
 * 1. POST /comandas/:id/restricciones → declara alergias (RN01)
 * 2. POST /comandas                   → crea comanda (valida alergias declaradas)
 * 3. PATCH /comandas/:id              → confirma → emite evento RabbitMQ + WebSocket
 * 4. DELETE /comandas/:id             → anula → revierte stock (RN07)
 */

import {
  Injectable, BadRequestException, NotFoundException,
  ForbiddenException, ConflictException, ServiceUnavailableException, Logger,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { valorarItem, ItemAValorar, PlatoCarta, EtiquetaBodega } from './precios';
import { RabbitMQProducer } from '../eventos/rabbitmq.producer';
import { CocinaGateway } from '../gateway/cocina.gateway';
import { SesionPersonal, claveDeServicio, CABECERA_SERVICIO } from '../common/sesion';
import {
  EventoComandaConfirmada,
  EventoComandaAnulada,
  EstadoComanda,
} from '@tacamamesa/shared-types';

// ── DTOs internos ─────────────────────────────────────────────
interface ItemComanda {
  platoId: string;
  platoNombre: string;
  cantidad: number;
  precioUnit: number;
  etiquetaId?: string;
  etiquetaNombre?: string;
  notas?: string;
  esAlcohol?: boolean;
}

interface CrearComandaDto {
  mesaId: string;
  sesionMesaId: string;
  mozoId?: string;
  items: ItemComanda[];
  observaciones?: string;
  mayorEdad?: boolean;
  conflictosAlergeno?: string[];
  confirmaConflicto?: boolean;
  claveIdempotencia?: string;
}

// Comandas que mantienen ocupada una mesa (hasta que el mozo cierra la última)
const ACTIVAS = ['PENDIENTE', 'EN_PREPARACION', 'LISTA', 'ENTREGADA'];
// Tiempo para cambiar o anular un plato desde la confirmación del pedido
export const VENTANA_CAMBIO_MS = 5 * 60 * 1000;

@Injectable()
export class ComandasService {
  private readonly logger = new Logger(ComandasService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mqProducer: RabbitMQProducer,
    private readonly cocinaGateway: CocinaGateway,
  ) {}

  // ── 1. Declarar restricciones de alérgenos (RN01) ──────────
  async registrarRestricciones(
    comandaId: string,
    alergenos: string[],
    consentimiento: boolean,
    versionTerminos?: string,
  ) {
    // RN09: sin consentimiento expreso la declaración sirve solo para esta comanda (se registra con consentimiento=false
    // y nunca se asocia a un perfil ni a un historial del comensal); con consentimiento puede conservarse en su perfil.
    // Verificar que la comanda existe y está en BORRADOR
    const comanda = await this.prisma.comanda.findUnique({ where: { id: comandaId } });
    if (!comanda) throw new NotFoundException({ mensaje: 'Comanda no encontrada', codigo: 'CMD_001' });
    if (comanda.estado !== 'BORRADOR') {
      throw new ForbiddenException({ mensaje: 'Solo se pueden declarar alergias en estado BORRADOR', codigo: 'CMD_003' });
    }

    // La declaración reemplaza a la anterior (un reintento no la duplica) y marca la comanda como declarada, todo junto
    await this.prisma.$transaction([
      this.prisma.restriccionAlergeno.deleteMany({ where: { comandaId } }),
      this.prisma.restriccionAlergeno.create({ data: { comandaId, alergenos, consentimiento, versionTerminos } }),
      this.prisma.comanda.update({ where: { id: comandaId }, data: { alergiasDeclaradas: true } }),
    ]);

    return {
      comandaId,
      alergenos,
      mensaje: alergenos.length === 0
        ? 'Sin restricciones declaradas'
        : `${alergenos.length} alergeno(s) declarado(s)`,
    };
  }

  // Las mesas viven en el esquema auth (misma base). Solo una mesa abierta por el personal recibe pedidos.
  private async exigirMesaAbierta(mesaId: string) {
    const filas = await this.prisma.$queryRaw<{ abierta: boolean }[]>`SELECT abierta FROM "auth"."mesas" WHERE id = ${mesaId}`;
    if (!filas[0]?.abierta) {
      throw new ForbiddenException({ mensaje: 'La mesa está cerrada: pida a su mozo que la active', codigo: 'CMD_031' });
    }
  }

  // Al liberar la mesa se cierra, para que nadie pida desde fuera con una foto del QR
  private async cerrarMesaSinPedidos(mesaId: string) {
    const quedan = await this.prisma.comanda.findFirst({ where: { mesaId, estado: { in: ACTIVAS as any[] } } });
    if (!quedan) await this.prisma.$executeRaw`UPDATE "auth"."mesas" SET abierta = false WHERE id = ${mesaId}`;
  }

  // ── 2. Crear borrador de comanda ───────────────────────────
  async crear(dto: CrearComandaDto) {
    // Reintento del mismo pedido (la respuesta anterior se perdió): se devuelve la comanda ya creada
    if (dto.claveIdempotencia) {
      const previa = await this.prisma.comanda.findUnique({ where: { claveIdempotencia: dto.claveIdempotencia }, include: { items: true } });
      if (previa) return previa;
    }
    await this.exigirMesaAbierta(dto.mesaId);
    // RN12: vino y pisco solo con la declaración de mayoría de edad
    if (dto.items.some((i) => i.etiquetaId || i.esAlcohol) && !dto.mayorEdad) {
      throw new BadRequestException({
        mensaje: 'La venta de bebidas alcohólicas requiere declarar que el comensal es mayor de edad (RN12)',
        codigo: 'CMD_020',
      });
    }
    // RN02: un plato con alérgeno declarado por la mesa requiere la confirmación expresa del comensal (y luego la del chef)
    const conflictos = [...new Set(dto.conflictosAlergeno ?? [])];
    if (conflictos.length > 0 && !dto.confirmaConflicto) {
      throw new BadRequestException({
        mensaje: 'El pedido incluye platos con alérgenos declarados: el comensal debe confirmarlos expresamente (RN02)',
        codigo: 'CMD_021',
      });
    }

    // El precio y el nombre se toman de la carta: lo que envía el celular solo se comprueba
    const items = await this.valorarConCarta(dto.items);
    const total = items.reduce(
      (acc, i) => acc + i.precioUnit * i.cantidad, 0,
    );

    // Si la mesa ya tiene un mozo responsable, la nueva comanda queda a su cargo
    const atendida = await this.prisma.comanda.findFirst({
      where: { mesaId: dto.mesaId, estado: { in: ACTIVAS as any[] }, mozoId: { not: null } },
      orderBy: { mozoTomadaEn: 'desc' },
    });
    const comanda = await this.prisma.comanda.create({
      data: {
        mesaId:       dto.mesaId,
        sesionMesaId: dto.sesionMesaId,
        mozoId:       dto.mozoId ?? atendida?.mozoId ?? undefined,
        mozoNombre:   atendida?.mozoNombre ?? undefined,
        mozoTomadaEn: atendida?.mozoTomadaEn ?? undefined,
        estado:       'BORRADOR',
        totalPEN:     total,
        observaciones: dto.observaciones,
        claveIdempotencia: dto.claveIdempotencia,
        conflictoAlergeno: conflictos.length ? conflictos.join(',') : null,
        conflictoConfirmadoComensal: conflictos.length > 0,
        items: {
          create: items.map((i) => ({
            platoId:       i.platoId,
            platoNombre:   i.platoNombre,
            cantidad:      i.cantidad,
            precioUnit:    i.precioUnit,
            subtotal:      i.precioUnit * i.cantidad,
            etiquetaId:    i.etiquetaId,
            etiquetaNombre: i.etiquetaNombre,
            notas:         i.notas,
          })),
        },
      },
      include: { items: true },
    });

    this.logger.log(`Comanda creada: ${comanda.id} — Mesa: ${dto.mesaId}`);
    return comanda;
  }

  // ── 3. Confirmar comanda (BORRADOR → PENDIENTE) ────────────
  async confirmar(id: string) {
    const comanda = await this.prisma.comanda.findUnique({
      where: { id },
      include: { items: true, restricciones: true },
    });

    if (!comanda) throw new NotFoundException({ mensaje: 'Comanda no encontrada', codigo: 'CMD_001' });

    // Reintento de una confirmación que ya se aplicó (la respuesta se perdió): no se repite ni se vuelve a publicar
    if (comanda.confirmadaEn && ['PENDIENTE', 'EN_PREPARACION', 'LISTA', 'ENTREGADA'].includes(comanda.estado)) return comanda;

    // RN01: No se puede confirmar sin declaración de alergias
    if (!comanda.alergiasDeclaradas) {
      throw new BadRequestException({
        mensaje: 'Debe declarar alergias o indicar que no tiene antes de enviar a cocina (RN01)',
        codigo: 'CMD_002',
      });
    }

    if (comanda.estado !== 'BORRADOR') {
      throw new ForbiddenException({ mensaje: 'Solo se puede confirmar una comanda en estado BORRADOR', codigo: 'CMD_003' });
    }

    await this.exigirMesaAbierta(comanda.mesaId);

    // RN03: las botellas se apartan al confirmar; si no se pudo reservar, al menos se consulta la existencia
    const conEtiqueta = comanda.items.filter((x) => x.etiquetaId);
    if (conEtiqueta.length && !(await this.reservarStock(id, conEtiqueta, comanda.sesionMesaId, comanda.mesaId))) {
      for (const i of conEtiqueta) {
        const disponible = await this.stockDisponible(i.etiquetaId!);
        if (disponible !== null && disponible < i.cantidad) throw this.sinExistencias(i.etiquetaNombre ?? i.platoNombre);
      }
    }

    // Obtener alérgenos declarados
    const alergenosDeclarados = comanda.restricciones.flatMap((r) => r.alergenos);

    // Actualizar estado
    const confirmada = await this.prisma.comanda.update({
      where: { id },
      data: {
        estado:        'PENDIENTE',
        confirmadaEn:  new Date(),
        updatedAt:     new Date(),
      },
      include: { items: true },
    });

    // ── Publicar evento en RabbitMQ (ComandaConfirmada) ──────
    const evento: EventoComandaConfirmada = {
      tipo: 'comanda.confirmada',
      comandaId: confirmada.id,
      mesaId:    confirmada.mesaId,
      items: confirmada.items.map((i) => ({
        platoId:    i.platoId,
        cantidad:   i.cantidad,
        etiquetaId: i.etiquetaId ?? undefined,
      })),
      timestamp: new Date().toISOString(),
      // Campos adicionales para analítica (venta y venta cruzada)
      ...({ total: Number(confirmada.totalPEN ?? 0) } as object),
    };
    await this.mqProducer.publicar('comanda.confirmada', evento);

    // Venta cruzada: bebidas añadidas desde una sugerencia de maridaje
    for (const i of confirmada.items) {
      if (i.etiquetaId && i.notas?.startsWith('Maridaje sugerido')) {
        await this.mqProducer.publicar('maridaje.aceptado', {
          comandaId: confirmada.id, mesaId: confirmada.mesaId,
          etiquetaId: i.etiquetaId, origen: 'comandas-service',
        });
      }
    }

    // ── Emitir a cocina via WebSocket ────────────────────────
    this.cocinaGateway.emitirNuevaComanda({
      comanda: confirmada,
      alergenosDeclarados,
      tieneAlerta: alergenosDeclarados.length > 0,
    });

    this.logger.log(`Comanda confirmada: ${id} → evento publicado`);
    return confirmada;
  }

  // Última lectura correcta de la carta y la bodega: se usa solo si el otro servicio no responde
  private copiaCarta?: PlatoCarta[];
  private copiaBodega?: EtiquetaBodega[];

  private async leerLista<T>(url: string): Promise<T[] | null> {
    try {
      const r = await fetch(url, { headers: { 'Accept-Language': 'es' }, signal: AbortSignal.timeout(3000) });
      const j: any = r.ok ? await r.json() : null;
      return Array.isArray(j?.data) ? (j.data as T[]) : null;
    } catch {
      return null;
    }
  }

  private async preciosDeCarta(conPlatos: boolean, conEtiquetas: boolean): Promise<{ platos: PlatoCarta[]; etiquetas: EtiquetaBodega[] }> {
    const [carta, bodega] = await Promise.all([
      conPlatos ? this.leerLista<PlatoCarta>(`${process.env.CATALOGO_URL ?? 'http://localhost:3002/api/v1'}/carta`) : null,
      conEtiquetas ? this.leerLista<EtiquetaBodega>(`${process.env.MARIDAJE_URL ?? 'http://localhost:3003/api/v1'}/etiquetas`) : null,
    ]);
    this.copiaCarta = carta ?? this.copiaCarta;
    this.copiaBodega = bodega ?? this.copiaBodega;
    if ((conPlatos && !this.copiaCarta) || (conEtiquetas && !this.copiaBodega)) {
      throw new ServiceUnavailableException({ mensaje: 'No se pudo verificar el precio con la carta. Intente de nuevo en un momento', codigo: 'CMD_029' });
    }
    return { platos: this.copiaCarta ?? [], etiquetas: this.copiaBodega ?? [] };
  }

  private async valorarConCarta<T extends ItemAValorar>(items: T[]): Promise<T[]> {
    const { platos, etiquetas } = await this.preciosDeCarta(items.some((i) => !i.etiquetaId), items.some((i) => !!i.etiquetaId));
    return items.map((i) => {
      const valorado = valorarItem(i, platos, etiquetas);
      if (!valorado) {
        throw new ConflictException({ mensaje: `El precio de «${i.platoNombre}» cambió o ya no está en la carta. Quítelo y vuelva a agregarlo`, codigo: 'CMD_028' });
      }
      return valorado;
    });
  }

  private sinExistencias(nombre: string) {
    return new ConflictException({
      mensaje: `No hay existencias suficientes de ${nombre}. Retíralo del pedido (RN03)`,
      codigo: 'CMD_023',
    });
  }

  /** Aparta el stock en inventario. false si no se pudo reservar (sin respuesta); lanza CMD_023 si no alcanza. */
  private async reservarStock(comandaId: string, items: { etiquetaId: string | null; etiquetaNombre?: string | null; platoNombre: string; cantidad: number }[], sesion?: string | null, mesaId?: string | null): Promise<boolean> {
    let status = 0;
    let cuerpo: any = null;
    try {
      const base = process.env.INVENTARIO_URL ?? 'http://localhost:3005/api/v1';
      const r = await fetch(`${base}/existencias/reservas`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [CABECERA_SERVICIO]: claveDeServicio() },
        body: JSON.stringify({ comandaId, sesion: sesion ?? undefined, mesaId: mesaId ?? undefined, items: items.map((i) => ({ etiquetaId: i.etiquetaId, cantidad: i.cantidad })) }),
        signal: AbortSignal.timeout(3000),
      });
      status = r.status;
      cuerpo = await r.json();
    } catch {
      return false;
    }
    if (status === 400 && cuerpo?.codigo === 'INV_002') {
      // El inventario responde con su id interno: si hay una sola bebida, se nombra; si no, se avisa en general
      throw this.sinExistencias(items.length === 1 ? items[0].etiquetaNombre ?? items[0].platoNombre : 'una de las bebidas');
    }
    return cuerpo?.data?.reservado === true;
  }

  /** Existencia actual de una etiqueta en inventario; null si no se pudo consultar */
  private async stockDisponible(etiquetaId: string): Promise<number | null> {
    try {
      const base = process.env.INVENTARIO_URL ?? 'http://localhost:3005/api/v1';
      const r = await fetch(`${base}/existencias?etiqueta=${encodeURIComponent(etiquetaId)}`, { signal: AbortSignal.timeout(2000) });
      if (!r.ok) return null;
      const j: any = await r.json();
      return typeof j?.data?.stockActual === 'number' ? j.data.stockActual : null;
    } catch {
      return null;
    }
  }

  /** RN02: el chef aprueba preparar los platos con alérgenos declarados; queda en auditoría */
  async aprobarAlergenos(id: string, sesion: SesionPersonal) {
    const comanda = await this.prisma.comanda.findUnique({ where: { id } });
    if (!comanda) throw new NotFoundException({ mensaje: 'Comanda no encontrada', codigo: 'CMD_001' });
    if (!comanda.conflictoAlergeno) {
      throw new BadRequestException({ mensaje: 'La comanda no tiene platos con alérgenos declarados', codigo: 'CMD_024' });
    }
    if (comanda.alergenoAprobadoEn) return comanda;
    const actualizada = await this.prisma.comanda.update({
      where: { id },
      data: { alergenoAprobadoPor: sesion.nombre, alergenoAprobadoEn: new Date() },
    });
    await this.mqProducer.publicar('comanda.alergeno-aprobado', {
      id, comandaId: id, mesaId: comanda.mesaId, alergenos: comanda.conflictoAlergeno,
      usuarioId: sesion.id, usuario: sesion.nombre, rol: sesion.rol, origen: 'comandas-service',
    });
    this.cocinaGateway.emitirCambioEstado(id, 'ALERGENOS_APROBADOS');
    return actualizada;
  }

  /** RN11: toda modificación o anulación de una comanda ya enviada queda con usuario, fecha y motivo (log de auditoría) */
  private async auditarModificacion(
    comanda: { id: string; mesaId: string },
    accion: string,
    motivo: string,
    sesion: SesionPersonal | null,
  ) {
    await this.mqProducer.publicar('comanda.modificada', {
      tipo: 'comanda.modificada',
      comandaId: comanda.id,
      mesaId: comanda.mesaId,
      accion,
      motivo,
      usuarioId: sesion?.id,
      usuario: sesion?.nombre ?? 'Comensal (mesa)',
      rol: sesion?.rol ?? 'COMENSAL',
      timestamp: new Date().toISOString(),
      origen: 'comandas-service',
    });
  }

  // ── 4. Anular comanda (RN07: revierte stock) ───────────────
  async anular(id: string, motivo: string, sesion: SesionPersonal | null = null) {
    const comanda = await this.prisma.comanda.findUnique({ where: { id } });

    if (!comanda) throw new NotFoundException({ mensaje: 'Comanda no encontrada', codigo: 'CMD_001' });

    // Estados del esquema (el enum compartido usa minúsculas y no coincide con los de la base de datos)
    const estadosAnulables: string[] = ['BORRADOR', 'PENDIENTE', 'EN_PREPARACION'];

    if (!estadosAnulables.includes(comanda.estado)) {
      throw new ForbiddenException({ mensaje: 'La comanda no puede ser anulada en su estado actual', codigo: 'CMD_003' });
    }

    const anulada = await this.prisma.comanda.update({
      where: { id },
      data: { estado: 'ANULADA', anulada_en: new Date(), motivoAnulacion: motivo },
    });

    // Publicar evento ComandaAnulada → inventario revierte stock (RN07)
    const evento: EventoComandaAnulada = {
      tipo: 'comanda.anulada',
      comandaId: id,
      mesaId:    comanda.mesaId,
      motivo,
      timestamp: new Date().toISOString(),
    };
    await this.mqProducer.publicar('comanda.anulada', evento);
    await this.borrarSaludSinConsentimiento(id);
    if (comanda.estado !== 'BORRADOR') await this.auditarModificacion(comanda, 'ANULACION', motivo, sesion);

    this.logger.log(`Comanda anulada: ${id} — ${motivo}`);
    return anulada;
  }

  /** RN09: quien no autorizó conservar sus alergias las usa solo en este pedido; al terminar se borran. */
  private async borrarSaludSinConsentimiento(id: string) {
    const sin = await this.prisma.restriccionAlergeno?.findMany?.({ where: { comandaId: id, consentimiento: false } });
    if (sin?.length) await this.eliminarDatosSalud(id, undefined, { id: 'sistema', rol: 'ADMINISTRADOR', nombre: 'Sistema (sin consentimiento)' });
  }

  /**
   * RNF11: el comensal puede eliminar sus datos de salud (alergias declaradas) cuando el servicio terminó
   * (comanda cerrada o anulada): mientras se prepara el pedido, la cocina los necesita. Solo puede pedirlo quien tiene la
   * sesión de esa mesa, o la jefatura. Todo el borrado ocurre en una sola transacción.
   */
  async eliminarDatosSalud(id: string, sesionMesaId?: string, sesion: SesionPersonal | null = null) {
    const comanda = await this.prisma.comanda.findUnique({ where: { id }, include: { items: true } });
    if (!comanda) throw new NotFoundException({ mensaje: 'Comanda no encontrada', codigo: 'CMD_001' });

    const esJefatura = !!sesion && ['JEFE_SALON', 'ADMINISTRADOR'].includes(sesion.rol);
    if (!esJefatura && (!sesionMesaId || sesionMesaId !== comanda.sesionMesaId)) {
      throw new ForbiddenException({ mensaje: 'Solo el comensal de esta mesa puede eliminar sus datos de salud', codigo: 'CMD_026' });
    }
    // Un borrador o un pedido en curso conserva el aviso: quitarlo saltaría la aprobación del chef (RN02)
    if (!['CERRADA', 'ANULADA'].includes(comanda.estado)) {
      throw new ConflictException({
        mensaje: 'Tus datos de salud se pueden eliminar cuando termine el servicio: la cocina los necesita mientras prepara tu pedido',
        codigo: 'CMD_025',
      });
    }

    const esAlergia = (p: string) => /^(ALERGIA|SIN \(ALERGIA\))/.test(p.trim());
    const limpiar = (t?: string | null) => (t ?? '').split(' | ').filter((p) => p.trim() && !esAlergia(p)).join(' | ') || null;
    const cambiosEnItems = comanda.items
      .filter((i) => i.notas && i.notas !== limpiar(i.notas))
      .map((i) => this.prisma.detalleComanda.update({ where: { id: i.id }, data: { notas: limpiar(i.notas) } }));
    const [borradas] = await this.prisma.$transaction([
      this.prisma.restriccionAlergeno.deleteMany({ where: { comandaId: id } }),
      ...cambiosEnItems,
      this.prisma.comanda.update({ where: { id }, data: { observaciones: limpiar(comanda.observaciones), conflictoAlergeno: null } }),
    ]);
    await this.mqProducer.publicar('comanda.datos-eliminados', {
      id, comandaId: id, mesaId: comanda.mesaId, registros: (borradas as { count: number }).count,
      usuarioId: sesion?.id, usuario: sesion?.nombre ?? 'Comensal (mesa)', origen: 'comandas-service',
    });
    return { comandaId: id, registrosEliminados: (borradas as { count: number }).count };
  }

  // ── Obtener comanda por ID ─────────────────────────────────
  /** Lista comandas (para KDS / salón), opcionalmente filtradas por estado */
  async listar(estados?: string[]) {
    return this.prisma.comanda.findMany({
      where: estados?.length ? { estado: { in: estados as any[] } } : {},
      include: { items: true, restricciones: true, valoracion: true },
      orderBy: { createdAt: 'asc' },
    });
  }

  /** Avanza el estado operativo de la comanda y notifica por WebSocket */
  async cambiarEstado(id: string, estado: 'EN_PREPARACION' | 'LISTA' | 'ENTREGADA') {
    const comanda = await this.prisma.comanda.findUnique({ where: { id } });
    if (!comanda) throw new NotFoundException({ mensaje: 'Comanda no encontrada', codigo: 'CMD_001' });
    if (comanda.estado === 'BORRADOR' || comanda.estado === 'ANULADA') {
      throw new ForbiddenException({ mensaje: 'La comanda no está activa en cocina', codigo: 'CMD_003' });
    }
    // RN02: con platos de alérgenos declarados, el chef debe aprobarlos antes de empezar a preparar
    if (estado === 'EN_PREPARACION' && comanda.conflictoAlergeno && !comanda.alergenoAprobadoEn) {
      throw new ForbiddenException({ mensaje: 'El chef debe aprobar los platos con alérgenos declarados antes de prepararlos (RN02)', codigo: 'CMD_022' });
    }
    // Flujo operativo: cocina prepara (EN_PREPARACION → LISTA) y el mozo entrega (LISTA → ENTREGADA)
    const PREVIO: Record<string, string[]> = { EN_PREPARACION: ['PENDIENTE'], LISTA: ['EN_PREPARACION'], ENTREGADA: ['LISTA'] };
    if (comanda.estado !== estado && !PREVIO[estado].includes(comanda.estado)) {
      throw new ForbiddenException({ mensaje: `No se puede pasar de ${comanda.estado} a ${estado}`, codigo: 'CMD_005' });
    }
    const actualizada = await this.prisma.comanda.update({ where: { id }, data: { estado } });
    this.cocinaGateway.emitirCambioEstado(id, estado);
    return actualizada;
  }

  /**
   * El comensal pide la cuenta. Solo después de que el mozo confirmó la entrega, y habiendo calificado
   * la experiencia (o dejando constancia de que prefiere no hacerlo).
   */
  async solicitarCuenta(id: string, omitirCalificacion: boolean, metodoPago: string, efectivoPagaCon?: number) {
    const comanda = await this.prisma.comanda.findUnique({ where: { id }, include: { valoracion: true, items: true } });
    if (!comanda) throw new NotFoundException({ mensaje: 'Comanda no encontrada', codigo: 'CMD_001' });
    if (comanda.estado !== 'ENTREGADA') {
      throw new ForbiddenException({ mensaje: 'La cuenta se puede pedir cuando el mozo confirme la entrega del pedido', codigo: 'CMD_006' });
    }
    if (!comanda.valoracion && !omitirCalificacion) {
      throw new ForbiddenException({ mensaje: 'Antes de pedir la cuenta, califica tu experiencia', codigo: 'CMD_007' });
    }
    if (comanda.cuentaSolicitadaEn) return comanda;
    // El efectivo declarado debe cubrir el total (el mozo prepara el vuelto)
    const total = comanda.items.reduce((acc, i) => acc + Number(i.subtotal), 0);
    if (metodoPago === 'EFECTIVO' && efectivoPagaCon != null && efectivoPagaCon < total) {
      throw new ForbiddenException({ mensaje: 'El monto en efectivo no cubre el total de la cuenta', codigo: 'CMD_012' });
    }
    const actualizada = await this.prisma.comanda.update({
      where: { id },
      data: {
        cuentaSolicitadaEn: new Date(),
        calificacionOmitida: !comanda.valoracion,
        metodoPago,
        efectivoPagaCon: metodoPago === 'EFECTIVO' && efectivoPagaCon != null ? efectivoPagaCon : null,
      },
    });
    this.cocinaGateway.emitirCambioEstado(id, 'CUENTA_SOLICITADA');
    return actualizada;
  }

  /** El mozo confirma el pago y cierra la comanda: la mesa queda libre. Requiere que el comensal haya pedido la cuenta. */
  async cerrar(id: string) {
    const comanda = await this.prisma.comanda.findUnique({ where: { id } });
    if (!comanda) throw new NotFoundException({ mensaje: 'Comanda no encontrada', codigo: 'CMD_001' });
    if (!comanda.cuentaSolicitadaEn) {
      throw new ForbiddenException({ mensaje: 'El comensal aún no pidió la cuenta', codigo: 'CMD_010' });
    }
    const cerrada = await this.prisma.comanda.update({ where: { id }, data: { estado: 'CERRADA', cerradaEn: new Date() } });
    await this.borrarSaludSinConsentimiento(id);
    await this.cerrarMesaSinPedidos(comanda.mesaId);
    this.cocinaGateway.emitirCambioEstado(id, 'CERRADA');
    return cerrada;
  }

  /**
   * Libera la mesa sin pasar por la cuenta (el cliente se retiró, pagó en caja, mesa abierta por error).
   * Solo con el pedido entregado y sin cuenta solicitada; queda el motivo y un evento de auditoría.
   */
  async liberarSinCuenta(id: string, sesion: SesionPersonal, motivo: string) {
    const comanda = await this.prisma.comanda.findUnique({ where: { id } });
    if (!comanda) throw new NotFoundException({ mensaje: 'Comanda no encontrada', codigo: 'CMD_001' });
    if (comanda.estado !== 'ENTREGADA' || comanda.cuentaSolicitadaEn) {
      throw new ForbiddenException({
        mensaje: comanda.cuentaSolicitadaEn ? 'El comensal ya pidió la cuenta: confirma el pago para liberar la mesa' : 'Solo se puede liberar una mesa con el pedido entregado',
        codigo: 'CMD_018',
      });
    }
    const liberada = await this.prisma.comanda.update({
      where: { id },
      data: { estado: 'CERRADA', cerradaEn: new Date(), motivoAnulacion: `Liberada sin cuenta: ${motivo}` },
    });
    await this.borrarSaludSinConsentimiento(id);
    await this.cerrarMesaSinPedidos(comanda.mesaId);
    this.cocinaGateway.emitirCambioEstado(id, 'CERRADA');
    await this.mqProducer.publicar('comanda.liberada', {
      id, comandaId: id, mesaId: comanda.mesaId, usuarioId: sesion.id, usuario: sesion.nombre, rol: sesion.rol,
      motivo, origen: 'comandas-service',
    });
    return liberada;
  }

  /**
   * Un mozo toma la mesa: queda como responsable de todas sus comandas activas hasta que se cierre
   * la última y la mesa se libere. Jefe de salón y administrador pueden reasignarla.
   */
  async atenderMesa(comandaId: string, sesion: SesionPersonal) {
    const comanda = await this.prisma.comanda.findUnique({ where: { id: comandaId } });
    if (!comanda) throw new NotFoundException({ mensaje: 'Comanda no encontrada', codigo: 'CMD_001' });
    if (!ACTIVAS.includes(comanda.estado)) {
      throw new ForbiddenException({ mensaje: 'La mesa no tiene comandas activas', codigo: 'CMD_013' });
    }
    const activas = await this.prisma.comanda.findMany({ where: { mesaId: comanda.mesaId, estado: { in: ACTIVAS as any[] } } });
    const otro = activas.find((a) => a.mozoId && a.mozoId !== sesion.id);
    const esJefatura = ['JEFE_SALON', 'ADMINISTRADOR'].includes(sesion.rol);
    if (otro && !esJefatura) {
      throw new ConflictException({ mensaje: `La mesa ya la atiende ${otro.mozoNombre ?? 'otro mozo'}`, codigo: 'CMD_014' });
    }
    // Exclusión mutua: la condición va en la misma escritura, así dos mozos a la vez no pueden tomar la mesa
    const tomadas = await this.prisma.comanda.updateMany({
      where: {
        id: { in: activas.map((a) => a.id) },
        ...(esJefatura ? {} : { OR: [{ mozoId: null }, { mozoId: sesion.id }] }),
      },
      data: { mozoId: sesion.id, mozoNombre: sesion.nombre, mozoTomadaEn: new Date() },
    });
    if (tomadas && tomadas.count < activas.length) {
      throw new ConflictException({ mensaje: 'La mesa ya la atiende otro mozo', codigo: 'CMD_014' });
    }
    this.cocinaGateway.emitirCambioEstado(comandaId, 'MESA_TOMADA');
    return { mesaId: comanda.mesaId, mozoId: sesion.id, mozoNombre: sesion.nombre };
  }

  /** Un mozo solo actúa sobre las mesas que tomó; jefatura y caja no tienen esa restricción. */
  async exigirResponsable(comandaId: string, sesion: SesionPersonal) {
    if (sesion.rol !== 'MOZO') return;
    const comanda = await this.prisma.comanda.findUnique({ where: { id: comandaId } });
    if (!comanda) throw new NotFoundException({ mensaje: 'Comanda no encontrada', codigo: 'CMD_001' });
    if (!comanda.mozoId) {
      throw new ForbiddenException({ mensaje: 'Toma la mesa primero con el botón Atender', codigo: 'CMD_013' });
    }
    if (comanda.mozoId !== sesion.id) {
      throw new ForbiddenException({ mensaje: `Esta mesa la atiende ${comanda.mozoNombre ?? 'otro mozo'}`, codigo: 'CMD_014' });
    }
  }

  // ── Cambiar o anular un plato: solo los primeros 5 minutos desde la confirmación ──
  private validarVentanaDeCambio(c: { estado: string; confirmadaEn: Date | null }) {
    if (!['PENDIENTE', 'EN_PREPARACION'].includes(c.estado) || !c.confirmadaEn) {
      throw new ForbiddenException({ mensaje: 'Este pedido ya no se puede modificar', codigo: 'CMD_015' });
    }
    if (Date.now() - c.confirmadaEn.getTime() > VENTANA_CAMBIO_MS) {
      throw new ForbiddenException({ mensaje: 'Pasaron los 5 minutos para cambiar o anular platos. Consulta con tu mozo.', codigo: 'CMD_016' });
    }
  }

  private async devolverStock(etiquetaId: string, cantidad: number, comandaId: string) {
    try {
      const base = process.env.INVENTARIO_URL ?? 'http://localhost:3005/api/v1';
      await fetch(`${base}/existencias/movimientos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [CABECERA_SERVICIO]: claveDeServicio() },
        body: JSON.stringify({ etiquetaId, tipo: 'ENTRADA', cantidad, referencia: comandaId, motivo: 'Ítem anulado por el comensal' }),
      });
    } catch (e) {
      this.logger.warn(`No se pudo devolver el stock de ${etiquetaId}: ${(e as Error).message}`);
    }
  }

  async anularItem(id: string, itemId: string, sesion: SesionPersonal | null = null) {
    const comanda = await this.prisma.comanda.findUnique({ where: { id }, include: { items: true } });
    if (!comanda) throw new NotFoundException({ mensaje: 'Comanda no encontrada', codigo: 'CMD_001' });
    this.validarVentanaDeCambio(comanda);
    const item = comanda.items.find((i) => i.id === itemId);
    if (!item) throw new NotFoundException({ mensaje: 'Plato no encontrado en la comanda', codigo: 'CMD_017' });

    // Si era el único plato, se anula la comanda completa (revierte stock)
    if (comanda.items.length === 1) {
      return this.anular(id, 'Anulada por el comensal (único plato)', sesion);
    }
    await this.prisma.detalleComanda.delete({ where: { id: itemId } });
    const restantes = comanda.items.filter((i) => i.id !== itemId);
    const total = restantes.reduce((acc, i) => acc + Number(i.subtotal), 0);
    const actualizada = await this.prisma.comanda.update({ where: { id }, data: { totalPEN: total, modificadaEn: new Date() }, include: { items: true } });
    if (item.etiquetaId) await this.devolverStock(item.etiquetaId, item.cantidad, id);
    await this.auditarModificacion(comanda, 'ANULACION_ITEM', `Se anuló «${item.platoNombre}» (x${item.cantidad})`, sesion);
    this.cocinaGateway.emitirCambioEstado(id, 'COMANDA_MODIFICADA');
    return actualizada;
  }

  async cambiarItem(id: string, itemId: string, dto: { platoId: string; platoNombre: string; precioUnit: number; notas?: string }, sesion: SesionPersonal | null = null) {
    const comanda = await this.prisma.comanda.findUnique({ where: { id }, include: { items: true } });
    if (!comanda) throw new NotFoundException({ mensaje: 'Comanda no encontrada', codigo: 'CMD_001' });
    this.validarVentanaDeCambio(comanda);
    const item = comanda.items.find((i) => i.id === itemId);
    if (!item) throw new NotFoundException({ mensaje: 'Plato no encontrado en la comanda', codigo: 'CMD_017' });
    if (item.etiquetaId) {
      throw new BadRequestException({ mensaje: 'Los vinos y piscos se anulan y se piden de nuevo', codigo: 'CMD_018' });
    }
    const [nuevo] = await this.valorarConCarta([{ platoId: dto.platoId, platoNombre: dto.platoNombre, precioUnit: dto.precioUnit }]);
    await this.prisma.detalleComanda.update({
      where: { id: itemId },
      data: {
        platoId: nuevo.platoId,
        platoNombre: nuevo.platoNombre,
        precioUnit: nuevo.precioUnit,
        subtotal: nuevo.precioUnit * item.cantidad,
        notas: dto.notas ?? item.notas,
      },
    });
    const items = await this.prisma.detalleComanda.findMany({ where: { comandaId: id } });
    const total = items.reduce((acc, i) => acc + Number(i.subtotal), 0);
    const actualizada = await this.prisma.comanda.update({ where: { id }, data: { totalPEN: total, modificadaEn: new Date() }, include: { items: true } });
    await this.auditarModificacion(comanda, 'CAMBIO_ITEM', `«${item.platoNombre}» cambiado por «${nuevo.platoNombre}»`, sesion);
    this.cocinaGateway.emitirCambioEstado(id, 'COMANDA_MODIFICADA');
    return actualizada;
  }

  /**
   * Personalización de un plato ya pedido (ingredientes que se quitan, alergia, pedido especial): solo cambia las
   * notas que ve la cocina, dentro de los 5 minutos posteriores a la confirmación. La comanda queda marcada como modificada.
   */
  async personalizarItem(id: string, itemId: string, notas: string, sesion: SesionPersonal | null = null) {
    const comanda = await this.prisma.comanda.findUnique({ where: { id }, include: { items: true } });
    if (!comanda) throw new NotFoundException({ mensaje: 'Comanda no encontrada', codigo: 'CMD_001' });
    this.validarVentanaDeCambio(comanda);
    const item = comanda.items.find((i) => i.id === itemId);
    if (!item) throw new NotFoundException({ mensaje: 'Plato no encontrado en la comanda', codigo: 'CMD_017' });
    if (item.etiquetaId) {
      throw new BadRequestException({ mensaje: 'Los vinos y piscos no se personalizan', codigo: 'CMD_019' });
    }
    // El comensal solo puede cambiar las partes "SIN:" y "PEDIDO:". El resto de la nota (comensal, ALERGIA, maridaje) se
    // conserva tal como la guardó el servidor: así no se puede borrar el aviso de alergia al personalizar.
    const esPersonalizacion = (p: string) => p.startsWith('SIN: ') || p.startsWith('SIN (ALERGIA): ') || p.startsWith('PEDIDO: ');
    const partes = (t?: string | null) => (t ?? '').split(' | ').map((p) => p.trim()).filter(Boolean);
    const nuevas = [...partes(item.notas).filter((p) => !esPersonalizacion(p)), ...partes(notas).filter(esPersonalizacion)].join(' | ');
    await this.prisma.detalleComanda.update({ where: { id: itemId }, data: { notas: nuevas.slice(0, 600) || null } });
    const actualizada = await this.prisma.comanda.update({ where: { id }, data: { modificadaEn: new Date() }, include: { items: true } });
    await this.auditarModificacion(comanda, 'PERSONALIZACION_ITEM', `Notas de «${item.platoNombre}» actualizadas`, sesion);
    this.cocinaGateway.emitirCambioEstado(id, 'COMANDA_MODIFICADA');
    return actualizada;
  }

  async findById(id: string) {
    const comanda = await this.prisma.comanda.findUnique({
      where: { id },
      include: { items: true, restricciones: true, valoracion: true },
    });
    if (!comanda) throw new NotFoundException({ mensaje: 'Comanda no encontrada', codigo: 'CMD_001' });
    // Hora límite para cambiar o anular platos (y hora del servidor, para no depender del reloj del celular)
    return {
      ...comanda,
      ventanaCambioHasta: comanda.confirmadaEn && ['PENDIENTE', 'EN_PREPARACION'].includes(comanda.estado)
        ? new Date(comanda.confirmadaEn.getTime() + VENTANA_CAMBIO_MS).toISOString()
        : null,
      ahoraServidor: new Date().toISOString(),
    };
  }
}
