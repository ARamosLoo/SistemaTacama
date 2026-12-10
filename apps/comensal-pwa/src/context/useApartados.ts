// Mantiene en el servidor el apartado de las botellas que están en el carrito de este celular
import { useCallback, useEffect, useRef } from 'react';
import { api, ApiError } from '../lib/api';
import { botellasEnCarrito } from '../lib/apartados';
import type { ItemCarrito } from '../types';

const REVISAR_MS = 60 * 1000;
// Mientras la pantalla está visible y el carrito cambió hace poco, el apartado se renueva; después se deja vencer
const SIN_CAMBIOS_MS = 15 * 60 * 1000;
const TOPE_ESPERA_MS = 5000;

interface Opciones {
  carrito: ItemCarrito[];
  token: string | null;
  /** Hay un pedido guardado sin enviar: sus botellas no se sueltan todavía. */
  pausarLiberacion: boolean;
  /** El servidor no dio tantas botellas: `maximo` es lo que sí se puede tener. */
  alRechazar: (codigo: string, maximo: number, motivo?: string) => void;
}

export function useApartados(opciones: Opciones) {
  const actual = useRef(opciones);
  actual.current = opciones;
  const confirmado = useRef(new Map<string, number>()); // solo lo que el servidor aceptó
  const cola = useRef<Promise<unknown>>(Promise.resolve());
  const ultimoCambio = useRef(Date.now());

  const sincronizar = useCallback((renovar: boolean) => {
    // En orden: dos cambios rápidos del carrito no pueden llegar al revés al servidor
    cola.current = cola.current.then(async () => {
      const { token, carrito, pausarLiberacion, alRechazar } = actual.current;
      if (!token) return;
      const deseado = botellasEnCarrito(carrito);
      for (const codigo of new Set([...deseado.keys(), ...confirmado.current.keys()])) {
        const n = deseado.get(codigo) ?? 0;
        const antes = confirmado.current.get(codigo) ?? 0;
        if (n === antes && !(renovar && n > 0)) continue;
        if (pausarLiberacion && n < antes) continue;
        try {
          await Promise.race([
            api('/existencias/apartados/mesa', { method: 'PUT', token, body: { etiquetaId: codigo, cantidad: n } }),
            new Promise((_, no) => setTimeout(() => no(new Error('sin respuesta')), TOPE_ESPERA_MS)),
          ]);
          if (n > 0) confirmado.current.set(codigo, n);
          else confirmado.current.delete(codigo);
        } catch (e) {
          // Sin red u otro fallo: queda como no confirmado y se reintenta en la próxima revisión
          if (e instanceof ApiError && e.status === 409) alRechazar(codigo, Math.min(n, e.datos?.libres ?? 0), e.datos?.codigo);
        }
      }
    });
  }, []);

  useEffect(() => {
    ultimoCambio.current = Date.now();
    sincronizar(false);
  }, [opciones.carrito, opciones.token, opciones.pausarLiberacion, sincronizar]);

  useEffect(() => {
    const revisar = () => sincronizar(!document.hidden && Date.now() - ultimoCambio.current < SIN_CAMBIOS_MS);
    const reloj = setInterval(revisar, REVISAR_MS);
    document.addEventListener('visibilitychange', revisar);
    return () => { clearInterval(reloj); document.removeEventListener('visibilitychange', revisar); };
  }, [sincronizar]);
}
