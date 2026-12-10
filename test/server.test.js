const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { afterEach, beforeEach, test } = require('node:test');
const { createApp } = require('../ecosystem-server.cjs');

const MASTER_PASSWORD = 'correct-horse-battery-staple';
const SESSION_SECRET = 'test-session-secret-with-more-than-thirty-two-bytes';
const REPORTER_TOKEN = 'test-reporter-token-with-more-than-thirty-two-bytes';

let server;
let directory;
let baseUrl;

beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'enigma-ecosystem-test-'));
  server = await createApp({
    masterPassword: MASTER_PASSWORD,
    sessionSecret: SESSION_SECRET,
    reporterToken: REPORTER_TOKEN,
    dataFile: path.join(directory, 'state.json'),
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterEach(async () => {
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  await fs.rm(directory, { recursive: true, force: true });
});

async function postJson(route, body, headers = {}) {
  return fetch(`${baseUrl}${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

async function login() {
  const response = await postJson('/api/login', { password: MASTER_PASSWORD });
  assert.equal(response.status, 200);
  return response.headers.get('set-cookie').split(';')[0];
}

test('panel requires a valid master password and protects dashboard data', async () => {
  const unauthorized = await fetch(`${baseUrl}/api/dashboard`);
  assert.equal(unauthorized.status, 401);

  const rejected = await postJson('/api/login', { password: 'wrong-password' });
  assert.equal(rejected.status, 401);

  const cookie = await login();
  const authorized = await fetch(`${baseUrl}/api/dashboard`, { headers: { Cookie: cookie } });
  assert.equal(authorized.status, 200);
  const dashboard = await authorized.json();
  assert.equal(dashboard.system.status, 'healthy');
  assert.deepEqual(dashboard.projects, []);
});

test('report API authenticates projects and tracks incident resolution', async () => {
  const invalidToken = await postJson('/api/reports', { project: 'storefront', status: 'healthy' });
  assert.equal(invalidToken.status, 401);

  const report = {
    project: 'storefront',
    name: 'Tienda web',
    status: 'degraded',
    incidents: [{ id: 'checkout-timeout', title: 'El pago tarda demasiado', severity: 'high', description: 'Tiempo de respuesta elevado.' }],
  };
  const headers = { Authorization: `Bearer ${REPORTER_TOKEN}` };
  const accepted = await postJson('/api/reports', report, headers);
  assert.equal(accepted.status, 202);

  const cookie = await login();
  const dashboardResponse = await fetch(`${baseUrl}/api/dashboard`, { headers: { Cookie: cookie } });
  const dashboard = await dashboardResponse.json();
  assert.equal(dashboard.projects[0].name, 'Tienda web');
  assert.equal(dashboard.projects[0].status, 'degraded');
  assert.equal(dashboard.incidents[0].projectName, 'Tienda web');
  assert.equal(dashboard.incidents[0].status, 'open');

  const resolved = await postJson('/api/reports', { ...report, status: 'healthy', incidents: [] }, headers);
  assert.equal(resolved.status, 202);
  const updatedResponse = await fetch(`${baseUrl}/api/dashboard`, { headers: { Cookie: cookie } });
  const updated = await updatedResponse.json();
  assert.equal(updated.incidents.length, 0);
  assert.equal(updated.resolvedIncidents[0].status, 'resolved');
  assert.equal(updated.projects[0].status, 'healthy');
});

test('report validation rejects unsupported statuses and malformed incidents', async () => {
  const headers = { Authorization: `Bearer ${REPORTER_TOKEN}` };
  const badStatus = await postJson('/api/reports', { project: 'api', status: 'green' }, headers);
  assert.equal(badStatus.status, 400);

  const badIncident = await postJson('/api/reports', {
    project: 'api',
    status: 'healthy',
    incidents: [{ id: 'oops', title: 'Fallo', severity: 'urgent' }],
  }, headers);
  assert.equal(badIncident.status, 400);
});

test('login sets an HTTP-only same-site session cookie', async () => {
  const response = await postJson('/api/login', { password: MASTER_PASSWORD });
  const cookie = response.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);

  const sessionCookie = cookie.split(';')[0];
  const dashboard = await fetch(`${baseUrl}/api/dashboard`, { headers: { Cookie: sessionCookie } });
  assert.equal(dashboard.status, 200);

  const logout = await fetch(`${baseUrl}/api/logout`, { method: 'POST', headers: { Cookie: sessionCookie } });
  assert.equal(logout.status, 200);
  const revokedSession = await fetch(`${baseUrl}/api/dashboard`, { headers: { Cookie: sessionCookie } });
  assert.equal(revokedSession.status, 401);
});