#!/usr/bin/env node
/**
 * Runs the REAL Worker bundle in workerd (`wrangler dev`, local mode, no
 * Cloudflare account) against a fake Public API, and checks the answers a
 * client depends on.
 *
 * Why this exists: the unit tests run `createRemoteHandler` in Node. The
 * Worker differs in exactly the places Node cannot show — the bundle, the
 * `nodejs_compat` polyfills, a global `fetch` that throws "Illegal
 * invocation" when called as a method, no filesystem for the version. Each of
 * those has broken the hosted connector once while every unit test was green.
 *
 * Usage: node scripts/worker-smoke.mjs   (CI runs it after the unit tests)
 */

import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

const GOOD_BEARER = 'smoke-good-token';
const EDGE_SECRET = 'smoke-edge-secret';
const upstreamCalls = [];

// --- the fake Public API + authorization server ---------------------------

const upstream = createServer((req, res) => {
  upstreamCalls.push({
    path: req.url,
    authorization: req.headers.authorization,
    clientIp: req.headers['x-connector-client-ip'],
    edgeSecret: req.headers['x-connector-edge-secret'],
  });
  const json = (status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  if (req.url === '/.well-known/oauth-protected-resource') {
    return json(200, { resource: 'https://mcp.smoke.test/mcp', authorization_servers: ['https://auth.smoke.test'] });
  }
  if (req.headers.authorization !== `Bearer ${GOOD_BEARER}`) {
    return json(401, { error: { type: 'authentication_error', code: 'invalid_api_key', message: 'no' } });
  }
  if (req.url === '/api/public/v1/me') {
    return json(200, {
      workspace: { id: 'ws_smoke', name: 'Smoke Co' },
      key: { name: 'smoke', scopes: ['read:projects', 'read:tasks', 'write:tasks'], write_access: true },
      rate_limit: { write: { limit: 1, remaining: 1 } },
    });
  }
  if (req.url?.startsWith('/api/public/v1/projects')) {
    return json(200, {
      data: [{ id: 'p_1', name: 'Smoke project', description: null, created_at: null, updated_at: null }],
      meta: { next_cursor: null },
    });
  }
  return json(404, { error: { type: 'invalid_request_error', code: 'not_found', message: 'no' } });
});

const listen = (server) =>
  new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));

