/**
 * admin.service.ts — Administración de la carta: disponibilidad (agotado), precios y fotos.
 * Cada cambio invalida la caché de la carta para que los comensales lo vean enseguida.
 */
import { Injectable, BadRequestException, NotFoundException, Logger } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { PrismaService } from '../prisma/prisma.service';
import { CartaService } from '../carta/carta.service';

const DIR_FOTOS = path.join(process.cwd(), 'uploads', 'platos');
const PREFIJO_URL = '/api/v1/uploads/platos/';
const MAX_BYTES = 5 * 1024 * 1024;
const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

@Injectable()
export class AdminService {
  private readonly logger = new Logger(AdminService.name);

  constructor(private readonly prisma: PrismaService, private readonly carta: CartaService) {}

  async listar() {
    const platos = await this.prisma.plato.findMany({
      where: { NOT: { tags: { has: 'RETIRADO' } } },
      orderBy: [{ seccion: 'asc' }, { codigoInterno: 'asc' }],
      select: {
        id: true, codigoInterno: true, nombreEs: true, categoria: true, seccion: true, rol: true,
        precioBase: true, disponible: true, imagenUrl: true, updatedAt: true,
      },
    });
    return platos.map((p) => ({ ...p, precioBase: Number(p.precioBase) }));
  }

  async actualizar(id: string, dto: { precioBase?: number; disponible?: boolean }) {
    const existe = await this.prisma.plato.findUnique({ where: { id }, select: { id: true } });
    if (!existe) throw new NotFoundException({ mensaje: 'Plato no encontrado', codigo: 'CAT_001' });
    if (dto.precioBase !== undefined && (!Number.isFinite(dto.precioBase) || dto.precioBase < 0 || dto.precioBase > 5000)) {
      throw new BadRequestException({ mensaje: 'El precio debe estar entre 0 y 5000 soles', codigo: 'CAT_002' });
    }
    const actualizado = await this.prisma.plato.update({
      where: { id },
      data: {
        ...(dto.precioBase !== undefined ? { precioBase: Math.round(dto.precioBase * 100) / 100 } : {}),
        ...(dto.disponible !== undefined ? { disponible: dto.disponible } : {}),
      },
    });
    await this.carta.invalidar();
    this.logger.log(`Plato ${actualizado.codigoInterno} actualizado: ${JSON.stringify(dto)}`);
    return { ...actualizado, precioBase: Number(actualizado.precioBase) };
  }

  /** RF19: plato nuevo. Sin traducciones, los demás idiomas muestran el español (RN08). */
  async crear(dto: { codigoInterno: string; nombreEs: string; descripcionEs: string; categoria: string; seccion: string; precioBase: number }) {
    const existe = await this.prisma.plato.findUnique({ where: { codigoInterno: dto.codigoInterno }, select: { id: true } });
    if (existe) throw new BadRequestException({ mensaje: `Ya existe el código ${dto.codigoInterno}`, codigo: 'CAT_008' });
    const rol = dto.categoria === 'PRINCIPAL' ? 'FONDO' : dto.categoria;
    const plato = await this.prisma.plato.create({
      data: { ...dto, categoria: dto.categoria as any, precioBase: Math.round(dto.precioBase * 100) / 100, rol, momentos: ['ALMUERZO'] },
    });
    await this.carta.invalidar();
    return { ...plato, precioBase: Number(plato.precioBase) };
  }

  /** RF19: "eliminar" un plato lo retira de la carta sin borrar la fila, que usan pedidos y reportes anteriores. */
  async retirar(id: string) {
    const plato = await this.prisma.plato.findUnique({ where: { id }, select: { codigoInterno: true, tags: true } });
    if (!plato) throw new NotFoundException({ mensaje: 'Plato no encontrado', codigo: 'CAT_001' });
    await this.prisma.plato.update({ where: { id }, data: { disponible: false, tags: [...new Set([...(plato.tags ?? []), 'RETIRADO'])] } });
    await this.carta.invalidar();
    return { codigoInterno: plato.codigoInterno, retirado: true };
  }

  async crearAlergeno(dto: { codigo: string; nombreEs: string; nombreEn: string }) {
    const existe = await this.prisma.alergeno.findUnique({ where: { codigo: dto.codigo } });
    if (existe) throw new BadRequestException({ mensaje: 'Ese alérgeno ya está en el catálogo', codigo: 'CAT_009' });
    return this.prisma.alergeno.create({ data: dto });
  }

