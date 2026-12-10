const loginView = document.querySelector('#login-view');
const dashboardView = document.querySelector('#dashboard-view');
const loginForm = document.querySelector('#login-form');
const loginError = document.querySelector('#login-error');
const logoutButton = document.querySelector('#logout-button');
const refreshButton = document.querySelector('#refresh-button');

const statusLabels = {
  healthy: 'Operativo',
  degraded: 'Degradado',
  down: 'Caído',
  stale: 'Sin actualizar',
};

const severityLabels = {
  low: 'Baja',
  medium: 'Media',
  high: 'Alta',
  critical: 'Crítica',
};

function formatDate(value) {
  if (!value) return '—';
  return new Intl.DateTimeFormat('es', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
}

function makeElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

async function request(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...options.headers },
    credentials: 'same-origin',
  });
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error || 'No se pudo completar la solicitud.');
    error.status = response.status;
    throw error;
  }
  return data;
}

function showLogin() {
  loginView.classList.remove('hidden');
  dashboardView.classList.add('hidden');
  logoutButton.classList.add('hidden');
}

function showDashboard() {
  loginView.classList.add('hidden');
  dashboardView.classList.remove('hidden');
  logoutButton.classList.remove('hidden');
}

function renderProject(project) {
  const row = makeElement('article', 'project-row');
  const identity = makeElement('div', 'project-identity');
  identity.append(makeElement('span', `status-dot status-${project.status}`));
  const title = makeElement('div', 'project-title');
  title.append(makeElement('h3', '', project.name), makeElement('span', 'project-id', project.id));
  identity.append(title);

  const report = makeElement('div', 'project-report');
  report.append(makeElement('span', 'project-status', statusLabels[project.status] || project.status));
  report.append(makeElement('span', 'project-time', `Último reporte: ${formatDate(project.lastReportAt)}`));
  row.append(identity, report);
  return row;
}

function renderIncident(incident) {
  const item = makeElement('article', `incident-row incident-${incident.status}`);
  const main = makeElement('div', 'incident-main');
  const line = makeElement('div', 'incident-title-line');
  line.append(makeElement('span', `severity severity-${incident.severity}`, severityLabels[incident.severity] || incident.severity));
  line.append(makeElement('h3', '', incident.title));
  main.append(line);
  main.append(makeElement('p', 'incident-project', incident.projectName));
  if (incident.description) main.append(makeElement('p', 'incident-description', incident.description));
  const meta = makeElement('div', 'incident-meta');
  meta.append(makeElement('span', '', incident.status === 'open' ? 'Abierta' : 'Resuelta'));
  meta.append(makeElement('span', '', formatDate(incident.status === 'open' ? incident.firstSeenAt : incident.resolvedAt)));
  item.append(main, meta);
  return item;
}

function renderDashboard(data) {
  document.querySelector('#updated-at').textContent = `Actualizado ${formatDate(data.generatedAt)}`;
  document.querySelector('#system-status').textContent = 'Operativo';
  document.querySelector('#system-detail').textContent = `Panel respondiendo · ${Math.floor(data.system.uptimeSeconds / 60)} min de actividad`;
  const selfReport = document.querySelector('#self-report');
  selfReport.textContent = data.system.selfReport
    ? `${statusLabels[data.system.selfReport.status] || data.system.selfReport.status} · ${formatDate(data.system.selfReport.lastReportAt)}`
    : 'Sin autodiagnósticos recibidos';

  const activeIssues = data.incidents.length;
  const affectedProjects = new Set(data.incidents.map((incident) => incident.projectId));
  const unhealthyProjects = data.projects.filter((project) => project.status !== 'healthy').length;
  document.querySelector('#project-count').textContent = String(data.projects.length);
  document.querySelector('#project-health').replaceChildren(
    makeElement('span', '', 'Estado general'),
    makeElement('strong', '', data.projects.length === 0 ? 'Sin datos' : unhealthyProjects === 0 ? 'Sin alertas' : `${unhealthyProjects} requieren atención`),
  );
  document.querySelector('#incident-count').textContent = String(activeIssues);
  document.querySelector('#last-incident').textContent = activeIssues ? formatDate(data.incidents[0].lastSeenAt) : 'Sin incidencias';
  document.querySelector('#project-summary').textContent = data.projects.length
    ? `${data.projects.length} conectado${data.projects.length === 1 ? '' : 's'} · ${affectedProjects.size} con incidencias`
    : 'Esperando reportes de proyectos';

  const projectsList = document.querySelector('#projects-list');
  projectsList.replaceChildren();
  if (!data.projects.length) {
    projectsList.append(makeElement('p', 'empty-state', 'Aún no hay proyectos conectados. Cuando un proyecto envíe su primer reporte aparecerá aquí.'));
  } else {
    data.projects.forEach((project) => projectsList.append(renderProject(project)));
  }

  const incidentsList = document.querySelector('#incidents-list');
  incidentsList.replaceChildren();
  const allIncidents = [...data.incidents, ...data.resolvedIncidents];
  if (!allIncidents.length) {
    incidentsList.append(makeElement('p', 'empty-state', 'No se han reportado bugs ni fallos. Las incidencias de EnigmaEcosystem también aparecerán en esta lista.'));
  } else {
    allIncidents.forEach((incident) => incidentsList.append(renderIncident(incident)));
  }
}

async function loadDashboard() {
  const errorBox = document.querySelector('#dashboard-error');
  errorBox.textContent = '';
  refreshButton.disabled = true;
  try {
    renderDashboard(await request('/api/dashboard'));
  } catch (error) {
    if (error.status === 401) {
      showLogin();
      loginError.textContent = 'Tu sesión ha caducado. Vuelve a iniciar sesión.';
    } else {
      errorBox.textContent = error.message;
    }
  } finally {
    refreshButton.disabled = false;
  }
}

loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  loginError.textContent = '';
  const submitButton = loginForm.querySelector('button[type="submit"]');
  submitButton.disabled = true;
  try {
    await request('/api/login', {
      method: 'POST',
      body: JSON.stringify({ password: new FormData(loginForm).get('password') }),
    });
    loginForm.reset();
    showDashboard();
    await loadDashboard();
  } catch (error) {
    loginError.textContent = error.message;
  } finally {
    submitButton.disabled = false;
  }
});

logoutButton.addEventListener('click', async () => {
  try {
    await request('/api/logout', { method: 'POST' });
  } finally {
    showLogin();
  }
});

refreshButton.addEventListener('click', loadDashboard);

request('/api/dashboard')
  .then((data) => {
    showDashboard();
    renderDashboard(data);
  })
  .catch((error) => {
    if (error.status !== 401) {
      loginError.textContent = 'No se pudo conectar con el servicio. Inténtalo de nuevo.';
    }
  });