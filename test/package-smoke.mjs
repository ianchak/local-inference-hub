import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const temp = mkdtempSync(join(tmpdir(), 'inference hub package '));
const repo = process.cwd();
const version = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).version;
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  !/^(GATEWAY_|DASHBOARD_|HUB_URL$|NODE_EXTRA_CA_CERTS$|OPENAI_API_KEY$|ANTHROPIC_API_KEY$|NODE_OPTIONS$)/i.test(name)));
const npm = (args, cwd = repo) => execFileSync(process.execPath, [process.env.npm_execpath, ...args],
  { cwd, env: cleanEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 240_000 });
function port() {
  return new Promise((resolve, reject) => {
    const server = createServer().once('error', reject).listen(0, '127.0.0.1', () => {
      const result = server.address().port;
      server.close(error => error ? reject(error) : resolve(result));
    });
  });
}
const children = [];
function run(cli, args, cwd) {
  const child = spawn(process.execPath, [cli, ...args], { cwd, env: cleanEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  const state = { child, output: '', closed: new Promise(r => child.once('close', r)) };
  child.stdout.on('data', x => state.output += x);
  child.stderr.on('data', x => state.output += x);
  children.push(state);
  return state;
}
async function waitHttp(state, url, options) {
  for (let i = 0; i < 100; i++) {
    if (state.child.exitCode !== null) throw new Error('Packaged process exited: ' + state.output);
    try {
      const response = await fetch(url, { ...options, signal: AbortSignal.timeout(1000) });
      return response;
    } catch { await delay(100); }
  }
  throw new Error('Packaged process unavailable: ' + state.output);
}
try {
  npm(['run', 'build:package']);
  const [pack] = JSON.parse(npm(['pack', '--ignore-scripts', '--json', '--silent', '--pack-destination', temp]));
  assert.equal(pack.name, 'local-inference-hub');
  assert.equal(pack.version, version);
  const files = pack.files.map(x => x.path);
  for (const required of ['bin/local-inference-hub.js','dist/runtime/src/main.js','dist/runtime/src/dashboard-main.js',
    'dist/runtime/scripts/backup.js','dist/dashboard/index.html','dist/dashboard/THIRD_PARTY_NOTICES.txt','gateway.config.example.json','LICENSE','README.md']) {
    assert.ok(files.includes(required), 'missing packaged file: ' + required);
  }
  assert.ok(files.every(f => /^(bin\/local-inference-hub\.js$|dist\/runtime\/.*\.js$|dist\/dashboard\/|docs\/|scripts\/(configure-firewall|smoke-test)\.ps1$|scripts\/connect-server\.sh$|(?:\.env(?:\.dashboard)?\.example|gateway\.config\.example\.json|package\.json|README\.md|LICENSE|CHANGELOG\.md|CONTRIBUTING\.md|CODE_OF_CONDUCT\.md|SECURITY\.md)$)/.test(f)),
    'Unexpected package contents: ' + files.join(', '));
  const tarball = join(temp, pack.filename);
  const install = join(temp, 'fresh install'), worker = join(temp, 'worker state'), dashboard = join(temp, 'dashboard state');
  for (const dir of [install, worker, dashboard]) mkdirSync(dir);
  writeFileSync(join(install, 'package.json'), '{"private":true}\n');
  npm(['install', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--package-lock=false', tarball], install);
  const cli = join(install, 'node_modules', 'local-inference-hub', 'bin', 'local-inference-hub.js');
  const cliCall = (args, cwd) => execFileSync(process.execPath, [cli, ...args], { cwd, env: cleanEnv, encoding: 'utf8', timeout: 15000 });
  assert.equal(npm(['exec', '--offline', '--', 'local-inference-hub', '--version'], install).trim(), version);
  assert.match(cliCall(['--help'], worker), /init[\s\S]+dashboard[\s\S]+backup[\s\S]+connect/);
  assert.throws(() => cliCall(['connect'], worker), /state directory/);
  assert.throws(() => cliCall(['start', '--invalid'], worker));
  cliCall(['init'], worker);
  const env = readFileSync(join(worker, '.env'), 'utf8');
  const tokens = [...env.matchAll(/^GATEWAY_\w+=([a-f0-9]{64})$/gm)].map(x => x[1]);
  assert.equal(tokens.length, 3);
  assert.equal(new Set(tokens).size, 3);
  const configPath = join(worker, 'gateway.config.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  assert.equal(config.host, '127.0.0.1');
  assert.ok([...Object.values(config.cli), ...Object.values(config.models)].every(x => x.enabled === false));
  const before = readFileSync(configPath, 'utf8');
  assert.throws(() => cliCall(['init'], worker));
  assert.equal(readFileSync(configPath, 'utf8'), before);
  assert.equal(readFileSync(join(worker, '.env'), 'utf8'), env);
  // The connection to a server: its key once, and the packaged script for the server.
  const connectKey = cliCall(['connect', 'key'], worker);
  assert.match(connectKey, /connect-server\.sh setup --key 'ssh-ed25519 [A-Za-z0-9+/]{68} hub-worker'/);
  assert.ok(existsSync(connectKey.match(/^1\. Copy this script there: (.+)$/m)[1]));
  assert.equal(cliCall(['connect', 'key'], worker), connectKey);
  assert.throws(() => cliCall(['connect'], worker), /No server is set up yet/);
  config.port = await port();
  writeFileSync(configPath, JSON.stringify(config));
  const gateway = run(cli, ['start'], worker);
  const healthUrl = 'http://127.0.0.1:' + config.port + '/health';
  assert.equal((await waitHttp(gateway, healthUrl)).status, 401);
  const health = await fetch(healthUrl, { headers: { authorization: 'Bearer ' + tokens[0] } });
  assert.equal(health.status, 200);
  assert.equal((await health.json()).status, 'ok');
  const backupPath = join(worker, 'verified backup.sqlite');
  assert.match(cliCall(['backup', backupPath], worker), /Verified SQLite backup/);
  assert.ok(existsSync(backupPath));
  assert.throws(() => cliCall(['backup', backupPath], worker));

  const dashboardPort = await port();
  writeFileSync(join(dashboard, '.env.dashboard'), [
    'HUB_URL=https://example.invalid:8787',
    'DASHBOARD_ORIGIN=http://127.0.0.1:' + dashboardPort,
    'DASHBOARD_PORT=' + dashboardPort,
    'DASHBOARD_HUB_TOKEN=' + tokens[2]
  ].join('\n'));
  const dash = run(cli, ['dashboard'], dashboard);
  const base = 'http://127.0.0.1:' + dashboardPort;
  assert.equal((await waitHttp(dash, base + '/healthz')).status, 200);
  const html = await fetch(base + '/dashboard/');
  assert.equal(html.status, 200);
  const asset = (await html.text()).match(/src="(\/dashboard\/assets\/[^"]+\.js)"/)?.[1];
  assert.ok(asset, 'Built dashboard JS asset missing');
  assert.equal((await fetch(base + asset)).status, 200);
  // No password is set, so there is no sign-in.
  assert.deepEqual(await (await fetch(base + '/dashboard/api/session')).json(), { csrf: null, expiresAt: null });
  // Only release the exact tarball that passed the installed-package smoke test.
  if (process.argv[2]) copyFileSync(tarball, resolve(process.argv[2]));
  console.log('Package smoke test passed:', pack.filename, '(' + pack.size + ' bytes, ' + files.length + ' files)');
} finally {
  for (const { child, closed } of children) {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await Promise.race([closed, delay(3000)]);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed;
  }
  rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
