import {
  createRemoteHandler,
  FAILED_LOOKUPS_ALLOWED_PER_WINDOW,
  MAX_REQUEST_BODY_BYTES,
  REQUESTS_ALLOWED_PER_WINDOW,
  resetRemoteStateForTests,
  type RemoteHandlerDeps,
  type RemoteLogger,
  type RemoteRequest,
  type RemoteResponse,
} from './remote';
import type { FetchLike } from './api/client';

// No real network anywhere in this file — `fetch` is always a jest mock
// resolving a hand-built `Response` (the same technique `boot.test.ts` and
// `createTask.test.ts` use), and `req`/`res` are plain in-process objects:
// `req` is whatever `RemoteRequest` requires (method/headers, plus async
// iteration for the body) with no real Node stream or socket behind it, and
// `res` just records whatever `writeHead`/`end` were called with. No test
// here opens a listening socket — `createRemoteHandler`'s returned function
// is called directly.

const BASE_URL = 'https://api.test/api/public/v1';

// The handler remembers verified and rejected bearers, failed lookups and
// discovery documents for the life of the process. Every test starts cold.
beforeEach(() => resetRemoteStateForTests());

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers });
}

/**
 * A single-resource response: the record wrapped in the `{data: ...}` envelope
 * a Laravel API Resource always emits. `meResponse` is deliberately NOT wrapped
 * — `/me` is a plain JSON response, not a Resource, and is the one endpoint on
 * this surface that returns its body bare.
 */
function itemResponse(status: number, record: unknown, headers: Record<string, string> = {}): Response {
  return jsonResponse(status, { data: record }, headers);
}

function fakeRequest(opts: { method?: string; headers?: Record<string, string>; body?: unknown; url?: string } = {}): RemoteRequest {
  const bodyText = opts.body === undefined ? '' : JSON.stringify(opts.body);
  return {
    method: opts.method ?? 'POST',
    headers: opts.headers ?? {},
    url: opts.url,
    async *[Symbol.asyncIterator]() {
      if (bodyText.length > 0) yield Buffer.from(bodyText);
    },
  };
}

interface Captured {
  status?: number;
  headers?: Record<string, string>;
  body?: string;
}

function fakeResponse(): { res: RemoteResponse; captured: Captured } {
  const captured: Captured = {};
  const res: RemoteResponse = {
    writeHead(status, headers) {
      captured.status = status;
      captured.headers = headers;
    },
    end(chunk) {
      captured.body = chunk;
    },
  };
  return { res, captured };
}

interface LoggedCall {
  level: string;
  message: string;
  meta?: Record<string, unknown>;
}

interface Harness {
  deps: RemoteHandlerDeps;
  fetchMock: jest.Mock;
  loggerCalls: LoggedCall[];
}

/**
 * `overrides` is spread onto the base deps LAST — omitting a key (most
 * importantly `allowedOrigins`) leaves it genuinely absent rather than
 * silently defaulted here, so a test can exercise `createRemoteHandler`'s
 * OWN default (`[]`) rather than one this harness would otherwise impose.
 */
function makeHarness(overrides: Partial<RemoteHandlerDeps> = {}, fetchMock: jest.Mock = jest.fn()): Harness {
  const loggerCalls: LoggedCall[] = [];
  const record = (level: string) => (message: string, meta?: Record<string, unknown>) => {
    loggerCalls.push({ level, message, meta });
  };
  const logger: RemoteLogger = { info: record('info'), warn: record('warn'), error: record('error') };

  const deps: RemoteHandlerDeps = {
    fetch: fetchMock as unknown as FetchLike,
    logger,
    now: () => 0,
    baseUrl: BASE_URL,
    writesEnabled: false,
    ...overrides,
  };

  return { deps, fetchMock, loggerCalls };
}

function toolsCallBody(name: string, args: Record<string, unknown> = {}, id: string | number = 1): Record<string, unknown> {
  return { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } };
}

function headerKeysLower(captured: Captured): string[] {
  return Object.keys(captured.headers ?? {}).map((key) => key.toLowerCase());
}

function meResponse(overrides: Record<string, unknown> = {}): unknown {
  return {
    workspace: { id: 'ws_1', name: 'Acme Inc' },
    key: { name: 'ci-key', scopes: ['read:projects'] },
    rate_limit: { write: { limit: 60, remaining: 59 } },
    ...overrides,
  };
}

/**
 * A fetch mock for the Public API: answers `GET /me` (the verification probe,
 * and `workel_whoami`) with a FRESH response each time, and hands every other
 * URL to `rest`. A `Response` body can be read once, so a single shared
 * instance would fail on the second read.
 */
function meFetch(me: () => Response = () => jsonResponse(200, meResponse()), rest: jest.Mock = jest.fn()): jest.Mock {
  return jest.fn((input: unknown, init?: RequestInit) =>
    String(input) === `${BASE_URL}/me` ? Promise.resolve(me()) : rest(input, init)
  );
}

function callsTo(fetchMock: jest.Mock, pathSuffix: string): [string, RequestInit][] {
  return (fetchMock.mock.calls as [string, RequestInit][]).filter(([url]) => String(url).endsWith(pathSuffix));
}

const TOOLS_LIST = { jsonrpc: '2.0', id: 1, method: 'tools/list' };

function listedToolNames(captured: Captured): string[] {
  const body = JSON.parse(captured.body ?? '{}') as { result?: { tools?: { name: string }[] } };
  return (body.result?.tools ?? []).map((tool) => tool.name);
}

