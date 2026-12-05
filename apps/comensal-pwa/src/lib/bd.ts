// RNF14: copia en IndexedDB de la carta y del pedido en cola, para seguir funcionando sin red.
// Si el navegador no tiene IndexedDB (modo privado, bloqueado) todas las operaciones se omiten sin error.
const BD = 'tacama';
const ALMACEN = 'copias';

let conexion: Promise<IDBDatabase | null> | null = null;
const abrir = (): Promise<IDBDatabase | null> =>
  (conexion ??= new Promise((listo) => {
    try {
      const peticion = indexedDB.open(BD, 1);
      peticion.onupgradeneeded = () => { peticion.result.createObjectStore(ALMACEN); };
      peticion.onsuccess = () => listo(peticion.result);
      peticion.onerror = () => listo(null);
    } catch {
      listo(null);
    }
  }));

const operar = async <T,>(modo: IDBTransactionMode, accion: (s: IDBObjectStore) => IDBRequest): Promise<T | null> => {
  const bd = await abrir();
  if (!bd) return null;
  return new Promise((listo) => {
    try {
      const tx = bd.transaction(ALMACEN, modo);
      const peticion = accion(tx.objectStore(ALMACEN));
      tx.oncomplete = () => listo((peticion.result ?? null) as T | null);
      tx.onerror = tx.onabort = () => listo(null);
    } catch {
      listo(null);
    }
  });
};

export const guardarEnBd = async (clave: string, valor: unknown): Promise<void> => { await operar('readwrite', (s) => s.put(valor, clave)); };
export const leerDeBd = <T,>(clave: string): Promise<T | null> => operar<T>('readonly', (s) => s.get(clave));
export const borrarDeBd = async (clave: string): Promise<void> => { await operar('readwrite', (s) => s.delete(clave)); };

/** Pide datos a la red y guarda copia; si la red o el servidor fallan, devuelve la última copia. */
export const conCopia = async <T,>(clave: string, pedir: () => Promise<T>): Promise<{ datos: T; deCopia: boolean }> => {
  try {
    const datos = await pedir();
    void guardarEnBd(clave, datos);
    return { datos, deCopia: false };
  } catch (e) {
    const copia = await leerDeBd<T>(clave);
    if (copia === null) throw e;
    return { datos: copia, deCopia: true };
  }
};
