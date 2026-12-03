import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { api, leerSesion, guardarSesion, borrarSesion, TOKEN_KEY } from './api';

export type Rol =
  | 'ADMINISTRADOR' | 'JEFE_SALON' | 'MOZO' | 'COCINA' | 'SOMMELIER' | 'ALMACEN' | 'ANFITRION' | 'CAJA';

export type Modulo = 'kds' | 'mesas' | 'carta' | 'sommelier' | 'inventario' | 'analitica' | 'cuentas';

export interface Usuario {
  id: string;
  nombre: string;
  email: string;
  rol: Rol;
}

// Módulos del portal a los que accede cada rol (primer elemento = pantalla inicial)
export const ACCESO_POR_ROL: Record<Rol, Modulo[]> = {
  ADMINISTRADOR: ['analitica', 'kds', 'mesas', 'carta', 'sommelier', 'inventario', 'cuentas'],
  JEFE_SALON: ['mesas', 'kds', 'carta', 'analitica', 'inventario'],
  MOZO: ['mesas'],
  COCINA: ['kds'],
  SOMMELIER: ['sommelier', 'inventario'],
  ALMACEN: ['inventario'],
  ANFITRION: ['mesas'], // solo consulta el salón
  CAJA: ['mesas'], // cobra y cierra mesas; no toma ni entrega
};

export const NOMBRE_ROL: Record<Rol, string> = {
  ADMINISTRADOR: 'Administrador',
  JEFE_SALON: 'Jefe de salón',
  MOZO: 'Mozo',
  COCINA: 'Cocina',
  SOMMELIER: 'Sommelier',
  ALMACEN: 'Almacén',
  ANFITRION: 'Anfitrión',
  CAJA: 'Caja',
};

interface AuthCtx {
  usuario: Usuario | null;
  login: (email: string, password: string, recordar?: boolean) => Promise<void>;
  logout: () => void;
}

const Ctx = createContext<AuthCtx | undefined>(undefined);
const leerUsuario = (): Usuario | null => leerSesion<Usuario>()?.usuario ?? null;

// Cuándo vence el token (milisegundos), leído de su carga; null si no se puede leer
export const venceEn = (token: string): number | null => {
  try {
    const p = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return typeof p.exp === 'number' ? p.exp * 1000 : null;
  } catch {
    return null;
  }
};

// Se renueva cuando faltan menos de 30 minutos para que venza, revisando cada minuto
const RENOVAR_ANTES_MS = 30 * 60 * 1000;

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [usuario, setUsuario] = useState<Usuario | null>(leerUsuario);
  const renovando = useRef(false);

  // O026: mientras haya sesión, el token se renueva solo antes de vencer, para no sacar al mozo en pleno servicio
  useEffect(() => {
    if (!usuario) return;
    const revisar = async () => {
      const ses = leerSesion<Usuario>();
      if (!ses || renovando.current) return;
      const vence = venceEn(ses.token);
      if (vence === null || vence - Date.now() > RENOVAR_ANTES_MS || vence <= Date.now()) return;
      renovando.current = true;
      try {
        const r = await api<{ accessToken: string; usuario: Usuario }>('/auth/renovar', { method: 'POST' });
        // Se conserva la elección de "guardar mi cuenta": si el token estaba en este dispositivo, sigue allí
        let recordar = false;
        try { recordar = localStorage.getItem(TOKEN_KEY) !== null; } catch { /* sin almacenamiento */ }
        guardarSesion(r.accessToken, r.usuario, recordar);
      } catch {
        /* si falla, el token actual sigue valiendo hasta que venza; la próxima revisión reintenta */
      } finally {
        renovando.current = false;
      }
    };
    const reloj = setInterval(() => { void revisar(); }, 60 * 1000);
    void revisar();
    return () => clearInterval(reloj);
  }, [usuario?.id]);

  const login = async (email: string, password: string, recordar = false) => {
    const r = await api<{ accessToken: string; usuario: Usuario }>('/auth/login', {
      method: 'POST',
      body: { email, password },
    });
    guardarSesion(r.accessToken, r.usuario, recordar);
    setUsuario(r.usuario);
  };

  const logout = () => {
    borrarSesion();
    setUsuario(null);
  };

  return <Ctx.Provider value={{ usuario, login, logout }}>{children}</Ctx.Provider>;
};

export const useAuth = () => {
  const c = useContext(Ctx);
  if (!c) throw new Error('useAuth debe usarse dentro de AuthProvider');
  return c;
};