  /** RF19: alérgenos e ingredientes de un plato, más el catálogo de alérgenos disponibles */
  async composicion(id: string) {
    const plato = await this.prisma.plato.findUnique({
      where: { id },
      include: { alergenos: { include: { alergeno: true } }, ingredientes: { include: { ingrediente: true } } },
    });
    if (!plato) throw new NotFoundException({ mensaje: 'Plato no encontrado', codigo: 'CAT_001' });
    const catalogo = await this.prisma.alergeno.findMany({ orderBy: { nombreEs: 'asc' } });
    return {
      alergenos: plato.alergenos.map((a) => a.alergeno.codigo),
      ingredientes: plato.ingredientes.map((i) => i.ingrediente.nombreEs).sort(),
      catalogoAlergenos: catalogo.map((a) => ({ codigo: a.codigo, nombre: a.nombreEs })),
    };
  }

  /** RF19: reemplaza los alérgenos y/o los ingredientes de un plato. Un ingrediente nuevo se crea en el catálogo. */
  async actualizarComposicion(id: string, dto: { alergenos?: string[]; ingredientes?: string[] }) {
    const plato = await this.prisma.plato.findUnique({ where: { id }, select: { id: true, codigoInterno: true } });
    if (!plato) throw new NotFoundException({ mensaje: 'Plato no encontrado', codigo: 'CAT_001' });

    if (dto.alergenos) {
      const codigos = [...new Set(dto.alergenos.map((c) => String(c).trim().toUpperCase()).filter(Boolean))];
      const existentes = await this.prisma.alergeno.findMany({ where: { codigo: { in: codigos } } });
      if (existentes.length !== codigos.length) {
        const faltan = codigos.filter((c) => !existentes.some((e) => e.codigo === c));
        throw new BadRequestException({ mensaje: `Alérgenos desconocidos: ${faltan.join(', ')}`, codigo: 'CAT_006' });
      }
      await this.prisma.$transaction([
        this.prisma.platoAlergeno.deleteMany({ where: { platoId: id } }),
        this.prisma.platoAlergeno.createMany({ data: existentes.map((e) => ({ platoId: id, alergenoId: e.id })) }),
      ]);
    }

    if (dto.ingredientes) {
      const nombres = [...new Set(dto.ingredientes.map((n) => String(n).trim()).filter(Boolean))].slice(0, 60);
      if (nombres.some((n) => n.length > 80)) {
        throw new BadRequestException({ mensaje: 'Cada ingrediente admite hasta 80 caracteres', codigo: 'CAT_007' });
      }
      const ids: string[] = [];
      for (const nombre of nombres) {
        const ing = await this.prisma.ingrediente.upsert({ where: { nombreEs: nombre }, update: {}, create: { nombreEs: nombre } });
        ids.push(ing.id);
      }
      await this.prisma.$transaction([
        this.prisma.platoIngrediente.deleteMany({ where: { platoId: id } }),
        this.prisma.platoIngrediente.createMany({ data: ids.map((ingredienteId) => ({ platoId: id, ingredienteId })) }),
      ]);
    }

    await this.carta.invalidar();
    this.logger.log(`Composición de ${plato.codigoInterno} actualizada`);
    return this.composicion(id);
  }

  /** Recibe la imagen como data URL (base64), la guarda y la asocia al plato. */
  async subirFoto(id: string, imagen: string) {
    const plato = await this.prisma.plato.findUnique({ where: { id } });
    if (!plato) throw new NotFoundException({ mensaje: 'Plato no encontrado', codigo: 'CAT_001' });
    const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(imagen ?? '');
    if (!m) throw new BadRequestException({ mensaje: 'La foto debe ser JPG, PNG o WEBP', codigo: 'CAT_003' });
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length > MAX_BYTES) throw new BadRequestException({ mensaje: 'La foto supera los 5 MB', codigo: 'CAT_004' });

    fs.mkdirSync(DIR_FOTOS, { recursive: true });
    const archivo = `${plato.codigoInterno}-${Date.now()}.${EXT[m[1]]}`;
    fs.writeFileSync(path.join(DIR_FOTOS, archivo), buf);

    // Borra la foto subida anteriormente (las del PDF original no se tocan)
    if (plato.imagenUrl?.startsWith(PREFIJO_URL)) {
      fs.promises.unlink(path.join(DIR_FOTOS, path.basename(plato.imagenUrl))).catch(() => undefined);
    }
    const actualizado = await this.prisma.plato.update({ where: { id }, data: { imagenUrl: PREFIJO_URL + archivo } });
    await this.carta.invalidar();
    this.logger.log(`Foto de ${plato.codigoInterno} actualizada (${Math.round(buf.length / 1024)} KB)`);
    return { imagenUrl: actualizado.imagenUrl };
  }
}