async function freePort() {
  const probe = createServer();
  const port = await listen(probe);
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

// --- checks ----------------------------------------------------------------

const failures = [];
function check(name, condition, detail = '') {
  console.log(`${condition ? 'ok  ' : 'FAIL'} ${name}${condition || !detail ? '' : `\n     ${detail}`}`);
  if (!condition) failures.push(name);
}

async function main() {
  const upstreamPort = await listen(upstream);
  const workerPort = await freePort();
  const inspectorPort = await freePort();
  const base = `http://127.0.0.1:${workerPort}`;

  const wranglerBin = join(dirname(require.resolve('wrangler/package.json')), 'bin', 'wrangler.js');
  const worker = spawn(
    process.execPath,
    [
      wranglerBin, 'dev',
      '--ip', '127.0.0.1',
      '--port', String(workerPort),
      '--inspector-port', String(inspectorPort),
      '--show-interactive-dev-session=false',
      '--log-level', 'warn',
      '--var', `WORKEL_API_BASE_URL:http://127.0.0.1:${upstreamPort}/api/public/v1`,
      '--var', `WORKEL_OAUTH_RESOURCE_METADATA_URL:http://127.0.0.1:${upstreamPort}/.well-known/oauth-protected-resource`,
      '--var', `WORKEL_EDGE_SECRET:${EDGE_SECRET}`,
    ],
    {
      cwd: root,
      env: { ...process.env, CI: 'true', WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  let workerOutput = '';
  worker.stdout.on('data', (chunk) => (workerOutput += chunk));
  worker.stderr.on('data', (chunk) => (workerOutput += chunk));

  const stop = () => {
    worker.kill('SIGTERM');
    upstream.close();
  };

  try {
    // Wait for workerd to answer at all.
    const deadline = Date.now() + 90_000;
    let up = false;
    while (Date.now() < deadline && !up) {
      if (worker.exitCode !== null) break;
      try {
        up = (await fetch(`${base}/health`)).ok;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
    if (!up) {
      console.error(workerOutput);
      throw new Error('The Worker never answered GET /health.');
    }

    const rpc = (body, headers = {}) =>
      fetch(`${base}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
        body: JSON.stringify(body),
      });
    const good = { Authorization: `Bearer ${GOOD_BEARER}` };
    const toolsList = { jsonrpc: '2.0', id: 1, method: 'tools/list' };

    const health = await fetch(`${base}/health`);
    check('GET /health is 200', health.status === 200);

    const discovery = await fetch(`${base}/.well-known/oauth-protected-resource`);
    const discoveryBody = await discovery.json().catch(() => ({}));
    check('the discovery document is relayed', discovery.status === 200 && discoveryBody.resource === 'https://mcp.smoke.test/mcp');

    const anonymous = await rpc(toolsList);
    check(
      'no bearer is 401 with a resource_metadata challenge',
      anonymous.status === 401 && (anonymous.headers.get('www-authenticate') ?? '').includes('resource_metadata=')
    );

    const fake = await rpc(toolsList, { Authorization: 'Bearer made-up' });
    const fakeText = await fake.text();
    check('a made-up bearer is 401 and sees no tool', fake.status === 401 && !fakeText.includes('workel_'), fakeText.slice(0, 200));

    const initialize = await rpc(
      { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } } },
      good
    );
    const initializeText = await initialize.text();
    const version = require(join(root, 'package.json')).version;
    check('initialize names the workspace', initialize.status === 200 && initializeText.includes('Smoke Co'), initializeText.slice(0, 300));
    check('initialize reports the package version', initializeText.includes(`"version":"${version}"`), initializeText.slice(0, 300));

    const listed = await rpc(toolsList, good);
    const listedText = await listed.text();
    // Names only: descriptions mention other tools by name.
    const names = [...listedText.matchAll(/"name":"(workel_[a-z_]+)"/g)].map((match) => match[1]);
    check(
      'tools/list offers what the key can do, and nothing it cannot',
      listed.status === 200 &&
        names.includes('workel_list_projects') &&
        names.includes('workel_create_task') &&
        !names.includes('workel_list_members') &&
        !names.includes('workel_create_event'),
      names.join(', ')
    );

    const called = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'workel_list_projects', arguments: {} } }, good);
    const calledText = await called.text();
    check('a tool call reaches the API and returns its data', called.status === 200 && calledText.includes('Smoke project'), calledText.slice(0, 300));

    const promptList = await rpc({ jsonrpc: '2.0', id: 4, method: 'prompts/list' }, good);
    const promptListText = await promptList.text();
    const promptNames = [...promptListText.matchAll(/"name":"([a-z_]+)"/g)].map((match) => match[1]);
    check(
      'prompts/list offers the prompts whose tools the key has, and no other',
      promptList.status === 200 &&
        promptNames.includes('plan_my_day') &&
        promptNames.includes('plan_a_project') &&
        !promptNames.includes('catch_me_up') &&
        !promptNames.includes('follow_ups_due'),
      promptListText.slice(0, 400)
    );

    const prompt = await rpc({ jsonrpc: '2.0', id: 5, method: 'prompts/get', params: { name: 'plan_my_day', arguments: {} } }, good);
    const promptText = await prompt.text();
    check(
      'prompts/get returns the text, without steps for tools the key lacks',
      prompt.status === 200 && promptText.includes('Plan my day in Workel') && !promptText.includes('calendar events'),
      promptText.slice(0, 300)
    );

    const cardUri = listedText.match(/ui:\/\/workel\/cards\/[0-9a-f]+/)?.[0];
    const cardPage = await rpc({ jsonrpc: '2.0', id: 6, method: 'resources/read', params: { uri: cardUri } }, good);
    const cardText = await cardPage.text();
    check(
      'the card page the tools point at is served as an MCP Apps view',
      cardUri !== undefined && cardPage.status === 200 && cardText.includes('text/html;profile=mcp-app') && cardText.includes('<!DOCTYPE html>'),
      cardText.slice(0, 300)
    );

    const meCalls = upstreamCalls.filter((call) => call.path === '/api/public/v1/me' && call.authorization === `Bearer ${GOOD_BEARER}`);
    check('the bearer is verified once, not once per request', meCalls.length === 1, `saw ${meCalls.length}`);
    // Local workerd reports no caller address, so nothing is forwarded here;
    // what must hold everywhere is that the two headers travel together.
    check(
      'the edge secret is sent upstream only together with a caller address',
      upstreamCalls.every((call) => (call.edgeSecret === undefined) === (call.clientIp === undefined))
    );

    const tooBig = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: { pad: 'x'.repeat(5 * 1024 * 1024) } }, good);
    check('an oversized body is 413', tooBig.status === 413, `status ${tooBig.status}`);
  } finally {
    stop();
  }

  if (failures.length > 0) {
    console.error(`\n${failures.length} check(s) failed.\n--- worker output ---\n${workerOutput}`);
    process.exit(1);
  }
  console.log('\nThe Worker bundle answers correctly in workerd.');
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
