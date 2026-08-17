const secureContext = location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname);

if ('serviceWorker' in navigator && secureContext) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then((registration) => {
      void registration.update();
      window.setInterval(() => void registration.update(), 60 * 60 * 1000);
    }).catch((error) => console.error('No se pudo registrar la PWA de Empresas', error));
  });
}
