import React, { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react';
import { io, Socket } from 'socket.io-client';
import {
  Plato, EtiquetaTacama, ItemCarrito, MaridajeRecomendacion, EstadoComanda, Alergeno, PerfilComensal, Momento, Comensal,
} from '../types';
import { api, ApiError } from '../lib/api';
import { mensajeStock } from '../lib/stock';
import { codigoDeBodega, recortarEtiqueta } from '../lib/apartados';
import { useApartados } from './useApartados';
import { VERSION_TERMINOS } from '../lib/legal';
import { recomendarPlatos, armarMenuRecomendado, armarMenuPopular, PlatoRecomendado, MenuRecomendado } from '../lib/recomendar';
import { texto, ClaveTexto, Idioma, detectarIdioma, ALERGENOS_NOMBRE } from '../lib/i18n';
import { esOtro, textoDeOtro, textosOtros, soloCodigosDeAlergeno } from '../lib/alergias';
import { leerSesionLocal, guardarSesionLocal, leerJsonSesion } from '../lib/almacen';
import { PedidoEnCola, leerCola, guardarCola, borrarCola, recuperarCola } from '../lib/colaOffline';
import { conCopia } from '../lib/bd';
import { Personalizacion, hayPersonalizacion, notaPersonalizacion, notasSinPersonalizacion, unirNotas } from '../lib/personalizar';

// La línea del carrito se identifica con "plato::comensal" y, si el mismo plato se pide con otra personalización, "#sufijo"
const baseDeLinea = (lineaId: string) => lineaId.split('#')[0];
const sufijoDeLinea = (lineaId?: string) => (lineaId && lineaId.includes('#') ? '#' + lineaId.split('#')[1] : '');
const mismaPersonalizacion = (a: Partial<Personalizacion>, b: Partial<Personalizacion>) =>
  JSON.stringify([a.sin ?? [], !!a.sinAlergia, (a.pedido ?? '').trim()]) === JSON.stringify([b.sin ?? [], !!b.sinAlergia, (b.pedido ?? '').trim()]);

interface AppContextType {
  mesa: string;
  idioma: Idioma;
  setIdioma: (idioma: Idioma) => void;
  alergiasDeclaradas: string[]; // alergias del comensal activo
  setAlergiasDeclaradas: (alergias: string[]) => void;
  comensales: Comensal[];
  activoIdx: number;
  mesaConfigurada: boolean;
  iniciarMesa: (cantidad: number) => void;
  seleccionarComensal: (idx: number) => void;
  avanzarComensal: () => void;
  retrocederComensal: () => void;
  terminosAceptados: boolean;
  aceptarTerminos: (conservarSalud: boolean) => void;
  aviso: string | null;
  cambiarTamanoGrupo: (cantidad: number) => void;
  reiniciarMesa: () => void;
  terminarConfiguracion: () => void;
  renombrarComensal: (idx: number, nombre: string) => void;
  nombreComensal: (c: Comensal) => string;
  reasignarItem: (lineaId: string, comensalId: string) => void;
  personalizarItem: (lineaId: string, p: Personalizacion) => void;
  personalizarItemServidor: (item: ItemServidor, p: Personalizacion) => Promise<void>;
  alergenosCatalogo: Alergeno[];
  momento: Momento;
  setMomento: (m: Momento) => void;
  perfil: PerfilComensal | null;
  guardarPerfil: (p: PerfilComensal | null) => void;
  recomendados: PlatoRecomendado[];
  menuRecomendado: MenuRecomendado | null;
  mostrarRecomendacion: boolean;
  setMostrarRecomendacion: (v: boolean) => void;
  t: (clave: ClaveTexto, vars?: Record<string, string | number>) => string;
  nombreAlergeno: (codigo: string) => string;
  modalAlergenosAbierto: boolean;
  setModalAlergenosAbierto: (abierto: boolean) => void;
  platos: Plato[];
  etiquetas: EtiquetaTacama[];
  cargandoCarta: boolean;
  errorCarta: string | null;
  cartaDeCopia: boolean;
  carrito: ItemCarrito[];
  agregarAlCarrito: (item: Omit<ItemCarrito, 'cantidad'>, cantidad?: number) => void;
  eliminarDelCarrito: (id: string) => void;
  actualizarCantidad: (id: string, delta: number) => void;
  limpiarCarrito: () => void;
  totalPEN: number;
  comandaActivaId: string | null;
  estadoComanda: EstadoComanda | null;
  confirmarComanda: (opts?: { mayorEdad?: boolean; conflictos?: string[]; confirmaConflicto?: boolean }) => Promise<void>;
  obtenerMaridajes: (plato: Plato) => Promise<MaridajeRecomendacion[]>;
  eliminarDatosSalud: () => Promise<string>;
  leerPedidosPrevios: () => Promise<PedidoPrevio[]>;
  pedidoEnCola: boolean; // RNF14: hay un pedido guardado sin conexión, pendiente de envío
  errorCola: string | null;
  registrarRespuestaMaridaje: (reglaId: string | undefined, respuesta: 'ACEPTADA' | 'MODIFICADA' | 'RECHAZADA') => Promise<void>;
  csatEnviado: boolean;
  enviarCsat: (puntuacion: number, comentario: string) => Promise<void>;
  /** Pedido tal como lo registró el servidor (con ids de ítem y hora límite para cambios) */
  comandaServidor: ComandaServidor | null;
  anularItem: (itemId: string) => Promise<void>;
  cambiarItem: (itemId: string, plato: Plato) => Promise<void>;
  /** true si el ítem del carrito corresponde a un plato o etiqueta que ya se agotó */
  itemAgotado: (item: ItemCarrito) => boolean;
  /** Aviso dinámico de stock de una etiqueta ("¡Últimas 3 botellas!"), o null */
  avisoStock: (codigoEtiqueta: string) => string | null;
  cuenta: { solicitada: boolean; metodoPago: string | null };
  solicitarCuenta: (omitirCalificacion: boolean, metodoPago: string, efectivoPagaCon?: number) => Promise<void>;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

// Mapa categoría del backend → categoría de la UI
const CATEGORIA: Record<string, Plato['categoria']> = {
  ENTRADA: 'ENTRADA', PRINCIPAL: 'FONDO', FONDO: 'FONDO', POSTRE: 'POSTRE', BEBIDA: 'BEBIDA',
};

const esPisco = (tipo: string) => tipo.startsWith('PISCO');
// La carta no define precio por copa; se estima en un cuarto de botella para vinos
const precioCopa = (tipo: string, botella: number) => (esPisco(tipo) ? undefined : Math.round(botella / 4));

const ESTADO_UI: Record<string, EstadoComanda> = {
  BORRADOR: 'CREADA', PENDIENTE: 'CONFIRMADA', EN_PREPARACION: 'EN_PREPARACION',
  LISTA: 'LISTA', ENTREGADA: 'SERVIDA', CERRADA: 'CERRADA', ANULADA: 'ANULADA',
};

export interface PedidoPrevio { id: string; estado: string; items: { cantidad: number; platoNombre: string; precioUnit: number }[] }
interface Historial { id: string; sesion: string }
interface SesionMesa { tokenMesa: string; mesaId: string; numeroMesa: number }
/** La sesión de mesa se conserva en la pestaña: al recargar sigue siendo la misma y el servidor reconoce sus pedidos. */
const sesionGuardada = (qr: string): SesionMesa | null => {
  const s = leerJsonSesion<SesionMesa>('tacama.sesion:' + qr);
  if (!s?.tokenMesa) return null;
  try {
    const { exp } = JSON.parse(atob(s.tokenMesa.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return exp * 1000 > Date.now() + 60000 ? s : null;
  } catch {
    return null;
  }
};

export interface ItemServidor {
  id: string;
  platoId: string;
  platoNombre: string;
  cantidad: number;
  precioUnit: number;
  etiquetaId?: string | null;
  notas?: string | null;
}
export interface ComandaServidor {
  items: ItemServidor[];
  /** Hora límite (ms) para cambiar o anular platos, ya corregida con el reloj del servidor */
  ventanaHasta: number | null;
}

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // El QR de la mesa llega por URL (?mesa=QR-MESA-004); por defecto la mesa 4
  const qr = new URLSearchParams(window.location.search).get('mesa') ?? 'QR-MESA-004';

  // 'mesa' se calcula con el idioma activo: número de mesa o estado de conexión
  const [previa] = useState(() => sesionGuardada(qr));
  const [mesaNumero, setMesaNumero] = useState<number | null>(previa?.numeroMesa ?? null);
  const [mesaEstado, setMesaEstado] = useState<'conectando' | 'ok' | 'error'>(previa ? 'ok' : 'conectando');
  const [mesaId, setMesaId] = useState<string | null>(previa?.mesaId ?? null);
  const [tokenMesa, setTokenMesa] = useState<string | null>(previa?.tokenMesa ?? null);
  const tokenRef = useRef<string | null>(tokenMesa);
  tokenRef.current = tokenMesa;
  // Idioma detectado desde la configuración del dispositivo; se actualiza si el usuario la cambia
  const [idioma, setIdioma] = useState<Idioma>(detectarIdioma);
  useEffect(() => {
    const alCambiar = () => setIdioma(detectarIdioma());
    window.addEventListener('languagechange', alCambiar);
    return () => window.removeEventListener('languagechange', alCambiar);
  }, []);
  useEffect(() => {
    document.documentElement.lang = idioma;
  }, [idioma]);
  // Momento del día: antes de las 11:00 se propone desayuno, luego almuerzo; el comensal puede cambiarlo
  const [momento, setMomentoEstado] = useState<Momento>(() => {
    const g = leerSesionLocal('tacama.momento');
    if (g === 'desayuno' || g === 'almuerzo') return g;
    return new Date().getHours() < 11 ? 'desayuno' : 'almuerzo';
  });
  const setMomento = (m: Momento) => {
    setMomentoEstado(m);
    guardarSesionLocal('tacama.momento', m);
  };
  // ── Comensales de la mesa: un solo celular puede pedir por varias personas, cada una con su perfil ──
  type Grupo = { comensales: Comensal[]; activoIdx: number; configurada: boolean };
  const [grupo, setGrupo] = useState<Grupo>(() => leerJsonSesion<Grupo>('tacama.mesa') ?? { comensales: [], activoIdx: 0, configurada: false });
  const actualizarGrupo = (fn: (g: Grupo) => Grupo) =>
    setGrupo((prev) => {
      const nuevo = fn(prev);
      guardarSesionLocal('tacama.mesa', JSON.stringify(nuevo));
      return nuevo;
    });
  const comensales = grupo.comensales;
  const activoIdx = Math.min(grupo.activoIdx, Math.max(comensales.length - 1, 0));
  const activo: Comensal | undefined = comensales[activoIdx];
  const perfil: PerfilComensal | null = activo?.perfil ?? null;
  const alergiasDeclaradas: string[] = activo?.alergias ?? [];
  const mesaConfigurada = grupo.configurada;

  const modificarActivo = (fn: (c: Comensal) => Comensal) =>
    actualizarGrupo((g) => ({ ...g, comensales: g.comensales.map((c, i) => (i === Math.min(g.activoIdx, g.comensales.length - 1) ? fn(c) : c)) }));
  const guardarPerfil = (p: PerfilComensal | null) => modificarActivo((c) => ({ ...c, perfil: p }));
  const setAlergiasDeclaradas = (alergias: string[]) => modificarActivo((c) => ({ ...c, alergias }));
  const iniciarMesa = (cantidad: number) =>
    actualizarGrupo(() => ({
      comensales: Array.from({ length: cantidad }, (_, i) => ({ id: 'c' + (i + 1), nombre: '', perfil: null, alergias: [] })),
      activoIdx: 0,
      configurada: false,
    }));
  const seleccionarComensal = (idx: number) => actualizarGrupo((g) => ({ ...g, activoIdx: idx }));
  const avanzarComensal = () => actualizarGrupo((g) => ({ ...g, activoIdx: Math.min(g.activoIdx + 1, g.comensales.length - 1) }));
  const retrocederComensal = () => actualizarGrupo((g) => ({ ...g, activoIdx: Math.max(g.activoIdx - 1, 0) }));
  // Cambia el tamaño del grupo conservando los perfiles existentes. Si crece, los nuevos comensales se
  // configuran a continuación; si se reduce, lo pedido por quienes se quitan pasa al primer comensal.
  const cambiarTamanoGrupo = (cantidad: number) => {
    const actual = grupo.comensales;
    if (cantidad === actual.length || cantidad < 1) return;
    if (cantidad > actual.length) {
      let sig = Math.max(0, ...actual.map((c) => Number(c.id.slice(1)) || 0)) + 1;
      const nuevos: Comensal[] = Array.from({ length: cantidad - actual.length }, () => ({ id: 'c' + sig++, nombre: '', perfil: null, alergias: [] }));
      actualizarGrupo((g) => ({ comensales: [...g.comensales, ...nuevos], activoIdx: g.comensales.length, configurada: false }));
      return;
    }
    const quitados = new Set(actual.slice(cantidad).map((c) => c.id));
    const destino = actual[0].id;
    setCarrito((prev) => {
      const out: ItemCarrito[] = [];
      for (const i of prev) {
        const it = quitados.has(i.comensalId ?? '') ? { ...i, comensalId: destino, lineaId: i.id + '::' + destino } : i;
        const dup = out.findIndex((o) => clave(o) === clave(it));
        if (dup >= 0) out[dup] = { ...out[dup], cantidad: out[dup].cantidad + it.cantidad };
        else out.push(it);
      }
      return out;
    });
    actualizarGrupo((g) => ({ ...g, comensales: g.comensales.slice(0, cantidad), activoIdx: Math.min(g.activoIdx, cantidad - 1) }));
  };
  const reiniciarMesa = () => actualizarGrupo(() => ({ comensales: [], activoIdx: 0, configurada: false }));
  const terminarConfiguracion = () => actualizarGrupo((g) => ({ ...g, configurada: true }));
  const renombrarComensal = (idx: number, nombre: string) =>
    actualizarGrupo((g) => ({ ...g, comensales: g.comensales.map((c, i) => (i === idx ? { ...c, nombre } : c)) }));
  // Aceptación de términos y datos: solo vale para esta visita (sessionStorage), no se guarda en servidor
  const [terminosAceptados, setTerminosAceptados] = useState<boolean>(() => {
    // Solo vale la aceptación de la versión vigente de los términos
    const g = leerSesionLocal('tacama.terminos');
    if (g === '1') return true;
    return !!g && leerJsonSesion<{ v?: string }>('tacama.terminos')?.v === VERSION_TERMINOS;
  });
  const aceptarTerminos = (conservarSalud: boolean) => {
    setTerminosAceptados(true);
    guardarSesionLocal('tacama.terminos', JSON.stringify({ v: VERSION_TERMINOS, ts: new Date().toISOString(), salud: conservarSalud }));
  };
  // Aviso breve al agregar un plato a la comanda
  const [aviso, setAviso] = useState<string | null>(null);
  const avisoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mostrarAviso = (msg: string) => {
    setAviso(msg);
    if (avisoTimer.current) clearTimeout(avisoTimer.current);
    avisoTimer.current = setTimeout(() => setAviso(null), 2200);
  };
  const [mostrarRecomendacion, setMostrarRecomendacion] = useState<boolean>(false);
  const [alergenosCatalogo, setAlergenosCatalogo] = useState<Alergeno[]>([]);
  const [modalAlergenosAbierto, setModalAlergenosAbierto] = useState<boolean>(false);
  // El carrito sobrevive a una recarga de la pestaña (RNF14)
  const [carrito, setCarrito] = useState<ItemCarrito[]>(() => leerJsonSesion<ItemCarrito[]>('tacama.carrito:' + qr) ?? []);
  useEffect(() => { guardarSesionLocal('tacama.carrito:' + qr, JSON.stringify(carrito)); }, [carrito, qr]);
  const [comandaActivaId, setComandaActivaId] = useState<string | null>(null);
  const [estadoComanda, setEstadoComanda] = useState<EstadoComanda | null>(null);
  const [pedidoEnCola, setPedidoEnCola] = useState<boolean>(() => !!leerCola());
  const [errorCola, setErrorCola] = useState<string | null>(null);
  const [csatEnviado, setCsatEnviado] = useState<boolean>(false);
  const [comandaServidor, setComandaServidor] = useState<ComandaServidor | null>(null);
  const sincronizarRef = useRef<() => Promise<void>>(async () => undefined);
  const [cuenta, setCuenta] = useState<{ solicitada: boolean; metodoPago: string | null }>({ solicitada: false, metodoPago: null });
  const [platos, setPlatos] = useState<Plato[]>([]);
  const [etiquetas, setEtiquetas] = useState<EtiquetaTacama[]>([]);
  const [cargandoCarta, setCargandoCarta] = useState<boolean>(true);
  const [errorCarta, setErrorCarta] = useState<string | null>(null);
  const [cartaDeCopia, setCartaDeCopia] = useState<boolean>(false);
  useEffect(() => { void recuperarCola().then((hay) => { if (hay) setPedidoEnCola(true); }); }, []);
  const comandaRef = useRef<string | null>(null);
  // El pedido activo se recuerda en sessionStorage (por mesa): si se recarga la página, el seguimiento no se pierde
  const claveComanda = 'tacama.comanda:' + qr;

  // ── Sesión de mesa por QR ───────────────────────────────────
  useEffect(() => {
    if (previa) return;
    let activo = true;
    const abrir = (intento: number) =>
      api<{ tokenMesa: string; mesaId: string; numeroMesa: number }>(`/mesas/${qr}/sesion`)
        .then((s) => {
          if (!activo) return;
          guardarSesionLocal('tacama.sesion:' + qr, JSON.stringify(s));
          setTokenMesa(s.tokenMesa);
          setMesaId(s.mesaId);
          setMesaNumero(s.numeroMesa);
          setMesaEstado('ok');
        })
        .catch(() => {
          if (!activo) return;
          if (intento < 5) setTimeout(() => abrir(intento + 1), 2000);
          else setMesaEstado('error');
        });
    abrir(1);
    return () => { activo = false; };
  }, [qr]);

  // ── Carta localizada (RF02: Accept-Language). Se vuelve a leer cada 45 s: lo que administración marca como agotado se actualiza solo ──
  const cargarCarta = useCallback(async (): Promise<Plato[]> => {
    const { datos: data, deCopia } = await conCopia(`carta:${idioma}`, async () => (await api<{ data: any[] }>('/carta', { idioma })).data);
    setCartaDeCopia(deCopia);
    const catalogo = new Map<string, Alergeno>();
    const lista = data.map((p) => {
      (p.alergenos ?? []).forEach((a: any) => catalogo.set(a.codigo, { codigo: a.codigo, nombre: a.nombre }));
      return {
        id: p.id,
        codigo: p.codigoInterno,
        nombre: p.nombre,
        descripcion: p.descripcion,
        precioPEN: Number(p.precioBase),
        categoria: CATEGORIA[p.categoria] ?? 'FONDO',
        imagenUrl: p.imagenUrl ?? undefined,
        alergenos: (p.alergenos ?? []).map((a: any) => ({ codigo: a.codigo, nombre: a.nombre })),
        disponible: p.disponible,
        seccion: p.seccion ?? 'ESPECIALIDADES',
        esVegetariano: !!p.esVegetariano,
        libreLactosa: !!p.libreLactosa,
        picante: p.picante ?? 0,
        estilo: p.estilo ?? null,
        tags: p.tags ?? [],
        maridajeTexto: p.maridajeTexto ?? null,
        rol: p.rol ?? 'FONDO',
        momentos: p.momentos?.length ? p.momentos : ['ALMUERZO'],
      } as Plato;
    });
    setPlatos(lista);
    setAlergenosCatalogo((prev) => {
      const m = new Map(prev.map((a) => [a.codigo, a]));
      catalogo.forEach((v, k) => m.set(k, v));
      return [...m.values()];
    });
    setErrorCarta(null);
    return lista;
  }, [idioma]);

  useEffect(() => {
    setCargandoCarta(true);
    cargarCarta()
      .catch((e) => setErrorCarta(e.message ?? 'No se pudo cargar la carta'))
      .finally(() => setCargandoCarta(false));
    const timer = setInterval(() => { cargarCarta().catch(() => undefined); }, 45000);
    return () => clearInterval(timer);
  }, [cargarCarta]);

  // ── Catálogo de etiquetas + stock en tiempo real ────────────
  const cargarEtiquetas = useCallback(async () => {
    try {
      const [{ datos: etq }, { datos: stock }] = await Promise.all([
        conCopia('etiquetas', async () => (await api<{ data: any[] }>('/etiquetas')).data),
        // Con el token de mesa, el servidor descuenta lo que otras mesas tienen en su carrito (libres)
        conCopia('existencias', async () => (await api<{ data: any[] }>('/existencias/todas', { token: tokenRef.current ?? undefined })).data),
      ]);
      const stockPorSku = new Map<string, any>(stock.map((s) => [s.sku, s]));
      const lista: EtiquetaTacama[] = etq.map((e) => {
        const st = stockPorSku.get(e.codigoInterno);
        const sinStock = !st || !!st.agotado || st.stockActual <= 0;
        const quedan = sinStock ? 0 : Math.min(st.stockActual, st.libres ?? st.stockActual);
        const agotado = quedan <= 0;
        return {
          id: e.codigoInterno,
          nombre: e.nombre,
          linea: e.cepa ?? '',
          tipo: e.tipo,
          precioBotellaPEN: Number(e.precioLista),
          precioCopaPEN: precioCopa(e.tipo, Number(e.precioLista)),
          // Una etiqueta agotada desde administración no se ofrece aunque quede stock físico
          stockActual: quedan,
          agotado,
          apartada: agotado && !sinStock,
          nivel: agotado ? 'AGOTADO' : st.nivel,
          minutosRestantes: st?.minutosRestantes ?? null,
          notaCata: e.notasDegust ?? e.descripcionEs,
          maridajeSugerido: e.maridajeGeneral ?? '',
        };
      });
      setEtiquetas(lista);
      return lista;
    } catch {
      /* la carta de platos sigue operativa aunque falle la bodega */
      return [] as EtiquetaTacama[];
    }
  }, []);
  useEffect(() => {
    cargarEtiquetas();
    const timer = setInterval(cargarEtiquetas, 10000); // los apartados de otras mesas cambian rápido
    return () => clearInterval(timer);
  }, [cargarEtiquetas, tokenMesa]);

  // ── Apartado temporal: lo que está en el carrito se reserva unos minutos para esta mesa ──
  useApartados({
    carrito,
    token: tokenMesa,
    pausarLiberacion: pedidoEnCola,
    alRechazar: (codigo, maximo, motivo) => {
      mostrarAviso(texto(idioma, motivo === 'INV_009' ? 'botellaApartada' : motivo === 'INV_012' ? 'topeApartado' : 'sinStockBebida'));
      setCarrito((prev) => recortarEtiqueta(prev, codigo, maximo));
      void cargarEtiquetas();
    },
  });

  // ── Estado de la comanda en tiempo real (WebSocket + sondeo de respaldo) ──
  useEffect(() => {
    const socket: Socket = io(`${import.meta.env.VITE_SOCKET_URL ?? ''}/cocina`, { query: { rol: 'comensal' } });
    // Al recargar la página se retoma el pedido guardado; si ya terminó o no existe, se descarta
    let restaurando = false;
    const descartarComanda = () => {
      comandaRef.current = null;
      guardarSesionLocal(claveComanda, '');
      setComandaActivaId(null);
      setEstadoComanda(null);
      setComandaServidor(null);
    };
    // Lee la comanda: estado, si pidió la cuenta y si ya calificó
    const sincronizar = async () => {
      if (!comandaRef.current || !tokenRef.current) return;
      try {
        const { data } = await api<{ data: { estado: string; cuentaSolicitadaEn?: string | null; valoracion?: unknown; metodoPago?: string | null; items?: any[]; ventanaCambioHasta?: string | null; ahoraServidor?: string } }>(`/comandas/${comandaRef.current}`, { token: tokenRef.current });
        if (restaurando && (data.estado === 'CERRADA' || data.estado === 'ANULADA')) {
          restaurando = false;
          descartarComanda();
          return;
        }
        restaurando = false;
        if (data.estado === 'CERRADA' || data.estado === 'ANULADA') guardarSesionLocal(claveComanda, '');
        setEstadoComanda(ESTADO_UI[data.estado] ?? null);
        setCuenta({ solicitada: !!data.cuentaSolicitadaEn, metodoPago: data.metodoPago ?? null });
        if (data.valoracion) setCsatEnviado(true);
        // Reloj del servidor: la hora límite de cambios no depende de la hora del celular
        const desfase = data.ahoraServidor ? Date.parse(data.ahoraServidor) - Date.now() : 0;
        setComandaServidor({
          items: (data.items ?? []).map((i: any) => ({
            id: i.id, platoId: i.platoId, platoNombre: i.platoNombre, cantidad: i.cantidad,
            precioUnit: Number(i.precioUnit), etiquetaId: i.etiquetaId, notas: i.notas,
          })),
          ventanaHasta: data.ventanaCambioHasta ? Date.parse(data.ventanaCambioHasta) - desfase : null,
        });
      } catch (e) {
        // La comanda ya no existe: se olvida; cualquier otro fallo se reintenta en el próximo ciclo
        if (e instanceof ApiError && (e.status === 404 || e.status === 403 || e.status === 401)) descartarComanda();
      }
    };
    sincronizarRef.current = sincronizar;
    const guardada = leerSesionLocal(claveComanda);
    if (guardada && !comandaRef.current) {
      restaurando = true;
      comandaRef.current = guardada;
      setComandaActivaId(guardada.slice(0, 8).toUpperCase());
      sincronizar();
    }
    socket.on('cocina:estado_cambiado', (p: { comandaId: string }) => {
      if (p.comandaId === comandaRef.current) sincronizar();
    });
    const timer = setInterval(sincronizar, 6000);
    return () => { socket.close(); clearInterval(timer); };
  }, []);

  const agregarAlCarrito = (item: Omit<ItemCarrito, 'cantidad'>, cantidad: number = 1) => {
    // El ítem se asigna al comensal activo (se puede reasignar desde la comanda)
    const comensalId = item.comensalId ?? activo?.id;
    const lineaId = item.id + '::' + comensalId;
    const quien = comensales.length > 1 && activo ? ' ' + texto(idioma, 'toastPara', { c: nombreComensal(activo) }) : '';
    mostrarAviso(texto(idioma, 'toastAgregado', { n: item.nombre }) + quien);
    setCarrito((prev) => {
      // Se suma a la línea del mismo plato y comensal que no esté personalizada; si no hay, se crea una línea nueva
      const idx = prev.findIndex((i) => baseDeLinea(i.lineaId ?? i.id) === lineaId && !hayPersonalizacion(i));
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = { ...copy[idx], cantidad: copy[idx].cantidad + cantidad };
        return copy;
      }
      const existeBase = prev.some((i) => (i.lineaId ?? i.id) === lineaId);
      return [...prev, { ...item, comensalId, lineaId: existeBase ? lineaId + '#' + Date.now().toString(36) : lineaId, cantidad }];
    });
  };

  const clave = (i: ItemCarrito) => i.lineaId ?? i.id;
  const eliminarDelCarrito = (lineaId: string) => setCarrito((prev) => prev.filter((i) => clave(i) !== lineaId));

  const actualizarCantidad = (lineaId: string, delta: number) => {
    setCarrito((prev) =>
      prev
        .map((item) => {
          if (clave(item) !== lineaId) return item;
          const n = item.cantidad + delta;
          return n > 0 ? { ...item, cantidad: n } : null;
        })
        .filter(Boolean) as ItemCarrito[],
    );
  };

  const reasignarItem = (lineaId: string, comensalId: string) => {
    setCarrito((prev) => {
      const origen = prev.find((i) => clave(i) === lineaId);
      if (!origen) return prev;
      let nuevaLinea = origen.id + '::' + comensalId + sufijoDeLinea(origen.lineaId);
      const resto = prev.filter((i) => clave(i) !== lineaId);
      const existente = resto.findIndex((i) => clave(i) === nuevaLinea);
      if (existente >= 0 && mismaPersonalizacion(resto[existente], origen)) {
        // si ya había el mismo ítem, con lo mismo pedido, para ese comensal, se suman las cantidades
        const copy = [...resto];
        copy[existente] = { ...copy[existente], cantidad: copy[existente].cantidad + origen.cantidad };
        return copy;
      }
      // Con una personalización distinta no se funden: se perdería el "sin" o la marca de alergia de una de las dos
      if (existente >= 0) nuevaLinea += '#' + Date.now().toString(36);
      return prev.map((i) => (clave(i) === lineaId ? { ...i, comensalId, lineaId: nuevaLinea } : i));
    });
  };

  // Personalización de un plato todavía en el carrito (ingredientes que se quitan y pedido especial)
  const personalizarItem = (lineaId: string, p: Personalizacion) =>
    setCarrito((prev) => prev.map((i) => (clave(i) === lineaId ? { ...i, sin: p.sin, sinAlergia: p.sinAlergia && p.sin.length > 0, pedido: p.pedido.trim() || undefined } : i)));

  const limpiarCarrito = () => setCarrito([]);
  const totalPEN = carrito.reduce((acc, item) => acc + item.precioPEN * item.cantidad, 0);

  const t = (clave: ClaveTexto, vars?: Record<string, string | number>) => texto(idioma, clave, vars);
  const nombreComensal = (c: Comensal) => c.nombre.trim() || texto(idioma, 'comensalN', { n: comensales.indexOf(c) + 1 });
  const nombreAlergeno = (codigo: string) => (esOtro(codigo) ? texto(idioma, 'alergiaOtro', { n: textoDeOtro(codigo) }) : ALERGENOS_NOMBRE[codigo]?.[idioma] ?? alergenosCatalogo.find((a) => a.codigo === codigo)?.nombre ?? codigo);
  const mesa =
    mesaEstado === 'ok' ? `${texto(idioma, 'mesa')} ${String(mesaNumero).padStart(2, '0')}` : texto(idioma, mesaEstado === 'error' ? 'mesaSinConexion' : 'mesaConectando');
  const recomendados =
    perfil && !perfil.omitido ? recomendarPlatos(platos, perfil, alergiasDeclaradas, momento) : [];
  // Sin perfil de gustos (omitió preferencias) o sin coincidencias: se sugieren los más solicitados
  const menuRecomendado = (() => {
    if (!perfil || platos.length === 0) return null;
    if (!perfil.omitido || perfil.esNino) {
      const m = armarMenuRecomendado(platos, perfil, alergiasDeclaradas, momento);
      if (m.entrada.length + m.fondo.length + m.postre.length > 0) return m;
    }
    return armarMenuPopular(platos, alergiasDeclaradas, momento);
  })();

  // ── Maridaje (RF06): hasta 3 etiquetas con stock ────────────
  const obtenerMaridajes = async (plato: Plato): Promise<MaridajeRecomendacion[]> => {
    // RN13: el segmento sale de lo que el comensal declaró (peruano / extranjero); sin eso, del idioma
    const segmento = perfil ? (perfil.origen === 'extranjero' ? 'EXTRANJERO' : 'NACIONAL') : idioma === 'es' ? 'NACIONAL' : 'EXTRANJERO';
    try {
      const { data } = await api<{ data: any[] }>(`/maridajes?plato=${encodeURIComponent(plato.codigo)}&segmento=${segmento}`);
      return data.map((r) => ({
        etiquetaId: r.codigoInterno,
        nombre: r.nombre,
        linea: r.cepa ?? '',
        tipo: r.tipo,
        precioBotellaPEN: r.precioLista,
        precioCopaPEN: precioCopa(r.tipo, r.precioLista),
        stockActual: r.stockDisponible,
        explicacionSommelier: r.motivo ?? r.descripcion,
        puntuacionAfinidad: r.puntaje * 10,
        reglaId: r.reglaId,
      }));
    } catch {
      return [];
    }
  };

  // RNF11: elimina las alergias declaradas (en el servidor, si ya hay comanda, y en este dispositivo)
  const eliminarDatosSalud = async (): Promise<string> => {
    // Todos los pedidos de la visita, también los ya cerrados: solo se confirma si el servidor borró cada uno
    for (const h of historial()) {
      try {
        await api(`/comandas/${h.id}/datos-salud`, { method: 'DELETE', headers: { 'X-Sesion-Mesa': h.sesion } });
      } catch (e: any) {
        if (!(e instanceof ApiError && e.status === 404)) return e?.message ?? 'No se pudieron eliminar los datos';
      }
    }
    // Se borra también del almacenamiento de la sesión, y se pide declarar de nuevo (no queda como "sin alergias")
    actualizarGrupo((g) => ({
      ...g,
      comensales: g.comensales.map((c) => ({ ...c, alergias: [], perfil: c.perfil ? { ...c.perfil, alergiasRespondidas: false } : c.perfil })),
    }));
    return 'ok';
  };

  const leerPedidosPrevios = async (): Promise<PedidoPrevio[]> => {
    const otros = historial().filter((h) => h.id !== comandaRef.current);
    const leidos = await Promise.all(otros.map((h) =>
      api<{ data: any }>(`/comandas/${h.id}`, { token: tokenRef.current ?? undefined })
        .then(({ data }) => ({ id: data.id, estado: data.estado, items: (data.items ?? []).map((i: any) => ({ cantidad: i.cantidad, platoNombre: i.platoNombre, precioUnit: Number(i.precioUnit) })) }))
        .catch(() => null)));
    return leidos.filter((p): p is PedidoPrevio => !!p);
  };

  // RF08: el comensal acepta, modifica o rechaza la sugerencia de maridaje
  const registrarRespuestaMaridaje = async (reglaId: string | undefined, respuesta: 'ACEPTADA' | 'MODIFICADA' | 'RECHAZADA') => {
    if (!reglaId || !tokenMesa) return;
    try {
      await api('/maridajes/respuesta', { method: 'POST', token: tokenMesa, body: { reglaId, sesionMesaId: tokenMesa.slice(-32), respuesta } });
    } catch { /* la telemetría no debe interrumpir el pedido */ }
  };

  /** Espera como máximo `ms` por una consulta de verificación; sin red devuelve `vacio` para no demorar el envío (RNF14). */
  const conTope = <T,>(p: Promise<T>, ms: number, vacio: T): Promise<T> =>
    Promise.race([p.catch(() => vacio), new Promise<T>((r) => setTimeout(() => r(vacio), ms))]);

  // ── RNF14: envío del pedido con cola local ───
  /** Clave única del pedido: si el servidor lo recibió pero la respuesta se perdió, el reintento no crea otra comanda. */
  const nuevaClave = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const MAX_REINTENTOS_COLA = 120; // unos 10 minutos a un intento cada 5 s

  const esErrorDeRed = (e: unknown) => e instanceof TypeError || (!(e instanceof ApiError) && typeof navigator !== 'undefined' && navigator.onLine === false);

  /** Crea la comanda, declara las alergias (RN01) y la confirma. Reanuda donde quedó si la red cayó a mitad del envío. */
  const enviarPedido = async (p: PedidoEnCola): Promise<string> => {
    if (!p.comandaId) {
      const { data } = await api<{ data: { id: string } }>('/comandas', { method: 'POST', body: p.cuerpo });
      p.comandaId = data.id;
      guardarCola(p);
    }
    if (!p.restriccionesOk) {
      await api(`/comandas/${p.comandaId}/restricciones`, { method: 'POST', body: { alergenos: p.codigos, consentimiento: p.consentimiento !== false, versionTerminos: VERSION_TERMINOS } });
      p.restriccionesOk = true;
      guardarCola(p);
    }
    await api(`/comandas/${p.comandaId}`, { method: 'PATCH', body: { estado: 'PENDIENTE' } });
    return p.comandaId;
  };

  const claveHistorial = 'tacama.historial:' + qr;
  const historial = () => leerJsonSesion<Historial[]>(claveHistorial) ?? [];

  const aplicarPedidoEnviado = (comandaId: string, clave: string, sesion: string) => {
    // Se recuerda cada pedido de la visita (aunque se cierre): sirve para verlos y para borrar sus datos de salud
    if (!historial().some((h) => h.id === comandaId)) guardarSesionLocal(claveHistorial, JSON.stringify([...historial(), { id: comandaId, sesion }]));
    comandaRef.current = comandaId;
    guardarSesionLocal(clave, comandaId);
    setComandaServidor(null);
    setComandaActivaId(comandaId.slice(0, 8).toUpperCase());
    setEstadoComanda('CONFIRMADA');
    setCsatEnviado(false);
    setCuenta({ solicitada: false, metodoPago: null });
    setCarrito([]); // ya se envió: si no se vacía, "Agregar más" reenvía los mismos platos en otra comanda
    sincronizarRef.current();
    setTimeout(cargarEtiquetas, 1500); // refleja el descuento de stock
  };

  // Mientras haya un pedido en cola: se reintenta al volver la red y cada 5 segundos
  const colaRef = useRef({ enviarPedido, aplicarPedidoEnviado, idioma });
  colaRef.current = { enviarPedido, aplicarPedidoEnviado, idioma };
  const enviandoCola = useRef(false);
  useEffect(() => {
    if (!pedidoEnCola) return;
    const intentar = async () => {
      if (enviandoCola.current) return;
      const p = leerCola();
      if (!p) { setPedidoEnCola(false); return; }
      if ((p.intentos ?? 0) >= MAX_REINTENTOS_COLA) {
        borrarCola();
        setPedidoEnCola(false);
        setErrorCola('No se pudo enviar el pedido después de varios intentos. Avisa a tu mozo.');
        return;
      }
      p.intentos = (p.intentos ?? 0) + 1;
      guardarCola(p);
      enviandoCola.current = true;
      try {
        const id = await colaRef.current.enviarPedido(p);
        borrarCola();
        colaRef.current.aplicarPedidoEnviado(id, p.claveComanda, String(p.cuerpo.sesionMesaId));
        setPedidoEnCola(false);
        setErrorCola(null);
      } catch (e) {
        if (!esErrorDeRed(e)) {
          // El servidor lo rechazó (por ejemplo, ya no hay existencias): no se reintenta
          borrarCola();
          setPedidoEnCola(false);
          const cerrada = e instanceof ApiError && e.datos?.codigo === 'CMD_031';
          setErrorCola(cerrada ? texto(colaRef.current.idioma, 'mesaCerrada') : (e as Error).message);
        }
      } finally {
        enviandoCola.current = false;
      }
    };
    window.addEventListener('online', intentar);
    const reloj = setInterval(intentar, 5000);
    void intentar();
    return () => { window.removeEventListener('online', intentar); clearInterval(reloj); };
  }, [pedidoEnCola]);

  // ── Comanda: crear → declarar alergias (RN01) → confirmar ───
  const confirmarComanda = async ({ mayorEdad = false, conflictos = [], confirmaConflicto = false }: { mayorEdad?: boolean; conflictos?: string[]; confirmaConflicto?: boolean } = {}) => {
    if (!mesaId || !tokenMesa) throw new Error('Mesa no identificada');
    // Antes de enviar a cocina se vuelve a leer la carta y la bodega: nada agotado puede llegar a la comanda
    const [platosAhora, etiquetasAhora] = await Promise.all([conTope(cargarCarta(), 2500, platos), conTope(cargarEtiquetas(), 2500, [] as any[])]);
    const agotados = carrito.filter((i) =>
      i.tipo === 'PLATO'
        ? platosAhora.some((p) => p.id === i.id && !p.disponible)
        : etiquetasAhora.length > 0 && etiquetasAhora.some((e) => e.id === codigoDeBodega(i) && e.agotado),
    );
    if (agotados.length) {
      throw new Error(texto(idioma, 'platoAgotadoCarrito', { n: [...new Set(agotados.map((i) => i.nombre))].join(', ') }));
    }
    const varios = comensales.length > 1;
    const items = carrito.map((i) => {
      const esBebida = i.tipo !== 'PLATO';
      // Nota para cocina: comensal y sus alergias (en español, idioma de la cocina)
      const com = comensales.find((c) => c.id === i.comensalId);
      const partes: string[] = [];
      if (varios && com) partes.push(nombreComensal(com));
      if (com && com.alergias.length) partes.push('ALERGIA: ' + com.alergias.map((a) => (esOtro(a) ? 'OTRA: ' + textoDeOtro(a) : ALERGENOS_NOMBRE[a]?.es ?? nombreAlergeno(a))).join(', '));
      if (i.notas) partes.push(i.notas);
      const pers = notaPersonalizacion({ sin: i.sin, sinAlergia: i.sinAlergia, pedido: i.pedido });
      if (pers) partes.push(pers);
      const nota = unirNotas(partes);
      const codigo = i.etiquetaId ?? codigoDeBodega(i) ?? undefined;
      return {
        platoId: esBebida ? codigo! : i.id,
        platoNombre: i.nombre,
        precioUnit: i.precioPEN,
        cantidad: i.cantidad,
        ...(esBebida || platos.find((p) => p.id === i.id)?.tags.includes('coctel') ? { esAlcohol: true } : {}),
        ...(esBebida ? { etiquetaId: codigo, etiquetaNombre: i.nombre } : {}),
        ...(nota ? { notas: nota } : {}),
      };
    });

    // Las alergias escritas con palabras propias ("Otros") no son códigos del catálogo: viajan como observación para la cocina
    const otras = comensales
      .map((c) => ({ c, t: textosOtros(c.alergias) }))
      .filter((x) => x.t.length > 0)
      .map((x) => (varios ? nombreComensal(x.c) + ': ' : '') + x.t.join(', '));
    const cuerpo: Record<string, unknown> = {
      claveIdempotencia: nuevaClave(),
      mesaId, sesionMesaId: tokenMesa.slice(-32), items, mayorEdad, conflictosAlergeno: conflictos, confirmaConflicto,
      ...(otras.length ? { observaciones: 'ALERGIA (otras): ' + otras.join(' | ') } : {}),
    };
    // Alergias de todos los comensales de la mesa (códigos de alérgeno)
    const codigos = [...new Set(comensales.flatMap((c) => soloCodigosDeAlergeno(c.alergias)))];
    const consentimiento = leerJsonSesion<{ salud?: boolean }>('tacama.terminos')?.salud !== false;
    const pedido: PedidoEnCola = { cuerpo, codigos, consentimiento, claveComanda, creadoEn: new Date().toISOString() };
    try {
      aplicarPedidoEnviado(await enviarPedido(pedido), claveComanda, String(cuerpo.sesionMesaId));
    } catch (e) {
      if (e instanceof ApiError && e.datos?.codigo === 'CMD_031') throw new Error(texto(idioma, 'mesaCerrada'));
      if (!esErrorDeRed(e)) throw e;
      // RNF14: sin conexión el pedido se guarda en el dispositivo y se envía solo al volver la red
      guardarCola(pedido);
      setPedidoEnCola(true);
      setErrorCola(null);
      setCarrito([]);
    }

  };

  const enviarCsat = async (puntuacion: number, comentario: string) => {
    if (comandaRef.current && mesaId) {
      await api('/valoraciones', {
        method: 'POST',
        body: { comandaId: comandaRef.current, mesaId, puntuacion, comentario },
      });
    }
    setCsatEnviado(true);
  };

  // Cambiar o anular un plato: el servidor solo lo permite durante los 5 minutos posteriores a la confirmación
  const anularItem = async (itemId: string) => {
    if (!comandaRef.current) return;
    await api(`/comandas/${comandaRef.current}/items/${itemId}`, { method: 'DELETE' });
    await sincronizarRef.current();
    setTimeout(cargarEtiquetas, 1500); // si era un vino o pisco, se devuelve al stock
  };
  const cambiarItem = async (itemId: string, plato: Plato) => {
    if (!comandaRef.current) return;
    await api(`/comandas/${comandaRef.current}/items/${itemId}`, {
      method: 'PATCH',
      body: { platoId: plato.id, platoNombre: plato.nombre, precioUnit: plato.precioPEN },
    });
    await sincronizarRef.current();
  };
  // Personalizar un plato ya enviado: cambia las notas de cocina (solo los 5 minutos posteriores a la confirmación)
  const personalizarItemServidor = async (item: ItemServidor, p: Personalizacion) => {
    if (!comandaRef.current) return;
    const notas = unirNotas([notasSinPersonalizacion(item.notas), notaPersonalizacion(p)]);
    await api(`/comandas/${comandaRef.current}/items/${item.id}/notas`, { method: 'PATCH', body: { notas } });
    await sincronizarRef.current();
  };
  const itemAgotado = (item: ItemCarrito) =>
    item.tipo === 'PLATO'
      ? platos.some((p) => p.id === item.id && !p.disponible)
      : etiquetas.some((e) => e.id === codigoDeBodega(item) && e.agotado);
  const avisoStock = (codigo: string) => {
    const e = etiquetas.find((x) => x.id === codigo);
    return e ? mensajeStock(e, t) : null;
  };

  // Pedir la cuenta: solo con el pedido entregado y calificado (o, si lo prefiere, sin calificar)
  const solicitarCuenta = async (omitirCalificacion: boolean, metodoPago: string, efectivoPagaCon?: number) => {
    if (!comandaRef.current) return;
    await api(`/comandas/${comandaRef.current}/cuenta`, { method: 'POST', body: { omitirCalificacion, metodoPago, efectivoPagaCon } });
    setCuenta((c) => ({ ...c, solicitada: true, metodoPago }));
  };

  return (
    <AppContext.Provider
      value={{
        mesa, idioma, setIdioma, alergiasDeclaradas, setAlergiasDeclaradas, alergenosCatalogo,
        comensales, activoIdx, mesaConfigurada, iniciarMesa, seleccionarComensal, avanzarComensal, retrocederComensal, terminosAceptados, aceptarTerminos, aviso, cambiarTamanoGrupo, reiniciarMesa, terminarConfiguracion,
        renombrarComensal, nombreComensal, reasignarItem,
        momento, setMomento, perfil, guardarPerfil, recomendados, menuRecomendado, mostrarRecomendacion, setMostrarRecomendacion, t, nombreAlergeno,
        modalAlergenosAbierto, setModalAlergenosAbierto, platos, etiquetas, cargandoCarta, errorCarta, cartaDeCopia,
        carrito, agregarAlCarrito, eliminarDelCarrito, actualizarCantidad, limpiarCarrito, totalPEN,
        comandaActivaId, estadoComanda, confirmarComanda, obtenerMaridajes, registrarRespuestaMaridaje, eliminarDatosSalud, leerPedidosPrevios, pedidoEnCola, errorCola, csatEnviado, enviarCsat, cuenta, solicitarCuenta,
        comandaServidor, anularItem, cambiarItem, itemAgotado, avisoStock, personalizarItem, personalizarItemServidor,
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

export const useApp = () => {
  const context = useContext(AppContext);
  if (!context) throw new Error('useApp must be used within an AppProvider');
  return context;
};
