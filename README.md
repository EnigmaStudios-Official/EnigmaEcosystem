# EnigmaEcosystem

Panel privado para supervisar el estado de EnigmaEcosystem, los proyectos conectados y sus incidencias. Requiere Node.js 20.6 o posterior y no necesita paquetes de terceros.

## Identidad visual común

Todos los proyectos de EnigmaStudios deben usar negro como base y una gama de rojos para acentos, controles, estados e incidencias. Evita morados, azules, verdes y amarillos en la identidad de marca; usa grises y blancos solo para texto y contraste. Paleta de referencia: negro `#090909`, superficie `#151112`, rojo principal `#ff3347`, rojo brillante `#ff5968` y rojo suave `#ff9aa4`.

## Puesta en marcha

1. Copia `.env.example` a `.env`.
2. Crea una contraseña maestra y dos secretos aleatorios. Por ejemplo, en macOS puedes generar los secretos con `openssl rand -hex 32`.
3. Rellena `MASTER_PASSWORD`, `SESSION_SECRET` y `REPORTER_TOKEN` en `.env`. No compartas ni subas ese archivo al repositorio.
4. Ejecuta `npm start` y abre `http://127.0.0.1:3000`.

El servidor escucha en `127.0.0.1` por defecto. El despliegue en Vercel utiliza `server.js` como entrada raíz y delega las peticiones en `vercel-handler.cjs`; `vercel.json` incluye los archivos estáticos y encamina las rutas. Configura `MASTER_PASSWORD`, `SESSION_SECRET` y `REPORTER_TOKEN` en los ajustes del proyecto de Vercel y vuelve a desplegar después de añadirlas o cambiar el código.

En Vercel, el archivo de estado se guarda en `/tmp` para que los reportes no fallen por el sistema de archivos de solo lectura. Ese directorio es temporal, exclusivo de cada instancia y no conserva los datos entre reinicios; para persistir y compartir reportes entre instancias hace falta conectar una base de datos o almacenamiento externo.

## Reportes de proyectos

Los proyectos reportan su estado con `POST /api/reports`, autenticando la petición con `Authorization: Bearer <REPORTER_TOKEN>`. El primer reporte registra automáticamente el proyecto. Cada reporte debe incluir la lista completa de incidencias que siguen abiertas: las incidencias omitidas se marcan como resueltas y quedan disponibles en el historial del panel.

```sh
curl -X POST http://127.0.0.1:3000/api/reports \
  -H 'Authorization: Bearer TU_REPORTER_TOKEN' \
  -H 'Content-Type: application/json' \
  -d '{
    "project": "tienda-web",
    "name": "Tienda web",
    "status": "degraded",
    "incidents": [{
      "id": "checkout-timeout",
      "title": "El pago tarda demasiado",
      "description": "Tiempo de respuesta elevado en checkout.",
      "severity": "high"
    }]
  }'
```

Valores permitidos para `status`: `healthy`, `degraded` y `down`. Para `severity`: `low`, `medium`, `high` y `critical`. Usa `project: "enigma-ecosystem"` para enviar autodiagnósticos e incidencias del propio panel. Los proyectos sin reportes durante más de cinco minutos aparecen como desactualizados.

## Desarrollo

- `npm test`: ejecuta las pruebas del servidor, autenticación, reportes e incidencias.
- `npm start`: inicia la aplicación.

En ejecución local, el estado recibido se almacena en `data/state.json`, que queda fuera de Git. En Vercel se usa el directorio temporal `/tmp`; consulta la limitación de persistencia indicada arriba.