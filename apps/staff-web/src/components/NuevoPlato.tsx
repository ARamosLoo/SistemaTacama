import React, { useState } from 'react';
import { api } from '../lib/api';

const VACIO = { codigoInterno: '', nombreEs: '', descripcionEs: '', categoria: 'PRINCIPAL', seccion: '', precioBase: '' };
const CAMPO = 'w-full border border-stone-300 rounded-lg px-2 py-2 bg-white text-xs';

/** RF19: alta de un plato en la carta (jefe de salón y administrador). */
export const NuevoPlato: React.FC<{ secciones: string[]; onCreado: (nombre: string) => void }> = ({ secciones, onCreado }) => {
  const [abierto, setAbierto] = useState(false);
  const [f, setF] = useState(VACIO);
  const [error, setError] = useState<string | null>(null);
  const poner = (k: keyof typeof VACIO) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((x) => ({ ...x, [k]: e.target.value }));

  const crear = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api('/admin/platos', { method: 'POST', body: { ...f, codigoInterno: f.codigoInterno.toUpperCase(), precioBase: Number(f.precioBase) } });
      onCreado(f.nombreEs);
      setF(VACIO); setAbierto(false); setError(null);
    } catch (err: any) { setError(err.message ?? 'No se pudo crear el plato'); }
  };

  return (
    <div className="text-xs">
      <button type="button" onClick={() => setAbierto((a) => !a)} aria-expanded={abierto} className="px-3 py-2 bg-[#577A17] text-white font-bold rounded-xl">
        {abierto ? 'Cerrar' : '+ Nuevo plato'}
      </button>
      {abierto && (
        <form onSubmit={crear} className="mt-2 grid gap-2 sm:grid-cols-3 border border-stone-300 rounded-xl p-3 bg-stone-50">
          <input required pattern="[A-Za-z]{3}-[0-9]{3}" placeholder="Código (TAC-200)" aria-label="Código" value={f.codigoInterno} onChange={poner('codigoInterno')} className={CAMPO} />
          <input required placeholder="Nombre" aria-label="Nombre" value={f.nombreEs} onChange={poner('nombreEs')} className={CAMPO} />
          <input required type="number" min={0} step="0.5" placeholder="Precio S/" aria-label="Precio" value={f.precioBase} onChange={poner('precioBase')} className={CAMPO} />
          <input required placeholder="Descripción" aria-label="Descripción" value={f.descripcionEs} onChange={poner('descripcionEs')} className={`${CAMPO} sm:col-span-3`} />
          <select aria-label="Categoría" value={f.categoria} onChange={poner('categoria')} className={CAMPO}>
            <option value="ENTRADA">Entrada</option><option value="PRINCIPAL">Principal</option><option value="POSTRE">Postre</option><option value="BEBIDA">Bebida</option>
          </select>
          <select required aria-label="Sección" value={f.seccion} onChange={poner('seccion')} className={CAMPO}>
            <option value="">Sección…</option>
            {secciones.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
          <button type="submit" className="bg-amber-600 text-white font-bold rounded-xl px-3 py-2">Crear plato</button>
          {error && <p role="alert" className="sm:col-span-3 text-rose-700">{error}</p>}
        </form>
      )}
    </div>
  );
};
