const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');

const SESSION_COOKIE = 'enigma_session';
const SESSION_TTL_SECONDS = 12 * 60 * 60;
const STALE_AFTER_MS = 5 * 60 * 1000;
const SYSTEM_PROJECT_ID = 'enigma-ecosystem';
const PUBLIC_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/favicon.ico': ['favicon.svg', 'image/svg+xml'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
};
const PROJECT_STATUSES = new Set(['healthy', 'degraded', 'down']);
const INCIDENT_SEVERITIES = new Set(['low', 'medium', 'high', 'critical']);

function defaultState() {
  return { projects: {}, incidents: [] };
}

class StateStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.state = defaultState();
    this.pendingWrite = Promise.resolve();
  }

  async init() {
    try {
      const contents = await fs.readFile(this.filePath, 'utf8');
      const state = JSON.parse(contents);
      if (!state || typeof state.projects !== 'object' || !Array.isArray(state.incidents)) {
        throw new Error('El archivo de estado no tiene el formato esperado.');
      }
      this.state = state;
    } catch (error) {
      if (error.code !== 'ENOENT') {
        throw error;
      }
    }
  }

  update(transform) {
    const operation = this.pendingWrite.then(async () => {
      const nextState = JSON.parse(JSON.stringify(this.state));
      const result = transform(nextState);
      await fs.mkdir(path.dirname(this.filePath), { recursive: true });
      const temporaryPath = `${this.filePath}.${process.pid}.tmp`;
      await fs.writeFile(temporaryPath, JSON.stringify(nextState, null, 2), { mode: 0o600 });
      await fs.rename(temporaryPath, this.filePath);
      this.state = nextState;
      return result;
    });
    this.pendingWrite = operation.catch(() => {});
    return operation;
  }
}

function hash(value) {
  return crypto.createHash('sha256').update(value).digest();
}

function safeEqual(left, right) {
  return crypto.timingSafeEqual(hash(left), hash(right));
}

function createSessionToken(secret, now) {
  const payload = Buffer.from(JSON.stringify({ exp: now + SESSION_TTL_SECONDS * 1000 })).toString('base64url');
  const signature = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

function isValidSession(token, secret, now, sessions) {
  if (!token || typeof token !== 'string') {
    return false;
  }
  const [payload, signature, extra] = token.split('.');
  if (!payload || !signature || extra) {
    return false;
  }
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  if (!safeEqual(signature, expected)) {
    return false;
  }
  try {
    const expiresAt = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')).exp;
    return expiresAt > now && sessions.get(token) === expiresAt;
  } catch {
    return false;
  }
}

function cookieValue(request, name) {
  const cookies = request.headers.cookie || '';
  for (const cookie of cookies.split(';')) {
    const separator = cookie.indexOf('=');
    if (separator !== -1 && cookie.slice(0, separator).trim() === name) {
      return cookie.slice(separator + 1).trim();
    }
  }
  return null;
}

function sendJson(response, status, value, headers = {}) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  response.end(JSON.stringify(value));
}

function sendError(response, status, message) {
  sendJson(response, status, { error: message });
}

async function readJson(request) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 64 * 1024) {
      const error = new Error('La solicitud supera el tamaño permitido.');
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    const error = new Error('El cuerpo debe contener JSON válido.');
    error.status = 400;
    throw error;
  }
}

function reportValidationError(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return 'El reporte debe ser un objeto JSON.';
  }
  if (typeof body.project !== 'string' || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(body.project)) {
    return 'project debe ser un identificador en minúsculas (letras, números y guiones).';
  }
  if (body.name !== undefined && (typeof body.name !== 'string' || body.name.trim().length < 1 || body.name.length > 80)) {
    return 'name debe tener entre 1 y 80 caracteres.';
  }
  if (!PROJECT_STATUSES.has(body.status)) {
    return 'status debe ser healthy, degraded o down.';
  }
  if (body.incidents !== undefined && !Array.isArray(body.incidents)) {
    return 'incidents debe ser una lista.';
  }
  if ((body.incidents || []).length > 50) {
    return 'Un reporte puede incluir como máximo 50 incidencias.';
  }
  const seenIds = new Set();
  for (const incident of body.incidents || []) {
    if (!incident || typeof incident !== 'object' || Array.isArray(incident)) {
      return 'Cada incidencia debe ser un objeto.';
    }
    if (typeof incident.id !== 'string' || !/^[a-zA-Z0-9._:-]{1,100}$/.test(incident.id) || seenIds.has(incident.id)) {
      return 'Cada incidencia debe tener un id único de hasta 100 caracteres.';
    }
    seenIds.add(incident.id);
    if (typeof incident.title !== 'string' || incident.title.trim().length < 1 || incident.title.length > 160) {
      return 'Cada incidencia debe tener un título de hasta 160 caracteres.';
    }
    if (incident.description !== undefined && (typeof incident.description !== 'string' || incident.description.length > 2000)) {
      return 'La descripción de una incidencia no puede superar los 2000 caracteres.';
    }
    if (!INCIDENT_SEVERITIES.has(incident.severity)) {
      return 'severity debe ser low, medium, high o critical.';
    }
  }
  return null;
}