function wireTask(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 't_1',
    title: 'Ship it',
    description: null,
    project_id: 'p_1',
    card: { id: 'c_1', name: 'To Do', is_done: false },
    priority: null,
    due_date: null,
    due_time: null,
    progress: null,
    completed: false,
    assignee_ids: [],
    created_at: null,
    updated_at: null,
    ...overrides,
  };
}

describe('createRemoteHandler: auth', () => {
  it('rejects a POST with no Authorization header — 401, a BARE WWW-Authenticate: Bearer with no OAuth metadata, no upstream fetch', async () => {
    const { deps, fetchMock } = makeHarness();
    const handler = createRemoteHandler(deps);
    const req = fakeRequest({ body: toolsCallBody('workel_whoami') });
    const { res, captured } = fakeResponse();

    await handler(req, res);

    expect(captured.status).toBe(401);
    // Bare — exactly "Bearer", nothing else. A challenge carrying
    // `resource_metadata` (RFC 9728) is known to make some real clients
    // ignore this server's static bearer entirely (docs/MCP_SERVER_PLAN.md, D10).
    expect(captured.headers?.['WWW-Authenticate']).toBe('Bearer');
    expect(captured.headers?.['WWW-Authenticate']).not.toContain('resource_metadata');
    expect(captured.headers?.['WWW-Authenticate']).not.toContain('realm');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a bearer not shaped like wk_... — 401, and crucially zero upstream fetch calls', async () => {
    const { deps, fetchMock } = makeHarness();
    const handler = createRemoteHandler(deps);
    const req = fakeRequest({ headers: { authorization: 'Bearer abc123' }, body: toolsCallBody('workel_whoami') });
    const { res, captured } = fakeResponse();

    await handler(req, res);

    expect(captured.status).toBe(401);
    expect(fetchMock.mock.calls.length).toBe(0);
  });
});

