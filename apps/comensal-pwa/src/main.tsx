import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

// RNF14: la aplicación puede volver a abrirse sin red (ver public/sw.js)
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js');
    // En la primera visita el service worker aún no interceptaba: se guardan aquí la página y sus archivos
    const archivos = [...document.querySelectorAll<HTMLScriptElement | HTMLLinkElement>('script[src], link[rel="stylesheet"]')]
      .map((e) => (e instanceof HTMLScriptElement ? e.src : e.href))
      .filter((u) => u.startsWith(location.origin));
    void caches?.open('tacama-app-v1').then((c) => c.addAll(['/', ...archivos])).catch(() => undefined);
  });
}