function buildDashboard(state, now) {
  const isStale = (project) => now - Date.parse(project.lastReportAt) > STALE_AFTER_MS;
  const projects = Object.values(state.projects)
    .filter((project) => project.id !== SYSTEM_PROJECT_ID)
    .map((project) => ({
      ...project,
      status: isStale(project) ? 'stale' : project.status,
    }))
    .sort((left, right) => left.name.localeCompare(right.name));
  const incidents = state.incidents
    .map((incident) => ({
      ...incident,
      projectName: state.projects[incident.projectId]?.name || incident.projectId,
    }))
    .sort((left, right) => Date.parse(right.lastSeenAt) - Date.parse(left.lastSeenAt));
  const selfReport = state.projects[SYSTEM_PROJECT_ID];

  return {
    generatedAt: new Date(now).toISOString(),
    system: {
      status: 'healthy',
      checkedAt: new Date(now).toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      selfReport: selfReport
        ? {
            status: isStale(selfReport) ? 'stale' : selfReport.status,
            lastReportAt: selfReport.lastReportAt,
          }
        : null,
    },
    projects,
    incidents: incidents.filter((incident) => incident.status === 'open'),
    resolvedIncidents: incidents.filter((incident) => incident.status === 'resolved').slice(0, 25),
  };
}

function validateConfiguration(options) {
  const { masterPassword, sessionSecret, reporterToken } = options;
  if (typeof masterPassword !== 'string' || masterPassword.length < 1) {
    throw new Error('Configura MASTER_PASSWORD antes de iniciar el servidor.');
  }
  if (typeof sessionSecret !== 'string' || Buffer.byteLength(sessionSecret) < 32) {
    throw new Error('SESSION_SECRET debe tener al menos 32 bytes aleatorios.');
  }
  if (typeof reporterToken !== 'string' || Buffer.byteLength(reporterToken) < 32) {
    throw new Error('REPORTER_TOKEN debe tener al menos 32 bytes aleatorios.');
  }
}

