#!/usr/bin/env node
// Looks at a Local Inference Hub installation and says what is wrong and what to do about it.
//
//   node diagnose.mjs [state directory] [--package <directory of the installed package>]
//
// It only reads. It changes nothing, sends no job, uses nothing of a plan, and shows no token, password or answer.
import { execFile, execSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

let problems = 0;
const section = title => console.log('\n' + title);
const ok = text => console.log('  ok       ' + text);
const note = text => console.log('  note     ' + text);
const problem = (text, next) => {
  problems++;
  console.log('  PROBLEM  ' + text + (next ? '\n           -> ' + next : ''));
};
const finish = () => {
  console.log('\n' + problems + (problems === 1 ? ' problem' : ' problems') + '. No job was sent and nothing was changed.');
  process.exit(problems ? 1 : 0);
};

const args = process.argv.slice(2);
const option = args.indexOf('--package');
let packageDirectory = option < 0 ? undefined : args.splice(option, 2)[1];
const places = args[0] ? [args[0]] : [process.cwd(), join(homedir(), 'local-inference-hub-state')];
const state = resolve(places.find(directory => existsSync(join(directory, 'gateway.config.json'))) ?? places[0]);
const configPath = process.env.GATEWAY_CONFIG ? resolve(state, process.env.GATEWAY_CONFIG) : join(state, 'gateway.config.json');

/** A text file of the hub. Windows PowerShell 5 writes UTF-16, or UTF-8 with a byte order mark: the hub reads neither. */
function textOf(path) {
  const bytes = readFileSync(path), wide = bytes[0] === 0xff && bytes[1] === 0xfe, text = bytes.toString(wide ? 'utf16le' : 'utf8');
  if (wide) problem(path + ' is UTF-16', 'save it as UTF-8 without a byte order mark');
  else if (text.startsWith('\uFEFF')) problem(path + ' starts with a byte order mark', 'save it as UTF-8 without one');
  return text.replace(/^\uFEFF/, '');
}
function variables(path) {
  const values = {};
  for (const line of textOf(path).split(/\r?\n/)) {
    const found = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (found) values[found[1]] = found[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return values;
}

// ---- The program ----
section('Program');
const major = Number(process.versions.node.split('.')[0]);
if (major >= 24) ok('Node.js ' + process.versions.node);
else problem('this is Node.js ' + process.versions.node + ', and the hub needs 24 or newer', 'install Node.js 24 LTS, and start the hub with it');

const isHub = directory => {
  try { return JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')).name === 'local-inference-hub'; } catch { return false; }
};
if (!packageDirectory) {
  // A source checkout is its own state directory. Otherwise an installation in the state directory comes before the global one.
  packageDirectory = [state, join(state, 'node_modules', 'local-inference-hub'), join(state, 'app', 'node_modules', 'local-inference-hub')].find(isHub);
}
if (!packageDirectory) {
  try {
    const installed = join(execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30_000 }).trim(), 'local-inference-hub');
    if (isHub(installed)) packageDirectory = installed;
  } catch { /* no npm */ }
}
if (!packageDirectory || !isHub(packageDirectory)) {
  problem('the package local-inference-hub is not installed for this account', 'npm install -g local-inference-hub, or give its directory with --package');
  packageDirectory = undefined;
} else {
  const { version } = JSON.parse(readFileSync(join(packageDirectory, 'package.json'), 'utf8'));
  const part = name => ['src/' + name + '.ts', 'dist/runtime/src/' + name + '.js'].some(file => existsSync(join(packageDirectory, file)));
  if (part('plan-usage')) ok('local-inference-hub ' + version + ' in ' + packageDirectory);
  else problem('local-inference-hub ' + version + ' is too old: before 0.4.6 every Codex job fails and plan limits are unknown', 'back up, then update it (references/operations.md)');
}
/** A part of the installed hub itself, so that this script judges as the hub does. */
async function part(name) {
  if (packageDirectory) for (const file of ['src/' + name + '.ts', 'dist/runtime/src/' + name + '.js']) {
    const path = join(packageDirectory, file);
    if (existsSync(path)) try { return await import(pathToFileURL(path).href); } catch { /* an older Node.js, or a missing dependency */ }
  }
  return {};
}

// ---- The state directory ----
section('State directory ' + state);
if (!existsSync(configPath)) {
  problem('there is no gateway.config.json', 'give the hub\'s state directory as the argument. If the hub is not set up yet: make a new private directory and run "local-inference-hub init" in it');
  finish();
}
for (let directory = state; ; directory = dirname(directory)) {
  if (existsSync(join(directory, '.git'))) { problem('it is inside the Git repository ' + directory, 'move it out: credentials and answers must not be committed'); break; }
  if (dirname(directory) === directory) break;
}
if (/onedrive|dropbox|icloud|google drive/i.test(state)) problem('it is in a synchronised folder, which can damage the database', 'move it to a local directory while the hub is stopped');
const envPath = join(state, '.env');
// Whoever cannot enter the directory cannot read what is in it.
if (process.platform !== 'win32' && statSync(state).mode & 0o077) for (const path of [envPath, join(state, '.env.dashboard')]) {
  if (existsSync(path) && statSync(path).mode & 0o077) problem('other accounts can read ' + path, 'chmod 600 ' + path);
}

let config = {};
try {
  config = JSON.parse(textOf(configPath));
} catch (error) {
  problem('gateway.config.json is not valid JSON: ' + error.message, 'look for a missing comma or quote; a backslash in a Windows path is written twice');
  finish();
}
const { configSchema } = await part('config');
if (configSchema) {
  const checked = configSchema.safeParse(config);
  if (checked.success) { config = checked.data; ok('gateway.config.json is accepted by this version'); }
  else for (const issue of checked.error.issues) problem('gateway.config.json: ' + (issue.path.length ? issue.path.join('.') + ': ' : '') + issue.message, 'the hub does not start like this; see references/configuration.md');
} else note('gateway.config.json could not be checked against the installed version');

const env = existsSync(envPath) ? variables(envPath) : {};
const names = { worker: config.tokenEnv ?? 'GATEWAY_TOKEN', admin: config.adminTokenEnv ?? 'GATEWAY_ADMIN_TOKEN', dashboard: config.dashboardTokenEnv ?? 'GATEWAY_DASHBOARD_TOKEN' };
if (!env[names.worker]) problem(names.worker + ' is not in .env', 'the hub does not start without it. "local-inference-hub init" makes one in a new directory');
if (!env[names.admin]) note(names.admin + ' is not set: limits can be changed in the dashboard only');
if (!env[names.dashboard]) note(names.dashboard + ' is not set: the dashboard cannot read this hub');
const tokens = Object.values(names).filter(name => env[name]);
for (const name of tokens) if (env[name].length < 32) problem(name + ' is shorter than 32 characters', 'make a random one');
if (new Set(tokens.map(name => env[name])).size !== tokens.length) problem('two of the tokens in .env are the same', 'each needs its own random value');

const host = config.host ?? '127.0.0.1', port = config.port ?? 8787, loopback = ['127.0.0.1', '::1', 'localhost'].includes(host);
const address = (host.includes(':') ? '[' + host + ']' : host) + ':' + port;
ok(loopback ? 'it listens on ' + address + ', for this machine only' : 'it listens on ' + address + ' for ' + (config.allowedIps ?? []).join(', '));
if (config.allowInsecureLanHttp && !loopback && !config.tls) problem('tokens, tasks and answers cross the network unencrypted (allowInsecureLanHttp)', 'use the server connection or TLS (references/remote-access.md)');
if (config.tls) try {
  const certificate = new X509Certificate(readFileSync(config.tls.certFile)), days = Math.floor((Date.parse(certificate.validTo) - Date.now()) / 86_400_000);
  if (days < 0) problem('the TLS certificate ended on ' + certificate.validTo, 'sign a new one with the same CA');
  else if (days < 30) note('the TLS certificate ends in ' + days + ' days');
  if (!loopback && !certificate.checkIP(host) && !certificate.checkHost(host)) problem('the TLS certificate is not for ' + host + ' but for ' + certificate.subjectAltName, 'clients refuse it: sign one that names the address they use');
} catch (error) { problem('the TLS files cannot be read: ' + error.message, 'check tls.certFile and tls.keyFile'); }
for (const [name, directory] of Object.entries(config.workspaces ?? {})) if (!existsSync(directory)) problem('workspace ' + name + ': there is no directory at ' + directory, 'create it, or correct the path');

// ---- The programs behind the CLI routes ----
const { childEnv } = await part('cli');
const enabled = Object.entries(config.cli ?? {}).filter(([, cli]) => cli?.enabled);
if (enabled.length) section('Codex and Claude Code, as the hub starts them');
const call = (cli, more) => new Promise(done => {
  const child = execFile(cli.executable, [...(cli.prefixArgs ?? []), ...more], { env: childEnv ? childEnv({ authEnv: [], ...cli }) : process.env, windowsHide: true, timeout: 20_000 },
    (error, output) => done({ code: error ? (typeof error.code === 'number' ? error.code : undefined) : 0, output: String(output) }));
  // Nobody types anything: a program that waits for input ends now.
  child.stdin?.on('error', () => {}).end();
});
/** Routes whose reason is already named here: the running hub reports the same as a status. */
const explained = new Set();
await Promise.all(enabled.map(async ([id, cli]) => {
  if (!existsSync(cli.executable)) {
    explained.add(id);
    problem(id + ': there is no file at ' + cli.executable, 'an update may have moved it. Find it (' + (process.platform === 'win32' ? 'Get-Command ' + id + ' -All' : 'command -v ' + id) + '), correct cli.' + id + '.executable and restart the hub');
    return;
  }
  if (cli.authEnv?.length) {
    for (const name of cli.authEnv) if (!env[name] && !process.env[name]) { explained.add(id); problem(id + ': ' + name + ' is not set', 'the user adds it to .env'); }
    return;
  }
  const [signIn, version] = await Promise.all([call(cli, id === 'codex' ? ['login', 'status'] : ['auth', 'status']), call(cli, ['--version'])]);
  const number = /\d+\.\d+\.\d+/.exec(version.output)?.[0], name = id + (number ? ' ' + number : '');
  if (signIn.code === 0) ok(id + ': signed in' + (number ? ' (version ' + number + ')' : ''));
  else if (signIn.code === 1) {
    explained.add(id);
    problem(id + ': signed out', 'the user runs "' + (id === 'codex' ? 'codex login' : 'claude auth login') + '" in this account; the hub notices within 15 seconds');
  } else problem(name + ' could not be asked whether it is signed in', 'run "' + cli.executable + '" --version in this account');
  if (id === 'codex' && !cli.answerOnly) note('codex: answerOnly is off, so its jobs can read every file that this account can read');
}));

// ---- The running hub ----
section('The hub at ' + address);
/** Asks the hub. The token goes to the loopback listener only: here a TLS certificate is not verified. */
const ask = path => new Promise(done => {
  const request = (config.tls ? https : http).request({ host: ['0.0.0.0', '::'].includes(host) ? '127.0.0.1' : host, port, path, agent: false, timeout: 20_000,
    headers: config.tls || !loopback ? {} : { authorization: 'Bearer ' + env[names.worker] }, ...(config.tls ? { rejectUnauthorized: false } : {}) }, response => {
    let body = '';
    response.setEncoding('utf8').on('data', data => { body += data; }).on('end', () => {
      let value;
      try { value = JSON.parse(body); } catch { /* another program */ }
      done({ status: response.statusCode, value });
    });
  });
  request.on('timeout', () => request.destroy(new Error('no answer in 20 seconds'))).on('error', error => done({ error: error.code ?? error.message })).end();
});
const health = await ask('/health');
if (health.error) problem('nothing answers at ' + address + ' (' + health.error + ')', 'start it in the state directory with "local-inference-hub start" and read what it prints; references/troubleshooting.md has the messages');
else if (health.status === 403) note('it answers, but this machine is not in allowedIps: test from a client that is');
else if (config.tls || !loopback) (health.status === 401 ? ok : problem)(health.status === 401 ? 'it answers. Test the rest from a client, with its CA certificate and the worker token' : 'an unexpected answer: HTTP ' + health.status);
else if (health.status === 401) problem('the program there does not accept ' + names.worker + ' from .env', 'restart the hub if .env was changed after its start. If it is not the hub, give the hub another port');
else if (!['ok', 'degraded'].includes(health.value?.status)) problem('another program answers there (HTTP ' + health.status + ')', 'give the hub another port in gateway.config.json');
else {
  if (health.value.status === 'ok') ok('it runs: ' + health.value.running + ' jobs running, ' + health.value.queued + ' waiting');
  else problem('it is degraded and takes no new work', 'its database failed, or a program could not be ended: references/troubleshooting.md, "Degraded"');
  const routes = (await ask('/v1/providers')).value?.providers ?? [], budgets = (await ask('/v1/budgets')).value?.providers ?? [];
  const jobs = (await ask('/v1/jobs?limit=100')).value?.jobs ?? [];
  if (!routes.length) note('no route is enabled yet: references/configuration.md');
  for (const route of routes) {
    const budget = budgets.find(entry => entry.id === route.budgetProvider), name = route.id + ' (' + route.route + ')', plan = route.plan;
    const left = Math.min(route.routeDailyRequestsRemaining, budget?.remaining.dailyRequests ?? Infinity, budget?.remaining.monthlyRequests ?? Infinity);
    const limits = plan ? '; plan used: ' + plan.limits.map(limit => limit.name + ' ' + Math.round(limit.usedPercent) + '%').join(', ') + ', jobs stop at ' + plan.stopsAt + '%' : '';
    const back = plan?.limits.filter(limit => limit.stopsJobs && limit.resetsAt && limit.usedPercent >= plan.stopsAt).map(limit => limit.resetsAt).sort().at(-1);
    const interrupted = jobs.some(job => job.provider === route.id && job.status === 'interrupted');
    const models = route.models?.length ? '; jobs may ask for ' + route.models.join(', ') : '';
    if (route.available) ok(name + ': available, ' + left + ' more today' + limits + models);
    else if (explained.has(route.id) && ['signed_out', 'missing_configuration'].includes(route.status)) note(name + ': ' + route.status + ', see above');
    else if (route.status === 'paused') problem(name + ': paused' + (interrupted ? ', and one of its jobs was interrupted. The hub pauses a provider when it was stopped hard during a job' : ''),
      (interrupted ? 'make sure that no old ' + route.id + ' process still runs and nothing in the workspace is half done, then ' : 'if nobody paused it on purpose, ') + 'resume it in the dashboard or with PUT /v1/budgets/' + route.budgetProvider + ' (references/operations.md)');
    else problem(name + ': ' + route.status + limits, {
      budget_exhausted: 'one of the hub\'s own limits is used up: cli.' + route.id + '.dailyJobLimit or the budget ' + route.budgetProvider + '. They reset at midnight UTC, or on the first of the month',
      plan_limit: 'the plan is used up' + (back ? ' until ' + back : '') + '. Use another source until then',
      signed_out: 'the user signs in to it in the account that runs the hub',
      missing_configuration: 'its program or API key is missing: references/configuration.md',
      ledger_unavailable: 'the database failed: references/troubleshooting.md, "Degraded"'
    }[route.status]);
  }
  for (const [id, cli] of enabled) {
    const daily = budgets.find(entry => entry.id === (cli.budgetProvider ?? id))?.policy.dailyRequests, own = cli.dailyJobLimit ?? 20;
    if (own < daily) note(id + ': ' + own + ' jobs a day count, not ' + daily + ': cli.' + id + '.dailyJobLimit is lower than the budget. It is in the file only: change it there and restart the hub');
  }
  // What was changed in the dashboard or the API is kept in the database, and wins over the file.
  for (const { id, policy } of budgets) {
    const other = ['dailyRequests', 'monthlyRequests', 'dailyUsd', 'monthlyUsd'].filter(key => config.budgets?.[id]?.[key] !== undefined && config.budgets[id][key] !== policy[key]);
    if (other.length) note(id + ': the file says ' + other.map(key => key + ' ' + config.budgets[id][key]).join(' and ') + ', the hub uses ' + other.map(key => policy[key]).join(' and ') + '. A limit that was once changed in the dashboard or the API wins over the file: change it there');
  }
  for (const job of jobs.filter(entry => entry.status === 'failed').slice(0, 3)) {
    const { error } = (await ask('/v1/jobs/' + encodeURIComponent(job.id))).value ?? {};
    note('failed job of ' + job.provider + ', ' + job.finishedAt + ': ' + error);
  }
}

// ---- Server connection and dashboard, where they are set up ----
if (existsSync(join(state, 'connection.json'))) {
  section('Server connection');
  const { readConnection } = await part('connection-status'), connection = readConnection?.(state);
  if (!connection) note('its state could not be read');
  else if (connection.state === 'connected') ok(connection.server + ': connected since ' + connection.since + ', socket ' + connection.socket);
  else problem(connection.server + ': ' + connection.state + (connection.lastProblem ? '. Last problem: ' + connection.lastProblem.reason : ''),
    connection.state === 'stopped' ? 'start "local-inference-hub connect" in the state directory; it is a program of its own' : 'references/remote-access.md explains each reason');
}
section('Dashboard');
const dashboardPath = join(state, '.env.dashboard');
if (!existsSync(dashboardPath)) note('there is no .env.dashboard here: it is not set up, or runs on another machine');
else {
  const dashboard = variables(dashboardPath), url = URL.canParse(dashboard.HUB_URL ?? '') ? new URL(dashboard.HUB_URL) : undefined;
  if (!url || Number(url.port || (url.protocol === 'https:' ? 443 : 80)) !== port) problem('HUB_URL is ' + (dashboard.HUB_URL ?? 'missing') + ', but the hub listens at ' + (config.tls ? 'https://' : 'http://') + address);
  if (!dashboard.DASHBOARD_HUB_TOKEN_FILE && (!env[names.dashboard] || dashboard.DASHBOARD_HUB_TOKEN !== env[names.dashboard])) problem('DASHBOARD_HUB_TOKEN is not the hub\'s ' + names.dashboard, 'copy that value from .env');
  if (!dashboard.DASHBOARD_PASSWORD_FILE) {
    const loopback = ['127.0.0.1', 'localhost', '::1', '[::1]'], origin = dashboard.DASHBOARD_ORIGIN ?? 'http://localhost:8788';
    const local = URL.canParse(origin) && new URL(origin).protocol === 'http:' && loopback.includes(new URL(origin).hostname) && loopback.includes(dashboard.DASHBOARD_HOST ?? '127.0.0.1');
    if (dashboard.DASHBOARD_PASSWORD ? dashboard.DASHBOARD_PASSWORD.length < 32 : !local) problem(dashboard.DASHBOARD_PASSWORD ? 'DASHBOARD_PASSWORD is shorter than 32 characters' : 'DASHBOARD_PASSWORD is missing, and others can reach this dashboard', 'make a random one');
  }
  const at = (dashboard.DASHBOARD_HOST ?? '127.0.0.1') + ':' + (dashboard.DASHBOARD_PORT ?? 8788);
  const answers = await fetch('http://' + at + '/healthz', { signal: AbortSignal.timeout(5000) }).then(response => response.ok, () => false);
  if (answers) ok('it answers. Open exactly ' + (dashboard.DASHBOARD_ORIGIN ?? 'http://localhost:8788') + '/dashboard/');
  else problem('the dashboard does not answer at ' + at, 'start "local-inference-hub dashboard" in the directory with .env.dashboard');
}
finish();