describe('createRemoteHandler: OAuth mode', () => {
  const METADATA_URL = 'https://auth.workel.test/.well-known/oauth-protected-resource';

  it('advertises resource_metadata on the 401 so Claude can discover the authorization server', async () => {
    const { deps, fetchMock } = makeHarness({ protectedResourceMetadataUrl: METADATA_URL });
    const handler = createRemoteHandler(deps);
    const req = fakeRequest({ body: toolsCallBody('workel_whoami') });
    const { res, captured } = fakeResponse();

    await handler(req, res);

    // This exact header is the entire discovery handshake. Anthropic honours
    // it only on a 401, and without it the connection dies as an unexplained
    // "couldn't reach the MCP server".
    expect(captured.status).toBe(401);
    expect(captured.headers?.['WWW-Authenticate']).toBe(`Bearer resource_metadata="${METADATA_URL}"`);
    // Still no upstream call for an unauthenticated request.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('forwards a non-wk_ bearer, because an OAuth access token is not wk_-shaped', async () => {
    const fetchMock = meFetch();
    const { deps } = makeHarness({ protectedResourceMetadataUrl: METADATA_URL }, fetchMock);
    const handler = createRemoteHandler(deps);
    const req = fakeRequest({
      headers: { authorization: 'Bearer eyJhbGciOiJSUzI1NiJ9.oauth-style-token' },
      body: toolsCallBody('workel_whoami'),
    });
    const { res, captured } = fakeResponse();

    await handler(req, res);

    // The prefix test was only ever a shape check; the upstream API is the
    // real boundary, so in OAuth mode the token must actually reach it.
    expect(captured.status).not.toBe(401);
    expect(fetchMock).toHaveBeenCalled();
  });

  it('still rejects a missing bearer in OAuth mode', async () => {
    // Counterweight: lifting the prefix filter must not turn the endpoint
    // authless.
    const { deps, fetchMock } = makeHarness({ protectedResourceMetadataUrl: METADATA_URL });
    const handler = createRemoteHandler(deps);
    const req = fakeRequest({ headers: { authorization: 'Bearer ' }, body: toolsCallBody('workel_whoami') });
    const { res, captured } = fakeResponse();

    await handler(req, res);

    expect(captured.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('createRemoteHandler: Origin', () => {
  it('rejects a present, disallowed Origin — 403, zero fetch calls — before auth is ever inspected', async () => {
    const { deps, fetchMock } = makeHarness({ allowedOrigins: ['https://allowed.example'] });
    const handler = createRemoteHandler(deps);
    const req = fakeRequest({
      headers: { origin: 'https://evil.example', authorization: 'Bearer wk_test_origin_reject' },
      body: toolsCallBody('workel_whoami'),
    });
    const { res, captured } = fakeResponse();

    await handler(req, res);

    expect(captured.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('defaults allowedOrigins to [] when omitted — a present Origin is still rejected with no allowlist configured', async () => {
    const { deps, fetchMock } = makeHarness(); // allowedOrigins deliberately omitted
    const handler = createRemoteHandler(deps);
    const req = fakeRequest({
      headers: { origin: 'https://anything.example', authorization: 'Bearer wk_test_default_origin' },
      body: toolsCallBody('workel_whoami'),
    });
    const { res, captured } = fakeResponse();

    await handler(req, res);

    expect(captured.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('OVER-REACH GUARD: a valid wk_ request with NO Origin header at all still succeeds — fails if Origin is wrongly made mandatory', async () => {
    const fetchMock = meFetch();
    const { deps } = makeHarness({ allowedOrigins: [] }, fetchMock); // deliberately empty allowlist
    const handler = createRemoteHandler(deps);
    const req = fakeRequest({ headers: { authorization: 'Bearer wk_test_noorigin' }, body: toolsCallBody('workel_whoami') });
    const { res, captured } = fakeResponse();

    await handler(req, res);

    expect(captured.status).toBe(200);
    // The verification probe, then the tool's own call.
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('createRemoteHandler: method', () => {
  it('rejects GET with 405 + Allow: POST — no SSE, no session, zero fetch calls', async () => {
    const { deps, fetchMock } = makeHarness();
    const handler = createRemoteHandler(deps);
    const req = fakeRequest({ method: 'GET' });
    const { res, captured } = fakeResponse();

    await handler(req, res);

    expect(captured.status).toBe(405);
    expect(captured.headers?.Allow).toBe('POST');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(headerKeysLower(captured)).not.toContain('mcp-session-id');
  });

  it('rejects DELETE with 405 + Allow: POST, zero fetch calls', async () => {
    const { deps, fetchMock } = makeHarness();
    const handler = createRemoteHandler(deps);
    const req = fakeRequest({ method: 'DELETE' });
    const { res, captured } = fakeResponse();

    await handler(req, res);

    expect(captured.status).toBe(405);
    expect(captured.headers?.Allow).toBe('POST');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('createRemoteHandler: per-request client construction', () => {
  it('constructs a fresh client per request — the SECOND request\'s upstream calls carry the SECOND bearer, never a cached first one', async () => {
    const fetchMock = meFetch();
    const { deps } = makeHarness({}, fetchMock);
    const handler = createRemoteHandler(deps);

    const req1 = fakeRequest({ headers: { authorization: 'Bearer wk_test_first_bearer' }, body: toolsCallBody('workel_whoami') });
    const { res: res1, captured: captured1 } = fakeResponse();
    await handler(req1, res1);

    const req2 = fakeRequest({ headers: { authorization: 'Bearer wk_test_second_bearer' }, body: toolsCallBody('workel_whoami') });
    const { res: res2, captured: captured2 } = fakeResponse();
    await handler(req2, res2);

    expect(captured1.status).toBe(200);
    expect(captured2.status).toBe(200);

    // Each request: its verification probe, then the tool's own call.
    const sent = (fetchMock.mock.calls as [string, RequestInit][]).map(
      ([, init]) => (init.headers as Record<string, string>).Authorization
    );
    expect(sent).toEqual([
      'Bearer wk_test_first_bearer',
      'Bearer wk_test_first_bearer',
      'Bearer wk_test_second_bearer',
      'Bearer wk_test_second_bearer',
    ]);
  });
});

describe('createRemoteHandler: throttle', () => {
  it('never logs, or keys the throttle bucket on, a substring of the raw bearer', async () => {
    const rawBearer = 'wk_test_super_secret_value_should_never_leak';
    const fetchMock = meFetch();
    const { deps, loggerCalls } = makeHarness({}, fetchMock);
    const handler = createRemoteHandler(deps);
    const req = fakeRequest({ headers: { authorization: `Bearer ${rawBearer}` }, body: toolsCallBody('workel_whoami') });
    const { res } = fakeResponse();

    await handler(req, res);

    expect(loggerCalls.length).toBeGreaterThan(0);
    const serializedLogs = JSON.stringify(loggerCalls);
    expect(serializedLogs).not.toContain(rawBearer);
  });

  it('OVER-REACH GUARD: a second request on the SAME bearer, well under the window, still succeeds — fails if the limiter is too aggressive', async () => {
    const fetchMock = meFetch();
    const { deps } = makeHarness({ now: () => 1_000 }, fetchMock);
    const handler = createRemoteHandler(deps);
    const authorization = 'Bearer wk_test_repeat_under_limit';

    for (let i = 0; i < 2; i++) {
      const req = fakeRequest({ headers: { authorization }, body: toolsCallBody('workel_whoami') });
      const { res, captured } = fakeResponse();
      await handler(req, res);
      expect(captured.status).toBe(200);
    }

    // One verification for the bearer (remembered), then one call per request.
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('rejects a bearer once it exceeds its per-window request cap — 429 with Retry-After, and stops dispatching upstream', async () => {
    const fetchMock = meFetch();
    const { deps } = makeHarness({ now: () => 5_000 }, fetchMock);
    const handler = createRemoteHandler(deps);
    const authorization = 'Bearer wk_test_throttle_over_limit';

    // One request beyond the window cap so the last iteration is the first
    // rejected one.
    const requestCount = REQUESTS_ALLOWED_PER_WINDOW + 1;
    let last: Captured = {};
    for (let i = 0; i < requestCount; i++) {
      const req = fakeRequest({ headers: { authorization }, body: toolsCallBody('workel_whoami') });
      const { res, captured } = fakeResponse();
      await handler(req, res);
      last = captured;
    }

    expect(last.status).toBe(429);
    expect(last.headers?.['Retry-After']).toBeDefined();
    // One verification, then one tool call per allowed request, and nothing
    // at all for the request that was throttled.
    expect(fetchMock).toHaveBeenCalledTimes(REQUESTS_ALLOWED_PER_WINDOW + 1);
  });
});

describe('createRemoteHandler: end-to-end tool dispatch (mirrors server.test.ts over stdio)', () => {
  it('dispatches a READ tool (workel_whoami) through the full HTTP pipeline, and no response ever carries Mcp-Session-Id', async () => {
    const fetchMock = meFetch();
    const { deps } = makeHarness({}, fetchMock);
    const handler = createRemoteHandler(deps);
    const req = fakeRequest({
      headers: { authorization: 'Bearer wk_test_whoami_dispatch' },
      body: toolsCallBody('workel_whoami', {}, 'req-1'),
    });
    const { res, captured } = fakeResponse();

    await handler(req, res);

    expect(captured.status).toBe(200);
    expect(headerKeysLower(captured)).not.toContain('mcp-session-id');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(url).toBe(`${BASE_URL}/me`);
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer wk_test_whoami_dispatch');

    const body = JSON.parse(captured.body ?? '{}') as { id: unknown; result?: { isError?: boolean; content: { type: string; text: string }[] } };
    expect(body.id).toBe('req-1');
    expect(body.result?.isError).toBeFalsy();
    const parsed = JSON.parse(body.result?.content[0].text ?? '{}') as { workspace: { name: string } };
    expect(parsed.workspace.name).toBe('Acme Inc');
  });

  it('a WRITE tool (workel_create_task) is not registered — and never dispatched to upstream — when writesEnabled is false', async () => {
    const fetchMock = meFetch(() => jsonResponse(200, meResponse({ key: { name: 'k', scopes: ['read:tasks', 'write:tasks'] } })));
    const { deps } = makeHarness({ writesEnabled: false }, fetchMock);
    const handler = createRemoteHandler(deps);
    const req = fakeRequest({
      headers: { authorization: 'Bearer wk_test_writegate_off' },
      body: toolsCallBody('workel_create_task', { title: 'Ship it', project_id: 'p_1' }, 'req-2'),
    });
    const { res, captured } = fakeResponse();

    await handler(req, res);

    // A missing tool is reported as a `CallToolResult` with `isError: true`
    // (the MCP SDK's own `registerTool` dispatcher catches "Tool ... not
    // found" and every other non-elicitation error into the tool result,
    // never a top-level JSON-RPC error — `server/mcp.js`'s
    // `CallToolRequestSchema` handler) — an HTTP-level 200, not a rejection:
    // this request passed auth/origin/throttle fine, and the tool simply
    // isn't registered because gate (b) excluded it.
    expect(captured.status).toBe(200);
    expect(callsTo(fetchMock, '/tasks')).toHaveLength(0);

    const body = JSON.parse(captured.body ?? '{}') as { result?: { isError?: boolean; content: { type: string; text: string }[] } };
    expect(body.result?.isError).toBe(true);
    expect(body.result?.content[0].text).toContain('not found');
  });

  it('a gated WRITE tool (workel_create_task) dispatches end-to-end when writesEnabled is true — same success shape as buildServer over stdio', async () => {
    const fetchMock = meFetch(
      () => jsonResponse(200, meResponse({ key: { name: 'k', scopes: ['read:tasks', 'write:tasks'], write_access: true } })),
      jest.fn().mockResolvedValue(itemResponse(201, wireTask()))
    );
    const { deps } = makeHarness({ writesEnabled: true }, fetchMock);
    const handler = createRemoteHandler(deps);
    const req = fakeRequest({
      headers: { authorization: 'Bearer wk_test_writegate_on' },
      body: toolsCallBody('workel_create_task', { title: 'Ship it', project_id: 'p_1' }, 'req-3'),
    });
    const { res, captured } = fakeResponse();

    await handler(req, res);

    expect(captured.status).toBe(200);
    expect(headerKeysLower(captured)).not.toContain('mcp-session-id');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(url).toBe(`${BASE_URL}/tasks`);
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer wk_test_writegate_on');

    const body = JSON.parse(captured.body ?? '{}') as { result?: { isError?: boolean; content: { type: string; text: string }[] } };
    expect(body.result?.isError).toBeFalsy();
    const parsed = JSON.parse(body.result?.content[0].text ?? '{}') as { title: string; replayed: boolean };
    expect(parsed.title).toBe('Ship it');
    expect(parsed.replayed).toBe(false);
  });
});

describe('createRemoteHandler: liveness probe', () => {
  it('answers GET /health with 200 and no auth, so App Service does not restart the container', async () => {
    const { deps, fetchMock } = makeHarness();
    const handler = createRemoteHandler(deps);
    // No Authorization header at all — a platform probe never carries one.
    const req = fakeRequest({ method: 'GET', url: '/health' });
    const { res, captured } = fakeResponse();

    await handler(req, res);

    expect(captured.status).toBe(200);
    expect(JSON.parse(captured.body ?? '{}')).toEqual({ status: 'ok' });
    // The probe must never reach upstream.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('tolerates a query string on the probe path', async () => {
    const { deps } = makeHarness();
    const handler = createRemoteHandler(deps);
    const req = fakeRequest({ method: 'GET', url: '/health?probe=1' });
    const { res, captured } = fakeResponse();

    await handler(req, res);

    expect(captured.status).toBe(200);
  });

  it('does not turn every GET into a health response', async () => {
    // Counterweight: the probe is one exact path, not a blanket GET handler.
    const { deps } = makeHarness();
    const handler = createRemoteHandler(deps);
    const req = fakeRequest({ method: 'GET', url: '/mcp' });
    const { res, captured } = fakeResponse();

    await handler(req, res);

    expect(captured.status).toBe(405);
  });

  it('does not expose the probe over POST, which is the protocol path', async () => {
    const { deps } = makeHarness();
    const handler = createRemoteHandler(deps);
    const req = fakeRequest({ method: 'POST', url: '/health', body: toolsCallBody('workel_whoami') });
    const { res, captured } = fakeResponse();

    await handler(req, res);

    // Falls through to the normal pipeline, so it still requires auth.
    expect(captured.status).toBe(401);
  });
});

describe('createRemoteHandler: a bearer the API rejects becomes an HTTP 401', () => {
  const METADATA_URL = 'https://auth.workel.test/.well-known/oauth-protected-resource';
  const apiKeyRequired = { error: { type: 'authentication_error', code: 'api_key_required', message: 'A workspace API key is required.' } };
  const rejecting = (): jest.Mock => jest.fn(() => Promise.resolve(jsonResponse(401, apiKeyRequired)));

  it('answers a request whose bearer the API rejects with HTTP 401 + the resource_metadata challenge, so the client refreshes', async () => {
    const { deps } = makeHarness({ protectedResourceMetadataUrl: METADATA_URL }, rejecting());
    const handler = createRemoteHandler(deps);
    const { res, captured } = fakeResponse();

    await handler(fakeRequest({ headers: { authorization: 'Bearer expired-oauth-token' }, body: toolsCallBody('workel_whoami') }), res);

    expect(captured.status).toBe(401);
    expect(captured.headers?.['WWW-Authenticate']).toBe(`Bearer resource_metadata="${METADATA_URL}"`);
  });

  it('catches a dead token at initialize too', async () => {
    const { deps } = makeHarness({ protectedResourceMetadataUrl: METADATA_URL }, rejecting());
    const handler = createRemoteHandler(deps);
    const { res, captured } = fakeResponse();
    const initialize = {
      jsonrpc: '2.0',
      id: 0,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } },
    };

    await handler(fakeRequest({ headers: { authorization: 'Bearer expired-oauth-token' }, body: initialize }), res);

    expect(captured.status).toBe(401);
  });

  it('keeps the bare challenge in static-bearer mode', async () => {
    const { deps } = makeHarness({}, rejecting());
    const handler = createRemoteHandler(deps);
    const { res, captured } = fakeResponse();

    await handler(fakeRequest({ headers: { authorization: 'Bearer wk_revoked' }, body: toolsCallBody('workel_whoami') }), res);

    expect(captured.status).toBe(401);
    expect(captured.headers?.['WWW-Authenticate']).toBe('Bearer');
  });

  it('a token revoked AFTER it was verified still becomes a 401 on the call that finds out, and is then refused unasked', async () => {
    let revoked = false;
    const fetchMock = jest.fn((input: unknown) => {
      if (String(input).endsWith('/me')) return Promise.resolve(jsonResponse(200, meResponse()));
      return Promise.resolve(revoked ? jsonResponse(401, apiKeyRequired) : jsonResponse(200, { data: [], meta: { next_cursor: null } }));
    });
    const { deps } = makeHarness({ protectedResourceMetadataUrl: METADATA_URL }, fetchMock);
    const handler = createRemoteHandler(deps);
    const call = async (): Promise<Captured> => {
      const { res, captured } = fakeResponse();
      await handler(fakeRequest({ headers: { authorization: 'Bearer soon-revoked' }, body: toolsCallBody('workel_list_projects') }), res);
      return captured;
    };

    expect((await call()).status).toBe(200);

    revoked = true;
    expect((await call()).status).toBe(401);

    const callsBefore = fetchMock.mock.calls.length;
    expect((await call()).status).toBe(401);
    expect(fetchMock.mock.calls.length).toBe(callsBefore);
  });

  it('OVER-REACH GUARD: a 403 (scope or plan) stays a tool error inside a 200, never a 401', async () => {
    const fetchMock = jest.fn(() =>
      Promise.resolve(jsonResponse(403, { error: { type: 'permission_error', code: 'plan_read_only', message: 'Read only.' } }))
    );
    const { deps } = makeHarness({ protectedResourceMetadataUrl: METADATA_URL }, fetchMock);
    const handler = createRemoteHandler(deps);
    const { res, captured } = fakeResponse();

    await handler(fakeRequest({ headers: { authorization: 'Bearer good-token' }, body: toolsCallBody('workel_whoami') }), res);

    expect(captured.status).toBe(200);
    const body = JSON.parse(captured.body ?? '{}') as { result?: { isError?: boolean } };
    expect(body.result?.isError).toBe(true);
  });
});

describe('createRemoteHandler: nothing runs for a bearer the API has not accepted', () => {
  const apiKeyRequired = { error: { type: 'authentication_error', code: 'invalid_api_key', message: 'A valid API key is required.' } };
  const rejecting = (): jest.Mock => jest.fn(() => Promise.resolve(jsonResponse(401, apiKeyRequired)));

  /** A request whose body records whether anyone started reading it. */
  function watchedRequest(headers: Record<string, string>, body: unknown): { req: RemoteRequest; wasRead: () => boolean } {
    let read = false;
    const text = JSON.stringify(body);
    return {
      wasRead: () => read,
      req: {
        method: 'POST',
        headers,
        async *[Symbol.asyncIterator]() {
          read = true;
          yield Buffer.from(text);
        },
      },
    };
  }

  it('a made-up bearer cannot list the tools: 401, and its body is never read', async () => {
    const { deps } = makeHarness({ writesEnabled: true }, rejecting());
    const handler = createRemoteHandler(deps);
    const { req, wasRead } = watchedRequest({ authorization: 'Bearer wk_made_up' }, TOOLS_LIST);
    const { res, captured } = fakeResponse();

    await handler(req, res);

    expect(captured.status).toBe(401);
    expect(captured.body).not.toContain('workel_');
    expect(wasRead()).toBe(false);
  });

  it('remembers a rejected bearer: presenting it again asks the API nothing', async () => {
    const fetchMock = rejecting();
    const { deps } = makeHarness({}, fetchMock);
    const handler = createRemoteHandler(deps);

    for (let i = 0; i < 3; i++) {
      const { res, captured } = fakeResponse();
      await handler(fakeRequest({ headers: { authorization: 'Bearer wk_same_bad_one' }, body: TOOLS_LIST }), res);
      expect(captured.status).toBe(401);
    }

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('asks again once the rejection has aged out, so a token that becomes valid is not locked out', async () => {
    let now = 0;
    let valid = false;
    const fetchMock = jest.fn(() => Promise.resolve(valid ? jsonResponse(200, meResponse()) : jsonResponse(401, apiKeyRequired)));
    const { deps } = makeHarness({ now: () => now }, fetchMock);
    const handler = createRemoteHandler(deps);
    const call = async (): Promise<number | undefined> => {
      const { res, captured } = fakeResponse();
      await handler(fakeRequest({ headers: { authorization: 'Bearer wk_later_valid' }, body: TOOLS_LIST }), res);
      return captured.status;
    };

    expect(await call()).toBe(401);
    valid = true;
    expect(await call()).toBe(401);
    now = 31_000;
    expect(await call()).toBe(200);
  });

  it('an address that keeps presenting bad bearers stops getting them checked, while a verified bearer from the same address still works', async () => {
    const fetchMock = jest.fn((_input: unknown, init?: RequestInit) => {
      const authorization = (init?.headers as Record<string, string>).Authorization;
      return Promise.resolve(authorization === 'Bearer wk_good' ? jsonResponse(200, meResponse()) : jsonResponse(401, apiKeyRequired));
    });
    const { deps } = makeHarness({ clientIpHeader: 'cf-connecting-ip' }, fetchMock);
    const handler = createRemoteHandler(deps);
    const call = async (bearer: string, ip: string): Promise<Captured> => {
      const { res, captured } = fakeResponse();
      await handler(fakeRequest({ headers: { authorization: `Bearer ${bearer}`, 'cf-connecting-ip': ip }, body: TOOLS_LIST }), res);
      return captured;
    };

    expect((await call('wk_good', '203.0.113.7')).status).toBe(200);

    for (let i = 0; i < FAILED_LOOKUPS_ALLOWED_PER_WINDOW; i++) {
      expect((await call(`wk_bad_${i}`, '203.0.113.7')).status).toBe(401);
    }

    const callsBefore = fetchMock.mock.calls.length;
    const refused = await call('wk_bad_one_more', '203.0.113.7');
    expect(refused.status).toBe(429);
    expect(refused.headers?.['Retry-After']).toBeDefined();
    expect(fetchMock.mock.calls.length).toBe(callsBefore);

    // Already verified, so it needs no lookup; another address is unaffected.
    expect((await call('wk_good', '203.0.113.7')).status).toBe(200);
    expect((await call('wk_bad_elsewhere', '203.0.113.8')).status).toBe(401);
  });

  it('refuses a body declared larger than the cap before verifying or reading anything', async () => {
    const fetchMock = meFetch();
    const { deps } = makeHarness({}, fetchMock);
    const handler = createRemoteHandler(deps);
    const { req, wasRead } = watchedRequest(
      { authorization: 'Bearer wk_big', 'content-length': String(MAX_REQUEST_BODY_BYTES + 1) },
      TOOLS_LIST
    );
    const { res, captured } = fakeResponse();

    await handler(req, res);

    expect(captured.status).toBe(413);
    expect(wasRead()).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([403, 429])('a bare %i from something in front of the API does not let an unverified bearer through', async (status) => {
    const fetchMock = jest.fn(() => Promise.resolve(new Response('<html>blocked</html>', { status })));
    const { deps } = makeHarness({ writesEnabled: true }, fetchMock);
    const { res, captured } = fakeResponse();

    await createRemoteHandler(deps)(fakeRequest({ headers: { authorization: 'Bearer wk_unknown' }, body: TOOLS_LIST }), res);

    expect([429, 503]).toContain(captured.status);
    expect(captured.body ?? '').not.toContain('workel_');
  });

  it('a bearer the API knows but refuses on a plan rule still reaches its tools, where the call explains why', async () => {
    const fetchMock = jest.fn(() =>
      Promise.resolve(jsonResponse(403, { error: { type: 'permission_error', code: 'plan_required', message: 'x' } }))
    );
    const { deps } = makeHarness({}, fetchMock);
    const { res, captured } = fakeResponse();

    await createRemoteHandler(deps)(fakeRequest({ headers: { authorization: 'Bearer wk_known' }, body: TOOLS_LIST }), res);

    expect(captured.status).toBe(200);
    expect(listedToolNames(captured)).toContain('workel_whoami');
  });

  it('answers 503 with Retry-After when the API cannot be asked and the bearer was never verified', async () => {
    const fetchMock = jest.fn(() => Promise.resolve(jsonResponse(500, { message: 'Server Error' })));
    const { deps } = makeHarness({}, fetchMock);
    const { res, captured } = fakeResponse();

    await createRemoteHandler(deps)(fakeRequest({ headers: { authorization: 'Bearer wk_unknown' }, body: TOOLS_LIST }), res);

    expect(captured.status).toBe(503);
    expect(captured.headers?.['Retry-After']).toBeDefined();
    expect(captured.body).not.toContain('workel_');
  });

  it('keeps serving a bearer verified minutes ago when the API cannot be asked again', async () => {
    let now = 0;
    let down = false;
    const fetchMock = jest.fn((input: unknown) => {
      if (down) return Promise.resolve(jsonResponse(500, { message: 'Server Error' }));
      return Promise.resolve(
        String(input).endsWith('/me') ? jsonResponse(200, meResponse()) : jsonResponse(200, { data: [], meta: { next_cursor: null } })
      );
    });
    const { deps } = makeHarness({ now: () => now }, fetchMock);
    const handler = createRemoteHandler(deps);
    const list = async (): Promise<Captured> => {
      const { res, captured } = fakeResponse();
      await handler(fakeRequest({ headers: { authorization: 'Bearer wk_known' }, body: TOOLS_LIST }), res);
      return captured;
    };

    expect((await list()).status).toBe(200);

    down = true;
    now = 5 * 60_000;
    const stale = await list();
    expect(stale.status).toBe(200);
    expect(listedToolNames(stale)).toContain('workel_list_projects');

    now = 30 * 60_000;
    expect((await list()).status).toBe(503);
  });
});

describe('createRemoteHandler: tools are offered from what the key can really do', () => {
  const list = async (deps: RemoteHandlerDeps, bearer: string): Promise<string[]> => {
    const { res, captured } = fakeResponse();
    await createRemoteHandler(deps)(fakeRequest({ headers: { authorization: `Bearer ${bearer}` }, body: TOOLS_LIST }), res);
    expect(captured.status).toBe(200);
    return listedToolNames(captured);
  };

  it('lists only the tools whose scope the key holds', async () => {
    const fetchMock = meFetch(() => jsonResponse(200, meResponse({ key: { name: 'k', scopes: ['read:projects'] } })));
    const names = await list(makeHarness({ writesEnabled: true }, fetchMock).deps, 'wk_projects_only');

    expect(names).toEqual(expect.arrayContaining(['workel_whoami', 'workel_list_projects', 'workel_get_project']));
    expect(names).not.toContain('workel_list_tasks');
    expect(names).not.toContain('workel_create_task');
  });

  it('hides every write tool when the plan makes the connection read-only, even with the write scopes granted', async () => {
    const scopes = ['read:tasks', 'write:tasks', 'write:comments', 'write:events', 'write:time', 'write:projects'];
    const fetchMock = meFetch(() => jsonResponse(200, meResponse({ key: { name: 'k', scopes, write_access: false } })));
    const names = await list(makeHarness({ writesEnabled: true }, fetchMock).deps, 'wk_free_plan');

    expect(names).toContain('workel_list_tasks');
    expect(names.filter((name) => /create|update|upload|log_time|add_/.test(name))).toEqual([]);
  });

  it('offers the write tools when the plan allows writing and the scopes are held', async () => {
    const fetchMock = meFetch(() =>
      jsonResponse(200, meResponse({ key: { name: 'k', scopes: ['read:tasks', 'write:tasks'], write_access: true } }))
    );
    const names = await list(makeHarness({ writesEnabled: true }, fetchMock).deps, 'wk_paid_plan');

    expect(names).toEqual(expect.arrayContaining(['workel_create_task', 'workel_update_task']));
  });

  it('treats an API that does not report write_access as able to write, as before', async () => {
    const fetchMock = meFetch(() => jsonResponse(200, meResponse({ key: { name: 'k', scopes: ['write:tasks'] } })));
    const names = await list(makeHarness({ writesEnabled: true }, fetchMock).deps, 'wk_older_api');

    expect(names).toContain('workel_create_task');
  });
});

describe('createRemoteHandler: the caller address is forwarded only with the shared secret', () => {
  const run = async (overrides: Partial<RemoteHandlerDeps>, ip?: string): Promise<Record<string, string>> => {
    // A verified bearer is remembered, so each run starts cold to see its probe.
    resetRemoteStateForTests();
    const fetchMock = meFetch();
    const { deps } = makeHarness(overrides, fetchMock);
    const { res } = fakeResponse();
    const headers: Record<string, string> = { authorization: 'Bearer wk_edge' };
    if (ip !== undefined) headers['cf-connecting-ip'] = ip;
    await createRemoteHandler(deps)(fakeRequest({ headers, body: TOOLS_LIST }), res);
    return (fetchMock.mock.calls[0] as [string, RequestInit])[1].headers as Record<string, string>;
  };

  it('sends the address and the secret upstream when both are known', async () => {
    const sent = await run({ clientIpHeader: 'cf-connecting-ip', edgeSecret: 'shared-secret' }, '198.51.100.4');

    expect(sent['X-Connector-Client-Ip']).toBe('198.51.100.4');
    expect(sent['X-Connector-Edge-Secret']).toBe('shared-secret');
    expect(sent.Authorization).toBe('Bearer wk_edge');
  });

  it('sends neither without a secret, and neither for something that is not an address', async () => {
    const noSecret = await run({ clientIpHeader: 'cf-connecting-ip' }, '198.51.100.4');
    expect(noSecret['X-Connector-Client-Ip']).toBeUndefined();
    expect(noSecret['X-Connector-Edge-Secret']).toBeUndefined();

    const notAnAddress = await run({ clientIpHeader: 'cf-connecting-ip', edgeSecret: 'shared-secret' }, 'evil\r\nX-Injected: 1');
    expect(notAnAddress['X-Connector-Client-Ip']).toBeUndefined();
    expect(notAnAddress['X-Connector-Edge-Secret']).toBeUndefined();
  });

  it('never writes the secret to a log line', async () => {
    const fetchMock = jest.fn(() => Promise.resolve(jsonResponse(500, { message: 'Server Error' })));
    const { deps, loggerCalls } = makeHarness({ clientIpHeader: 'cf-connecting-ip', edgeSecret: 'shared-secret-value' }, fetchMock);
    const { res } = fakeResponse();

    await createRemoteHandler(deps)(
      fakeRequest({ headers: { authorization: 'Bearer wk_edge', 'cf-connecting-ip': '198.51.100.4' }, body: TOOLS_LIST }),
      res
    );

    expect(JSON.stringify(loggerCalls)).not.toContain('shared-secret-value');
  });
});

describe('createRemoteHandler: OAuth discovery documents on the MCP origin', () => {
  const METADATA_URL = 'https://auth.workel.test/.well-known/oauth-protected-resource';
  const PRM = { resource: 'https://mcp.workel.test/mcp', authorization_servers: ['https://auth.workel.test'] };

  it.each(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'])(
    'relays the protected-resource document at %s, with no auth',
    async (path) => {
      const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, PRM));
      const { deps } = makeHarness({ protectedResourceMetadataUrl: METADATA_URL }, fetchMock);
      const handler = createRemoteHandler(deps);
      const { res, captured } = fakeResponse();

      await handler(fakeRequest({ method: 'GET', url: path }), res);

      expect(captured.status).toBe(200);
      expect(JSON.parse(captured.body ?? '{}')).toEqual(PRM);
      expect(captured.headers?.['Access-Control-Allow-Origin']).toBe('*');
      expect((fetchMock.mock.calls[0] as [string])[0]).toBe(METADATA_URL);
    }
  );

  it('relays the authorization-server document from the metadata origin', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, { issuer: 'https://auth.workel.test' }));
    const { deps } = makeHarness({ protectedResourceMetadataUrl: METADATA_URL }, fetchMock);
    const handler = createRemoteHandler(deps);
    const { res, captured } = fakeResponse();

    await handler(fakeRequest({ method: 'GET', url: '/.well-known/oauth-authorization-server' }), res);

    expect(captured.status).toBe(200);
    expect((fetchMock.mock.calls[0] as [string])[0]).toBe('https://auth.workel.test/.well-known/oauth-authorization-server');
  });

  it('answers 502, not a crash, when the authorization server is unreachable', async () => {
    const fetchMock = jest.fn().mockRejectedValue(new TypeError('network down'));
    const { deps } = makeHarness({ protectedResourceMetadataUrl: METADATA_URL }, fetchMock);
    const handler = createRemoteHandler(deps);
    const { res, captured } = fakeResponse();

    await handler(fakeRequest({ method: 'GET', url: '/.well-known/oauth-protected-resource' }), res);

    expect(captured.status).toBe(502);
  });

  it('serves a discovery document from memory for a few minutes, then fetches it again', async () => {
    let now = 0;
    const fetchMock = jest.fn(() => Promise.resolve(jsonResponse(200, PRM)));
    const { deps } = makeHarness({ protectedResourceMetadataUrl: METADATA_URL, now: () => now }, fetchMock);
    const handler = createRemoteHandler(deps);
    const get = async (): Promise<Captured> => {
      const { res, captured } = fakeResponse();
      await handler(fakeRequest({ method: 'GET', url: '/.well-known/oauth-protected-resource' }), res);
      return captured;
    };

    for (let i = 0; i < 5; i++) {
      const captured = await get();
      expect(captured.status).toBe(200);
      expect(JSON.parse(captured.body ?? '{}')).toEqual(PRM);
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);

    now = 6 * 60_000;
    await get();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps serving the last good document when the authorization server starts failing', async () => {
    let now = 0;
    let failing = false;
    const fetchMock = jest.fn(() =>
      Promise.resolve(failing ? jsonResponse(429, { message: 'Too Many Attempts.' }) : jsonResponse(200, PRM))
    );
    const { deps } = makeHarness({ protectedResourceMetadataUrl: METADATA_URL, now: () => now }, fetchMock);
    const handler = createRemoteHandler(deps);
    const get = async (): Promise<Captured> => {
      const { res, captured } = fakeResponse();
      await handler(fakeRequest({ method: 'GET', url: '/.well-known/oauth-protected-resource' }), res);
      return captured;
    };

    expect((await get()).status).toBe(200);
    failing = true;
    now = 6 * 60_000;
    const captured = await get();
    expect(captured.status).toBe(200);
    expect(JSON.parse(captured.body ?? '{}')).toEqual(PRM);
  });

  it('OVER-REACH GUARD: without OAuth mode these paths keep the old 405 and reach nothing upstream', async () => {
    const { deps, fetchMock } = makeHarness();
    const handler = createRemoteHandler(deps);
    const { res, captured } = fakeResponse();

    await handler(fakeRequest({ method: 'GET', url: '/.well-known/oauth-protected-resource' }), res);

    expect(captured.status).toBe(405);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('createRemoteHandler: fetch is never called as a method', () => {
  // Cloudflare Workers' global fetch throws "Illegal invocation" when `this`
  // is anything but the global. Calling `deps.fetch(...)` makes `this` the
  // deps object, which broke every hosted tool call in production.
  function workersLikeFetch(response: () => Response): jest.Mock {
    return jest.fn(function (this: unknown) {
      if (this !== undefined && this !== globalThis) {
        return Promise.reject(new TypeError('Illegal invocation'));
      }
      return Promise.resolve(response());
    });
  }

  it('dispatches a tool call', async () => {
    const fetchMock = workersLikeFetch(() => jsonResponse(200, meResponse()));
    const { deps } = makeHarness({}, fetchMock);
    const { res, captured } = fakeResponse();

    await createRemoteHandler(deps)(fakeRequest({ headers: { authorization: 'Bearer wk_x' }, body: toolsCallBody('workel_whoami') }), res);

    const body = JSON.parse(captured.body ?? '{}') as { result?: { isError?: boolean } };
    expect(captured.status).toBe(200);
    expect(body.result?.isError).toBeFalsy();
  });

  it('relays a discovery document', async () => {
    const fetchMock = workersLikeFetch(() => jsonResponse(200, { resource: 'r' }));
    const { deps } = makeHarness({ protectedResourceMetadataUrl: 'https://auth.workel.test/.well-known/oauth-protected-resource' }, fetchMock);
    const { res, captured } = fakeResponse();

    await createRemoteHandler(deps)(fakeRequest({ method: 'GET', url: '/.well-known/oauth-protected-resource' }), res);

    expect(captured.status).toBe(200);
  });
});