async function createApp(options = {}) {
  const config = {
    masterPassword: options.masterPassword ?? process.env.MASTER_PASSWORD,
    sessionSecret: options.sessionSecret ?? process.env.SESSION_SECRET,
    reporterToken: options.reporterToken ?? process.env.REPORTER_TOKEN,
    dataFile: options.dataFile ?? path.join(__dirname, 'data', 'state.json'),
    now: options.now ?? Date.now,
    secureCookies: options.secureCookies ?? process.env.NODE_ENV === 'production',
  };
  validateConfiguration(config);
  const store = new StateStore(config.dataFile);
  await store.init();
  const passwordHash = hash(config.masterPassword);
  const loginAttempts = new Map();
  const sessions = new Map();

  const server = http.createServer(async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");

    const url = new URL(request.url, 'http://localhost');
    const now = config.now();

    if (request.method === 'POST' && url.pathname === '/api/login') {
      const address = request.socket.remoteAddress || 'unknown';
      const attempt = loginAttempts.get(address);
      if (attempt?.blockedUntil > now) {
        return sendError(response, 429, 'Demasiados intentos. Espera unos minutos antes de volver a probar.');
      }
      try {
        const body = await readJson(request);
        if (!body || typeof body.password !== 'string') {
          return sendError(response, 400, 'Indica la contraseña maestra.');
        }
        if (!safeEqual(hash(body.password), passwordHash)) {
          const current = attempt && now - attempt.startedAt < 15 * 60 * 1000
            ? attempt
            : { count: 0, startedAt: now };
          current.count += 1;
          if (current.count >= 10) {
            current.blockedUntil = now + 15 * 60 * 1000;
          }
          loginAttempts.set(address, current);
          return sendError(response, 401, 'Contraseña incorrecta.');
        }
        loginAttempts.delete(address);
        for (const [token, expiresAt] of sessions) {
          if (expiresAt <= now) sessions.delete(token);
        }
        const token = createSessionToken(config.sessionSecret, now);
        sessions.set(token, now + SESSION_TTL_SECONDS * 1000);
        const cookie = `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL_SECONDS}${config.secureCookies ? '; Secure' : ''}`;
        return sendJson(response, 200, { authenticated: true }, { 'Set-Cookie': cookie });
      } catch (error) {
        return sendError(response, error.status || 400, error.message);
      }
    }

    if (request.method === 'POST' && url.pathname === '/api/logout') {
      sessions.delete(cookieValue(request, SESSION_COOKIE));
      return sendJson(response, 200, { authenticated: false }, {
        'Set-Cookie': `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${config.secureCookies ? '; Secure' : ''}`,
      });
    }

    if (request.method === 'GET' && url.pathname === '/api/dashboard') {
      if (!isValidSession(cookieValue(request, SESSION_COOKIE), config.sessionSecret, now, sessions)) {
        return sendError(response, 401, 'Inicia sesión para consultar el panel.');
      }
      return sendJson(response, 200, buildDashboard(store.state, now));
    }

    if (request.method === 'POST' && url.pathname === '/api/reports') {
      const authorization = request.headers.authorization || '';
      const bearerToken = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
      if (!safeEqual(bearerToken, config.reporterToken)) {
        return sendError(response, 401, 'Token de reporte no válido.');
      }
      try {
        const body = await readJson(request);
        const validationError = reportValidationError(body);
        if (validationError) {
          return sendError(response, 400, validationError);
        }
        const reportedAt = new Date(config.now()).toISOString();
        const result = await store.update((state) => {
          const projectId = body.project;
          const projectName = (body.name || (projectId === SYSTEM_PROJECT_ID ? 'EnigmaEcosystem' : projectId)).trim();
          state.projects[projectId] = {
            id: projectId,
            name: projectName,
            status: body.status,
            lastReportAt: reportedAt,
          };

          const incoming = new Map((body.incidents || []).map((incident) => [incident.id, incident]));
          const current = state.incidents.filter((incident) => incident.projectId === projectId && incident.status === 'open');
          for (const incident of current) {
            if (!incoming.has(incident.id)) {
              incident.status = 'resolved';
              incident.resolvedAt = reportedAt;
              incident.lastSeenAt = reportedAt;
            }
          }
          for (const incident of incoming.values()) {
            const existing = state.incidents.find((item) => item.projectId === projectId && item.id === incident.id);
            if (existing) {
              existing.title = incident.title.trim();
              existing.description = (incident.description || '').trim();
              existing.severity = incident.severity;
              existing.status = 'open';
              existing.lastSeenAt = reportedAt;
              delete existing.resolvedAt;
            } else {
              state.incidents.push({
                id: incident.id,
                projectId,
                title: incident.title.trim(),
                description: (incident.description || '').trim(),
                severity: incident.severity,
                status: 'open',
                firstSeenAt: reportedAt,
                lastSeenAt: reportedAt,
              });
            }
          }
          return { project: projectId, status: body.status, openIncidents: incoming.size, receivedAt: reportedAt };
        });
        return sendJson(response, 202, result);
      } catch (error) {
        return sendError(response, error.status || 400, error.message);
      }
    }

    if (request.method === 'GET' && PUBLIC_FILES[url.pathname]) {
      const [fileName, contentType] = PUBLIC_FILES[url.pathname];
      try {
        const contents = await fs.readFile(path.join(__dirname, 'public', fileName));
        response.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'no-cache' });
        return response.end(contents);
      } catch {
        return sendError(response, 500, 'No se pudo cargar la interfaz.');
      }
    }

    return sendError(response, 404, 'Recurso no encontrado.');
  });

  return server;
}

if (require.main === module) {
  createApp()
    .then((server) => {
      const host = process.env.HOST || '127.0.0.1';
      const port = Number.parseInt(process.env.PORT || '3000', 10);
      server.listen(port, host, () => {
        console.log(`EnigmaEcosystem está disponible en http://${host}:${port}`);
      });
    })
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}

module.exports = { createApp };