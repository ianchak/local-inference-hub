#!/usr/bin/env node
// Hands one text job to Local Inference Hub, waits for it and prints the answer. A real job uses the plan of the account
// that is signed in on the worker. Needs Node.js 18 or newer and nothing else.
//
//   node job.mjs [--state <state directory>] <codex|claude|auto> "<task>"
//   node job.mjs claude:sonnet "<task>"      a model that the hub allows for this source
//
// On another machine, set GATEWAY_TOKEN (the worker token) and HUB_SOCKET (the socket of the server connection) or
// HUB_URL (https://..., with NODE_EXTRA_CA_CERTS for a private CA) instead of --state.
// Exit status: 0 answered, 1 no answer (the reason is on standard error), 2 wrong call.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const args = process.argv.slice(2), option = args.indexOf('--state');
const state = option < 0 ? join(homedir(), 'local-inference-hub-state') : args.splice(option, 2)[1];
const [source, task] = args, [wanted, model] = (source ?? '').split(':');
if (!wanted || !task || args.length > 2) {
  console.error('Usage: node job.mjs [--state <state directory>] <codex|claude|auto>[:<model>] "<task>"');
  process.exit(2);
}

/** Where the hub is: from the environment, or from its state directory on this machine. */
function hub() {
  const { HUB_SOCKET: socketPath, HUB_URL: url, GATEWAY_TOKEN: token } = process.env;
  if (socketPath || url) return { socketPath, url: new URL(url ?? 'http://hub'), token };
  const config = JSON.parse(readFileSync(join(state, 'gateway.config.json'), 'utf8'));
  const line = readFileSync(join(state, '.env'), 'utf8').split(/\r?\n/).find(entry => entry.startsWith((config.tokenEnv ?? 'GATEWAY_TOKEN') + '='));
  return { url: new URL('http://' + (config.host ?? '127.0.0.1') + ':' + (config.port ?? 8787)), token: line?.slice(line.indexOf('=') + 1).trim() };
}

function call(method, path, body, key) {
  const { socketPath, url, token } = hub();
  return new Promise((done, fail) => {
    const request = (url.protocol === 'https:' ? https : http).request(new URL(path, url), { method, socketPath, timeout: 30_000,
      headers: { authorization: 'Bearer ' + token, ...(body ? { 'content-type': 'application/json' } : {}), ...(key ? { 'idempotency-key': key } : {}) } }, response => {
      let text = '';
      response.setEncoding('utf8').on('data', data => { text += data; }).on('end', () => {
        let value;
        try { value = JSON.parse(text); } catch { fail(new Error('Something else than the hub answers there (HTTP ' + response.statusCode + ')')); return; }
        if (response.statusCode < 300) done(value);
        else fail(new Error((value.error?.message ?? 'HTTP ' + response.statusCode) + ' (' + (value.error?.type ?? 'error') + ')'));
      });
    });
    request.on('timeout', () => request.destroy(new Error('timeout'))).on('error', error => fail(new Error('No hub answers there: ' + (error.code ?? error.message))));
    request.end(body && JSON.stringify(body));
  });
}

try {
  // What the operator offers can change at any time, so ask before every job.
  const sources = (await call('GET', '/v1/providers')).providers.filter(source => source.route === 'cli');
  const used = source => Math.max(0, ...(source.plan?.limits ?? []).filter(limit => limit.stopsJobs).map(limit => limit.usedPercent));
  const free = sources.filter(source => source.available && (wanted === 'auto' || source.id === wanted));
  const chosen = free.sort((a, b) => used(a) - used(b) || b.routeDailyRequestsRemaining - a.routeDailyRequestsRemaining)[0];
  if (!chosen) throw new Error('No source can take the job now (' + (sources.map(entry => entry.id + ': ' + entry.status).join(', ') || 'none is enabled') + ')');
  // With the same key a repeated request returns the same job instead of a second one.
  let job = await call('POST', '/v1/jobs', { provider: chosen.id, project: process.env.HUB_PROJECT ?? 'sandbox', task, ...(model ? { model } : {}) }, randomUUID());
  for (let wait = 300, missed = 0; ['queued', 'running'].includes(job.status); wait = Math.min(wait * 1.5, 2000)) {
    await sleep(wait);
    // The job goes on without us, so a lost answer or a busy hub is no reason to give up at once.
    try {
      job = await call('GET', '/v1/jobs/' + job.id);
      missed = 0;
    } catch (error) { if (++missed > 30) throw error; }
  }
  if (job.status !== 'succeeded') throw new Error('The job of ' + job.provider + ' ' + job.status.replace('_', ' ') + ': ' + (job.error ?? 'no reason given'));
  console.log(job.result.text);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
