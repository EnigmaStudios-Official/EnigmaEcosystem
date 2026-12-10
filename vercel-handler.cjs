const path = require('node:path');
const { createApp } = require('./ecosystem-server.cjs');

function createHandler(options = {}) {
  const appOptions = { ...options };
  if (!appOptions.dataFile && process.env.VERCEL) {
    appOptions.dataFile = path.join('/tmp', 'enigma-ecosystem-state.json');
  }
  let appPromise;

  return async function handler(request, response) {
    const url = new URL(request.url || '/', 'http://localhost');
    const forwardedPath = url.searchParams.get('__vercel_path');
    if (forwardedPath) {
      url.searchParams.delete('__vercel_path');
      request.url = `${forwardedPath.startsWith('/') ? forwardedPath : `/${forwardedPath}`}${url.search}`;
    }

    try {
      appPromise ||= createApp(appOptions);
      const app = await appPromise;
      await app.listeners('request')[0](request, response);
    } catch (error) {
      console.error('No se pudo iniciar la función de EnigmaEcosystem:', error);
      if (!response.headersSent) {
        response.writeHead(500, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
      }
      response.end(JSON.stringify({ error: 'No se pudo iniciar el servicio.' }));
    }
  };
}

module.exports = createHandler();
module.exports.createHandler = createHandler;