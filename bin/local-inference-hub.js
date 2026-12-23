#!/usr/bin/env node
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = new URL('../', import.meta.url);
const metadata = JSON.parse(readFileSync(new URL('package.json', packageRoot), 'utf8'));
const usage = `Local Inference Hub ${metadata.version}

Usage: local-inference-hub <command>

  init                  Create a safe, disabled-by-default worker configuration
                        and private .env with three independent random tokens.
  start                 Start the gateway in the current working directory.
  dashboard             Start the dashboard using .env.dashboard.
  backup [destination]  Create and verify a SQLite ledger backup.
  connect key           Prepare a connection to a server that should use this
                        hub, and show what to run there.
  connect setup <server> <fingerprint>
                        Confirm the server, save the settings and try them.
  connect               Keep the connection open. Services on the server reach
                        this hub through one Unix socket; no port is open here.
  --help                Show this help.
  --version             Show the installed version.

Run init in a dedicated private directory. Edit the configuration before
enabling any providers. For deployments, see ${metadata.homepage}.`;

function init() {
  const configPath = resolve('gateway.config.json');
  const envPath = resolve('.env');
  if (existsSync(configPath) || existsSync(envPath)) {
    throw new Error('Refusing to overwrite gateway.config.json or .env; use a new directory.');
  }
  const config = JSON.parse(readFileSync(new URL('gateway.config.example.json', packageRoot), 'utf8'));
  config.workspaces.sandbox = resolve('sandbox');
  // Placeholder paths must be absolute on the caller's OS; no provider is enabled.
  for (const [name, provider] of Object.entries(config.cli)) {
    provider.executable = resolve('replace-with-' + name + (process.platform === 'win32' ? '.exe' : ''));
  }
  const tokens = ['GATEWAY_TOKEN', 'GATEWAY_ADMIN_TOKEN', 'GATEWAY_DASHBOARD_TOKEN']
    .map(name => name + '=' + randomBytes(32).toString('hex')).join('\n');
  const created = [];
  try {
    writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    created.push(configPath);
    writeFileSync(envPath, '# Private credentials. Never commit or share this file.\n' + tokens + '\n', { flag: 'wx', mode: 0o600 });
    created.push(envPath);
  } catch (error) {
    for (const path of created) unlinkSync(path);
    throw error;
  }
  console.log('Created gateway.config.json and .env. All providers are disabled.\n' +
    'Create your dedicated workspace, edit the configuration and run local-inference-hub start.\n' +
    'Protect both files (restrict NTFS permissions on Windows); never commit .env.');
}

function loadEnv(path) {
  if (existsSync(path)) process.loadEnvFile(path);
}

try {
  if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('Node.js 24 or newer is required.');
  const [command = '--help', ...args] = process.argv.slice(2);
  if (command === '--help' || command === '-h') {
    console.log(usage);
  } else if (command === '--version' || command === '-v') {
    console.log(metadata.version);
  } else if (command === 'init' && args.length === 0) {
    init();
  } else if (command === 'start' && args.length === 0) {
    loadEnv('.env');
    await import(new URL('dist/runtime/src/main.js', packageRoot));
  } else if (command === 'dashboard' && args.length === 0) {
    loadEnv('.env.dashboard');
    const { startDashboard } = await import(new URL('dist/runtime/src/dashboard-main.js', packageRoot));
    await startDashboard(fileURLToPath(new URL('dist/dashboard/', packageRoot)));
  } else if (command === 'backup' && args.length <= 1) {
    loadEnv('.env');
    const { backupLedger } = await import(new URL('dist/runtime/scripts/backup.js', packageRoot));
    await backupLedger(args[0]);
  } else if (command === 'connect') {
    loadEnv('.env');
    const { connect } = await import(new URL('dist/runtime/src/connect.js', packageRoot));
    await connect(args, fileURLToPath(new URL('scripts/connect-server.sh', packageRoot)));
  } else {
    throw new Error('Invalid command or arguments. Run local-inference-hub --help.');
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Local Inference Hub failed');
  process.exitCode = 1;
}
