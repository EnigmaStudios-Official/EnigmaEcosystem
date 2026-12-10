const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { afterEach, beforeEach, test } = require('node:test');

const MASTER_PASSWORD = 'correct-horse-battery-staple';
const SESSION_SECRET = 'test-session-secret-with-more-than-thirty-two-bytes';
const REPORTER_TOKEN = 'test-reporter-token-with-more-than-thirty-two-bytes';

let server;
let directory;
let baseUrl;
let handlerFinishedBeforeResponse;

beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'enigma-vercel-test-'));
  const vercelHandler = require('../server');
  assert.equal(typeof vercelHandler, 'function');
  const handler = vercelHandler.createHandler({
    masterPassword: MASTER_PASSWORD,
    sessionSecret: SESSION_SECRET,
    reporterToken: REPORTER_TOKEN,
    dataFile: path.join(directory, 'state.json'),
  });
  handlerFinishedBeforeResponse = false;
  server = http.createServer((request, response) => {
    const result = handler(request, response);
    result.then(() => {
      if (!response.writableEnded) handlerFinishedBeforeResponse = true;
    });
    return result;
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterEach(async () => {
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  await fs.rm(directory, { recursive: true, force: true });
});

async function invoke(pathname, options = {}) {
  const url = new URL('/api/index', baseUrl);
  url.searchParams.set('__vercel_path', pathname);
  return fetch(url, options);
}

test('Vercel handler serves the dashboard and API after route rewrites', async () => {
  const page = await invoke('/');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Centro de estado/);
  assert.equal(handlerFinishedBeforeResponse, false);

  const favicon = await invoke('/favicon.ico');
  assert.equal(favicon.status, 200);
  assert.match(favicon.headers.get('content-type'), /image\/svg\+xml/);
  assert.match(await favicon.text(), /<svg/);

  const unauthorized = await invoke('/api/dashboard');
  assert.equal(unauthorized.status, 401);

  const login = await invoke('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: MASTER_PASSWORD }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];

  const dashboard = await invoke('/api/dashboard', { headers: { Cookie: cookie } });
  assert.equal(dashboard.status, 200);
  assert.equal((await dashboard.json()).system.status, 'healthy');
});