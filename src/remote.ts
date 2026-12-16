/**
 * The stateless Streamable HTTP entry: the hosted server behind
 * `mcp.workel.com` (through `./worker.ts` on Cloudflare Workers) and the same
 * pipeline as a plain Node server (`startRemote`). It never edits
 * `buildServer()` (`./server.ts`), only imports it.
 *
 * Every step below runs in a FIXED order and each is an unconditional early
 * return. That order IS the security property:
 *
 *   1. method      — GET /health and, in OAuth mode, the OAuth discovery
 *                    documents are public and credential-free. Anything else
 *                    that is not a POST is 405.
 *   2. Origin      — a PRESENT, disallowed Origin is 403. An ABSENT Origin is
 *                    allowed: server-to-server connectors send none.
 *   3. bearer      — no `Authorization` bearer (or, outside OAuth mode, one
 *                    not shaped like `wk_...`) is 401 with the challenge, and
 *                    nothing upstream is called.
 *   4. throttle    — a fixed window per SHA-256(bearer), sized to the Public
 *                    API's own per-key ceiling so this door is never the
 *                    tighter one.
 *   5. size        — a declared `Content-Length` over the cap is 413 before a
 *                    byte of the body is read.
 *   6. verify      — the bearer is checked against the Public API (`GET /me`)
 *                    BEFORE the body is read or the MCP SDK sees anything.
 *                    The answer is cached for a short time per bearer digest,
 *                    so this costs one upstream call per token per minute, not
 *                    one per request. A token the API rejects is 401 here: the
 *                    client refreshes or re-authorizes straight away, and a
 *                    made-up token can no longer list tools, exercise request
 *                    parsing, or make this server buffer a body. Tokens the
 *                    API rejected are remembered briefly too, and an address
 *                    that keeps presenting bad ones is refused for a while
 *                    (see `checkFailedLookups`).
 *   7. dispatch    — a brand-new `WorkelApiClient` bound to THIS request's
 *                    bearer, a brand-new `buildServer()` result, and a
 *                    brand-new stateless transport. Nothing from one request
 *                    is reused by the next. Tools are offered from what
 *                    `/me` reported: the key's real scopes, and no write
 *                    tools when the workspace's plan makes the connection
 *                    read-only. If the API still answers a call with 401 (a
 *                    token revoked since it was verified), the whole response
 *                    becomes an HTTP 401 with the challenge.
 *
 * Env reads: the ONLY function in this file that reads an environment variable
 * is `startRemote()`, through `config.ts`'s `loadConfig()`.
 */

import * as http from 'node:http';
import { createHash } from 'node:crypto';
import { loadConfig } from './config';
import { createWorkelApiClient, WorkelApiError, type FetchLike, type WorkelApiClient } from './api/client';
import { NO_ENVELOPE_CODE } from './api/errors';
import { defaultSleep, probeMe, type MeResponse } from './boot';
import { redactDeep } from './api/redact';
import { buildServer, type ServerCaps } from './server';
import { READ_TOOLS } from './tools';
import { registeredWriteTools } from './tools/registration';
import type { ToolFactory } from './tools/defineTool';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';

// Deliberately NOT the Node.js `http` module's `IncomingMessage`/
// `ServerResponse` types directly: a real `IncomingMessage`/`ServerResponse`
// satisfies these structurally (a real request is an async-iterable stream
// of `Buffer` chunks with a `.method`/`.headers`; a real response has
// `writeHead`/`end`), but so does a plain object built in a test with no
// socket, no EventEmitter, and no stream machinery behind it — which is the
// entire point: this module's own pipeline (steps 1-4 above) only ever
// touches `method`/`headers`, and only `dispatch()` (step 5) ever reads the
// body, via ordinary async iteration that a hand-built test double can
// trivially implement.
export interface RemoteRequest extends AsyncIterable<Buffer> {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  /**
   * Only the liveness probe reads this. Every other request is handled
   * identically regardless of path (see the file docblock, step 1) — the probe
   * is the one case that must be told apart, so it can answer before the
   * POST-only rule and before auth.
   */
  url?: string;
}

export interface RemoteResponse {
  writeHead(statusCode: number, headers?: Record<string, string>): void;
  end(chunk?: string): void;
}

/**
 * `message` is always a static string literal at every call site in this
 * file — nothing dynamic (an Origin value, a throttle key, an upstream
 * error) is ever string-interpolated into it. Anything dynamic rides in
 * `meta`, and `log()` below runs `meta` through `redactDeep` before it ever
 * reaches this interface's implementation — see `log()`'s docblock for why
 * that is a real, load-bearing second line of defense and not just
 * decoration.
 */
export interface RemoteLogger {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

export interface RemoteHandlerDeps {
  fetch: FetchLike;
  logger: RemoteLogger;
  /** Defaults to `[]` when omitted — see the file docblock, step 2: an empty allowlist refuses every PRESENT Origin, but an absent Origin is still allowed regardless of this list's contents. */
  allowedOrigins?: string[];
  now: () => number;
  /** The Public API v1 base URL every per-request `WorkelApiClient` is built against. */
  baseUrl: string;
  /**
   * Gate (b) of D5 ("Read-only by default; writes are a double opt-in",
   * docs/MCP_SERVER_PLAN.md), resolved ONCE by the caller (`startRemote`,
   * from `config.ts`'s `loadConfig().enableWrites`) and passed in as a
   * plain boolean — never re-read from the environment inside the request
   * pipeline itself. `registeredWriteTools(writesEnabled)` (`./tools/registration.ts`)
   * is the same gate (b) `boot.ts` applies for stdio; passing this value
   * explicitly is what keeps this file from needing its own `process.env`
   * read to apply it.
   */
  writesEnabled: boolean;
  /**
   * The URL of this server's RFC 9728 protected-resource metadata document,
   * which turns this endpoint from a static-bearer server into an OAuth one.
   *
   * Absent (the default) keeps the original behaviour exactly: a bare
   * `WWW-Authenticate: Bearer` challenge and a `wk_`-only bearer filter, for
   * clients that paste a Workel API key as a static header.
   *
   * Present switches on OAuth mode, which changes two things together — they
   * are one decision, not two:
   *   1. The 401 advertises `resource_metadata`, which is the ONLY way Claude
   *      can discover where to authorize. Without it the connection fails as
   *      an unexplained "couldn't reach the MCP server".
   *   2. The `wk_` prefix filter is lifted, because an OAuth access token is
   *      not `wk_`-shaped and would otherwise be rejected here before the API
   *      ever saw it. Nothing is weakened by this: the prefix test was only
   *      ever a cheap shape check, never verification — every bearer is still
   *      validated upstream by the Public API, which is the real boundary.
   */
  protectedResourceMetadataUrl?: string;
  /**
   * The request header that carries the caller's network address, set ONLY
   * where a trusted proxy writes it (`cf-connecting-ip` on Workers, where
   * Cloudflare overwrites whatever the caller sent). Absent, nothing here is
   * keyed on an address. It is used for one thing: refusing an address that
   * keeps presenting tokens the API rejects (`checkFailedLookups`).
   */
  clientIpHeader?: string;
  /**
   * A secret shared with the Public API. When set (and the caller's address
   * is known), each upstream call names that address, so the API's bad-token
   * rate limit is per caller instead of shared by everyone this server relays
   * for. Never logged; the API ignores the address without the right secret.
   */
  edgeSecret?: string;
}

export type RemoteRequestHandler = (req: RemoteRequest, res: RemoteResponse) => Promise<void>;

/** Never matched against anything user-supplied; see `config.ts`'s own key-format note — no exported constant exists there to reuse, so this is declared once, here. */
const WK_BEARER_PATTERN = /^wk_/;

/**
 * Sized to match the Public API v1's own per-key write ceiling
 * (`public-api` in `RouteServiceProvider.php`) so this front door is
 * never the tighter one for a legitimately busy key. Exported so
 * `remote.test.ts` can assert against this single source of the number
 * rather than restating it as a second, driftable literal.
 */
export const REQUESTS_ALLOWED_PER_WINDOW = 120;
const THROTTLE_WINDOW_MS = 60_000;

/** A Fetch-API `Request` needs an absolute URL even though nothing downstream of this file ever inspects its path — every request this server accepts is handled identically regardless of what path it arrived on (see the file docblock, step 1). `.invalid` is the RFC 2606 TLD reserved for exactly this "never a real, resolvable domain" purpose. */
const INTERNAL_REQUEST_URL = 'http://mcp.internal.invalid/mcp';

const DEFAULT_REMOTE_PORT = 8787;

interface ThrottleEntry {
  count: number;
  windowStart: number;
}

/**
 * Module-local by design (not per-handler-instance): a long-running remote
 * process serves many requests through the SAME `createRemoteHandler`
 * closure, and the throttle must persist across them — a Map recreated
 * per-request would throttle nothing. Keyed on the hashed bearer (never the
 * raw one), so this Map itself never holds a real API key.
 */
const throttleState = new Map<string, ThrottleEntry>();

/** SHA-256, not a substring/prefix of the bearer — the whole point is that this value can be logged and bucketed without ever being reversible to, or containing a recognizable fragment of, the real key. Truncated to 16 hex chars purely to keep log lines short; 64 bits of a cryptographic digest is already far more collision-resistant than this bucket size needs. */
function hashBearer(bearer: string): string {
  return createHash('sha256').update(bearer).digest('hex').slice(0, 16);
}

/**
 * Fixed window. Prunes every expired entry on each write so a long-running
 * process serving many distinct bearers over time doesn't grow this Map
 * without bound — a hashed key that stops being used simply falls out of
 * the map the next time ANY request causes a write.
 */
function checkThrottle(hash: string, now: number): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
  for (const [key, entry] of throttleState) {
    if (now - entry.windowStart >= THROTTLE_WINDOW_MS) throttleState.delete(key);
  }

  const existing = throttleState.get(hash);
  if (existing === undefined || now - existing.windowStart >= THROTTLE_WINDOW_MS) {
    throttleState.set(hash, { count: 1, windowStart: now });
    return { allowed: true };
  }

  if (existing.count >= REQUESTS_ALLOWED_PER_WINDOW) {
    const retryAfterSeconds = Math.max(1, Math.ceil((existing.windowStart + THROTTLE_WINDOW_MS - now) / 1000));
    return { allowed: false, retryAfterSeconds };
  }

  existing.count += 1;
  return { allowed: true };
}

/** How long a `/me` answer is trusted before the bearer is checked again. Short, so a revoked token or a narrowed scope is noticed within a minute (a tool call that 401s drops the entry at once). */
const VERIFIED_TTL_MS = 60_000;
/** How long a token the API rejected is refused without asking again. */
const REJECTED_TTL_MS = 30_000;
/** Bad tokens one address may present per window before its unknown tokens are refused unchecked. Exported for the tests. */
export const FAILED_LOOKUPS_ALLOWED_PER_WINDOW = 20;
/** Discovery documents change with a deploy, not per request: one upstream fetch per isolate per this long. */
const WELL_KNOWN_TTL_MS = 5 * 60_000;
/** Ceiling on each in-memory map below; the oldest entries go first. */
const MAX_CACHE_ENTRIES = 5_000;

/** What `/me` said about a bearer, or `restricted` for one the API knows but refuses (a 403): authentic, so the request proceeds and the tool call reports the real reason. */
interface VerifiedIdentity {
  expiresAt: number;
  /** `null` = unknown (restricted): offer every tool and let the API answer. */
  scopes: string[] | null;
  writeAccess: boolean;
  displayName?: string;
}

// All keyed on the FULL SHA-256 of the bearer, never a truncation: a collision
// here would hand one token another token's verified status. Module-local for
// the same reason as `throttleState`; per isolate on Workers.
const verifiedTokens = new Map<string, VerifiedIdentity>();
const rejectedTokens = new Map<string, number>();
const failedLookups = new Map<string, ThrottleEntry>();
const wellKnownCache = new Map<string, { expiresAt: number; body: string; cacheControl: string }>();

/** Test hook: every test starts from a cold process. Not called by any runtime code. */
export function resetRemoteStateForTests(): void {
  throttleState.clear();
  verifiedTokens.clear();
  rejectedTokens.clear();
  failedLookups.clear();
  wellKnownCache.clear();
}

function digestBearer(bearer: string): string {
  return createHash('sha256').update(bearer).digest('hex');
}

/** Insert, evicting the oldest entries once the map is full (a Map iterates in insertion order). */
function boundedSet<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > MAX_CACHE_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

/**
 * An address that keeps presenting tokens the API rejects stops getting them
 * checked: each check is a real upstream call, and the API counts bad tokens
 * per calling address, which for this server is a shared one. Only FAILED
 * lookups count, so the many valid tokens that arrive from one provider
 * address (every claude.ai user does) never trip it.
 */
function checkFailedLookups(ip: string | undefined, now: number): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
  if (ip === undefined) return { allowed: true };
  const entry = failedLookups.get(ip);
  if (entry === undefined || now - entry.windowStart >= THROTTLE_WINDOW_MS) return { allowed: true };
  if (entry.count < FAILED_LOOKUPS_ALLOWED_PER_WINDOW) return { allowed: true };
  return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((entry.windowStart + THROTTLE_WINDOW_MS - now) / 1000)) };
}

function recordFailedLookup(ip: string | undefined, now: number): void {
  if (ip === undefined) return;
  const entry = failedLookups.get(ip);
  if (entry === undefined || now - entry.windowStart >= THROTTLE_WINDOW_MS) {
    boundedSet(failedLookups, ip, { count: 1, windowStart: now });
    return;
  }
  entry.count += 1;
}

function normalizeHeaderValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** RFC 6750's scheme name (`Bearer`) is case-sensitive; this matches it exactly, the same way every real client sends it. */
function extractBearerToken(authorizationHeader: string | undefined): string | null {
  if (authorizationHeader === undefined) return null;
  // RFC 7235 §2.1: the auth-scheme name is case-INsensitive ("Bearer",
  // "bearer" and "BEARER" are the same scheme), so matching the literal
  // string would reject spec-conformant clients.
  const separator = authorizationHeader.indexOf(' ');
  if (separator === -1) return null;
  if (authorizationHeader.slice(0, separator).toLowerCase() !== 'bearer') return null;
  const token = authorizationHeader.slice(separator + 1).trim();
  return token.length > 0 ? token : null;
}

/** Absent Origin is always allowed, regardless of `allowedOrigins`'s contents — see the file docblock, step 2. */
function isOriginAllowed(originHeader: string | undefined, allowedOrigins: string[]): boolean {
  return originHeader === undefined || allowedOrigins.includes(originHeader);
}

interface JsonRpcErrorBody {
  jsonrpc: '2.0';
  id: null;
  error: { code: number; message: string };
}

function jsonRpcError(code: number, message: string): JsonRpcErrorBody {
  return { jsonrpc: '2.0', id: null, error: { code, message } };
}

/**
 * `redactDeep` (`./api/redact.ts`) scrubs any `wk_`-shaped token it finds
 * anywhere in `meta`, unconditionally — that pattern match needs no prior
 * `registerSecret()` call to work. That is deliberate here: `registerSecret`
 * adds to a process-global, never-cleared Set, which is exactly correct for
 * `boot.ts`'s single-process, single-key stdio lifetime but would be a slow
 * unbounded leak on a long-running remote process serving one bearer per
 * request — this module never calls it. `redactDeep`'s pattern-only
 * matching is the one piece of `redact.ts` that fits a multi-tenant
 * process, and it is what actually makes "no logger call ever contains a
 * substring of the raw bearer" true even if a future call site here
 * accidentally passed one through — not just the discipline of every
 * current call site staying static-string-only.
 */
function log(logger: RemoteLogger, level: keyof RemoteLogger, message: string, meta: Record<string, unknown> = {}): void {
  logger[level](message, redactDeep(meta) as Record<string, unknown>);
}

/**
 * The largest request body this server will buffer. JSON-RPC tool calls are
 * kilobytes; this is generous. The cap is load-bearing: the only gate ahead
 * of this read is a `wk_` PREFIX test, never an upstream key verification, so
 * an attacker who has never held a valid key can reach it. Uncapped, a single
 * request buffered 200 MiB off-heap (+915 MB RSS) with zero upstream calls.
 */
export const MAX_REQUEST_BODY_BYTES = 4 * 1024 * 1024;

/** Thrown by `readRawBody` when a body exceeds `MAX_REQUEST_BODY_BYTES`; the handler turns it into a 413. */
export class RequestBodyTooLargeError extends Error {
  constructor() {
    super('Request body exceeds the maximum accepted size.');
    this.name = 'RequestBodyTooLargeError';
  }
}

async function readRawBody(req: RemoteRequest): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    // Abort as soon as the running total crosses the cap — never after
    // buffering the whole thing, which would defeat the point.
    if (total > MAX_REQUEST_BODY_BYTES) throw new RequestBodyTooLargeError();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * `READ_TOOLS` always; `WRITE_TOOLS` only when gate (b) is open (the operator
 * flag, through the same `registeredWriteTools` gate `boot.ts` uses) AND the
 * workspace's plan lets this connection write. On a read-only plan every write
 * answers 403 `plan_read_only`, so offering the tools only invites calls that
 * cannot succeed (MCP audit 2026-12-14).
 */
function toolsForRequest(writesEnabled: boolean, writeAccess: boolean): ToolFactory[] {
  return [...READ_TOOLS, ...(writeAccess ? registeredWriteTools(writesEnabled) : [])];
}

/**
 * The scopes tools are offered against. From `/me` when it answered, so a
 * connection is shown only the tools its key can use. For a bearer the API
 * knows but currently refuses (`scopes: null`), the UNION of every included
 * tool's scope: everything is offered and the API's own answer on the call
 * explains the refusal. Either way this is UX; the API's per-request scope
 * check is the boundary.
 */
function computeCaps(identity: VerifiedIdentity, client: WorkelApiClient, tools: ToolFactory[]): ServerCaps {
  if (identity.scopes !== null) return { scopes: identity.scopes };

  const scopes = new Set<string>();
  for (const factory of tools) {
    const descriptor = factory(client);
    if (descriptor.scope !== undefined) scopes.add(descriptor.scope);
    for (const scope of descriptor.anyScope ?? []) scopes.add(scope);
  }
  return { scopes: Array.from(scopes) };
}

/** Longest workspace name we will put in `serverInfo.name`. */
const MAX_DISPLAY_NAME_LENGTH = 40;

/**
 * `workel — <workspace>`, or `undefined` when the workspace has no usable
 * name. The name is USER-SUPPLIED, so it is sanitised before going into a
 * protocol field: control characters stripped (they can break framing or
 * smuggle escape sequences into a terminal client) and length capped.
 */
function displayNameFor(me: MeResponse): string | undefined {
  const raw = me.workspace?.name;
  if (typeof raw !== 'string') return undefined;

  // eslint-disable-next-line no-control-regex
  const cleaned = raw.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim();
  if (cleaned === '') return undefined;

  const label =
    cleaned.length > MAX_DISPLAY_NAME_LENGTH ? `${cleaned.slice(0, MAX_DISPLAY_NAME_LENGTH - 1)}…` : cleaned;

  return `workel — ${label}`;
}

/** The address of whoever called this server, when a trusted proxy reports it. */
function clientIpOf(req: RemoteRequest, deps: RemoteHandlerDeps): string | undefined {
  if (deps.clientIpHeader === undefined) return undefined;
  const value = normalizeHeaderValue(req.headers[deps.clientIpHeader.toLowerCase()])?.trim();
  // An address, never free text: it becomes a map key and an upstream header.
  return value !== undefined && /^[0-9A-Fa-f:.]{2,45}$/.test(value) ? value : undefined;
}

/** Header names match `App\Support\ConnectorClientIp` in the Workel API. */
function upstreamHeaders(clientIp: string | undefined, deps: RemoteHandlerDeps): Record<string, string> | undefined {
  if (clientIp === undefined || deps.edgeSecret === undefined || deps.edgeSecret === '') return undefined;
  return { 'X-Connector-Client-Ip': clientIp, 'X-Connector-Edge-Secret': deps.edgeSecret };
}

type Verification =
  | { kind: 'ok'; identity: VerifiedIdentity }
  | { kind: 'unauthorized' }
  | { kind: 'limited'; retryAfterSeconds: number }
  | { kind: 'unavailable' };

/** A verified answer older than its TTL may still be used for this long when the API cannot be asked. */
const STALE_IF_ERROR_MS = 10 * 60_000;
/** Verification is a gate in front of every request, so it gets a tighter deadline than a tool call. */
const VERIFY_TIMEOUT_MS = 10_000;

/**
 * Step 6 of the pipeline: is this bearer one the Public API accepts, and what
 * may it do? One `GET /me`, remembered per bearer digest.
 */
async function verifyBearer(
  bearer: string,
  digest: string,
  clientIp: string | undefined,
  deps: RemoteHandlerDeps
): Promise<Verification> {
  const now = deps.now();

  const rejectedUntil = rejectedTokens.get(digest);
  if (rejectedUntil !== undefined) {
    if (rejectedUntil > now) return { kind: 'unauthorized' };
    rejectedTokens.delete(digest);
  }

  const cached = verifiedTokens.get(digest);
  if (cached !== undefined && cached.expiresAt > now) return { kind: 'ok', identity: cached };

  const lookups = checkFailedLookups(clientIp, now);
  if (!lookups.allowed) {
    log(deps.logger, 'warn', 'remote.failed_lookups_limited', {});
    return { kind: 'limited', retryAfterSeconds: lookups.retryAfterSeconds };
  }

  const client = createWorkelApiClient({
    baseUrl: deps.baseUrl,
    apiKey: bearer,
    // Unbound on purpose: see `relayWellKnown`.
    fetch: ((input, init) => (0, deps.fetch)(input, init)) as FetchLike,
    sleep: defaultSleep,
    timeoutMs: VERIFY_TIMEOUT_MS,
    maxRetryWaitSeconds: 2,
    extraHeaders: upstreamHeaders(clientIp, deps),
  });

  try {
    const me = await probeMe(client);
    const identity: VerifiedIdentity = {
      expiresAt: now + VERIFIED_TTL_MS,
      scopes: me.key.scopes,
      // Absent on an API that predates the field: assume it may write, as before.
      writeAccess: me.key.write_access !== false,
      displayName: displayNameFor(me),
    };
    boundedSet(verifiedTokens, digest, identity);
    return { kind: 'ok', identity };
  } catch (err) {
    const status = err instanceof WorkelApiError ? err.status : 0;
    const code = err instanceof WorkelApiError ? err.code : '';

    if (status === 401) {
      verifiedTokens.delete(digest);
      boundedSet(rejectedTokens, digest, now + REJECTED_TTL_MS);
      recordFailedLookup(clientIp, now);
      return { kind: 'unauthorized' };
    }

    // The API recognised the bearer and refused the call for another reason
    // (a plan rule, the key's own rate limit). It is authentic, so the request
    // goes on and the tool call reports the reason. Only the API's own
    // structured answer counts: a bare 403 or 429 from something in front of
    // it (a firewall, a proxy) says nothing about this bearer, and must not
    // let an unverified caller through to the tool list.
    const fromTheApi = code !== '' && code !== NO_ENVELOPE_CODE;
    if (fromTheApi && (status === 403 || (status === 429 && code !== 'anonymous_rate_limited'))) {
      const identity: VerifiedIdentity = { expiresAt: now + 10_000, scopes: null, writeAccess: true };
      boundedSet(verifiedTokens, digest, identity);
      return { kind: 'ok', identity };
    }

    // The API could not be asked. A recent answer is better than refusing
    // someone who was verified minutes ago.
    if (cached !== undefined && cached.expiresAt + STALE_IF_ERROR_MS > now) {
      log(deps.logger, 'warn', 'remote.verify_served_stale', { status });
      return { kind: 'ok', identity: cached };
    }

    log(deps.logger, 'warn', 'remote.verify_failed', { status, reason: err instanceof Error ? err.name : 'unknown' });
    if (status === 429) return { kind: 'limited', retryAfterSeconds: 30 };
    return { kind: 'unavailable' };
  }
}

/**
 * The `WWW-Authenticate` value for every 401 this server sends. In OAuth mode
 * it carries `resource_metadata` (the discovery handshake); otherwise it stays
 * bare, because a static-`Authorization` client is known to ignore its own
 * header once a challenge advertises OAuth metadata (D10).
 */
function bearerChallenge(deps: RemoteHandlerDeps): string {
  return isOAuthMode(deps) ? `Bearer resource_metadata="${deps.protectedResourceMetadataUrl}"` : 'Bearer';
}

function isOAuthMode(deps: RemoteHandlerDeps): deps is RemoteHandlerDeps & { protectedResourceMetadataUrl: string } {
  return typeof deps.protectedResourceMetadataUrl === 'string' && deps.protectedResourceMetadataUrl !== '';
}

function unauthorized(
  respond: (status: number, headers: Record<string, string>, body?: string) => void,
  deps: RemoteHandlerDeps
): void {
  respond(401, { 'Content-Type': 'application/json', 'WWW-Authenticate': bearerChallenge(deps) }, JSON.stringify(jsonRpcError(-32001, 'Unauthorized')));
}

/**
 * The discovery documents a client may look for on THIS origin rather than
 * following the `resource_metadata` link on the 401:
 *
 *   - RFC 9728 protected-resource metadata, at the root and path-suffixed
 *     (`/mcp`) forms. ChatGPT fetches it from the MCP server's own origin, and
 *     the 2025-11-25 MCP spec makes the same well-known lookup the fallback
 *     for every client. Before this, both forms hit the POST-only rule and got
 *     a 405, so a client that does not read the challenge could not connect.
 *   - RFC 8414 authorization-server metadata. Clients built on the 2025-03-26
 *     MCP spec treat the MCP server's origin as the authorization server and
 *     look here first.
 *
 * Both are relayed, never restated: the documents live on the authorization
 * server (Laravel) and are fetched from there, so there is one source of truth
 * and the `resource` / `issuer` values can never drift between two copies.
 * Only in OAuth mode; otherwise these paths behave exactly as before.
 */
const PROTECTED_RESOURCE_PATHS = new Set(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']);
const AUTHORIZATION_SERVER_PATHS = new Set([
  '/.well-known/oauth-authorization-server',
  '/.well-known/oauth-authorization-server/mcp',
]);

function wellKnownUpstream(path: string, deps: RemoteHandlerDeps): string | null {
  if (!isOAuthMode(deps)) return null;
  if (PROTECTED_RESOURCE_PATHS.has(path)) return deps.protectedResourceMetadataUrl;
  if (AUTHORIZATION_SERVER_PATHS.has(path)) {
    // The authorization server is the metadata document's own origin
    // (auth.workel.com serves both); RFC 8414 puts its document at the root.
    try {
      return new URL('/.well-known/oauth-authorization-server', deps.protectedResourceMetadataUrl).toString();
    } catch {
      return null;
    }
  }
  return null;
}

async function relayWellKnown(
  upstreamUrl: string,
  respond: (status: number, headers: Record<string, string>, body?: string) => void,
  deps: RemoteHandlerDeps
): Promise<void> {
  // Public, credential-free documents: a browser-based client (e.g. the MCP
  // Inspector) reads them cross-origin, so they carry a wildcard CORS header.
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
  };
  // Served from memory for a few minutes. These documents are fetched by every
  // connecting client, and the authorization server rate-limits them per
  // calling address, which for this server is one shared address: uncached,
  // a burst of connects (or one caller in a loop) made discovery fail with a
  // 502 for everyone.
  const now = deps.now();
  const cached = wellKnownCache.get(upstreamUrl);
  if (cached !== undefined && cached.expiresAt > now) {
    respond(200, { ...headers, 'Cache-Control': cached.cacheControl }, cached.body);
    return;
  }

  try {
    // Called unbound, never as `deps.fetch(...)`: on Workers the runtime's
    // fetch throws "Illegal invocation" when `this` is anything but the
    // global, and a method call makes `this` the deps object.
    const doFetch = deps.fetch;
    const upstream = await doFetch(upstreamUrl, { method: 'GET', headers: { accept: 'application/json' } });
    const body = await upstream.text();
    if (!upstream.ok) {
      log(deps.logger, 'warn', 'remote.well_known_upstream_status', { status: upstream.status });
      // A copy that has only just expired beats an error page.
      if (cached !== undefined) {
        respond(200, { ...headers, 'Cache-Control': cached.cacheControl }, cached.body);
        return;
      }
      respond(upstream.status === 404 ? 404 : 502, headers, JSON.stringify({ error: 'metadata_unavailable' }));
      return;
    }
    const cacheControl = upstream.headers.get('cache-control') ?? 'public, max-age=3600';
    boundedSet(wellKnownCache, upstreamUrl, { expiresAt: now + WELL_KNOWN_TTL_MS, body, cacheControl });
    respond(200, { ...headers, 'Cache-Control': cacheControl }, body);
  } catch (err) {
    if (cached !== undefined) {
      respond(200, { ...headers, 'Cache-Control': cached.cacheControl }, cached.body);
      return;
    }
    log(deps.logger, 'warn', 'remote.well_known_upstream_failed', { reason: err instanceof Error ? err.name : 'unknown' });
    respond(502, headers, JSON.stringify({ error: 'metadata_unavailable' }));
  }
}

function collectResponseHeaders(webResponse: Response): Record<string, string> {
  const headers: Record<string, string> = {};
  webResponse.headers.forEach((value, key) => {
    // Defense in depth: stateless mode (`sessionIdGenerator: undefined`)
    // never sets this header inside the SDK, but every response on every
    // path here MUST NOT carry one regardless of how that invariant is
    // upheld upstream — see the file docblock's step 5 and the class
    // invariant this whole transport exists to prove.
    if (key.toLowerCase() === 'mcp-session-id') return;
    headers[key] = value;
  });
  return headers;
}

/**
 * Runs an already-authorized, already-throttled POST all the way through:
 * a fresh `WorkelApiClient` bound to `bearer`, a fresh `buildServer()`
 * result, and a fresh stateless `WebStandardStreamableHTTPServerTransport`
 * — none of the three are ever reused across requests, and none of them
 * are ever cached anywhere this function can see on its next invocation.
 *
 * `WebStandardStreamableHTTPServerTransport` (not the Node-wrapper
 * `StreamableHTTPServerTransport`, which bridges through `@hono/node-server`
 * and needs a real `IncomingMessage`/`ServerResponse` pair with working
 * stream/socket internals) operates on the Fetch API's `Request`/`Response`
 * — Node has shipped both as real globals since v18, so building one from
 * the bytes this function already read off `req` needs nothing beyond the
 * standard library, and a caller can construct one in a test with zero
 * mocking of Node's HTTP internals. `enableJsonResponse: true` is the other
 * half of that choice: it turns off this transport's SSE-by-default
 * response mode in favor of one buffered JSON `Response` per call — the
 * only mode this server's short-lived, no-server-initiated-messages tool
 * calls ever need, and the only one a test can assert on with a plain
 * `await response.text()`.
 *
 * `sessionIdGenerator: undefined` also means: this transport instance
 * throws if `handleRequest` is ever called on it a second time (see the
 * class's own source) — reusing it across requests is not just against
 * this function's contract, it is a hard runtime error, which is why a
 * fresh one is constructed on every call with no fallback path that could
 * accidentally reuse an old one.
 */
async function dispatch(
  req: RemoteRequest,
  respond: (status: number, headers: Record<string, string>, body?: string) => void,
  bearer: string,
  deps: RemoteHandlerDeps,
  identity: VerifiedIdentity,
  digest: string,
  clientIp: string | undefined
): Promise<void> {
  // Notes whether the Public API rejected this bearer. A tool error inside a
  // 200 is invisible to the client's auth layer, so an expired or revoked
  // OAuth token used to fail every tool call forever: the client never saw
  // the 401 that tells it to refresh or re-authorize. The MCP authorization
  // spec requires that 401 ("invalid or expired tokens MUST receive a HTTP
  // 401 response"), and ChatGPT re-runs OAuth only on it.
  let upstreamRejectedBearer = false;
  // Unbound on purpose: see `relayWellKnown` (Workers' fetch rejects any
  // `this` but the global with "Illegal invocation").
  const doFetch = deps.fetch;
  const trackingFetch: FetchLike = async (input, init) => {
    const response = await doFetch(input, init);
    if (response.status === 401) upstreamRejectedBearer = true;
    return response;
  };

  const client = createWorkelApiClient({
    baseUrl: deps.baseUrl,
    apiKey: bearer,
    fetch: trackingFetch,
    sleep: defaultSleep,
    extraHeaders: upstreamHeaders(clientIp, deps),
  });

  const tools = toolsForRequest(deps.writesEnabled, identity.writeAccess);
  const caps = computeCaps(identity, client, tools);

  let rawBody: Buffer;
  try {
    rawBody = await readRawBody(req);
  } catch (err) {
    if (err instanceof RequestBodyTooLargeError) {
      log(deps.logger, 'warn', 'remote.body_too_large', { limit: MAX_REQUEST_BODY_BYTES });
      respond(413, { 'Content-Type': 'application/json' }, JSON.stringify(jsonRpcError(-32600, 'Request body too large')));
      return;
    }
    throw err;
  }

  // The name came with the verification answer, so personalising
  // `serverInfo.name` (only `initialize` carries it) costs no extra call.
  const server = buildServer(client, caps, tools, identity.displayName);

  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  const protocolVersion = normalizeHeaderValue(req.headers['mcp-protocol-version']);

  try {
    await server.connect(transport);

    const webRequest = new Request(INTERNAL_REQUEST_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        // Required by the transport's own Accept-header check regardless
        // of what the real caller sent — this Request is an internal
        // bridging artifact, not the caller's actual request, so it always
        // declares exactly what the transport requires.
        accept: 'application/json, text/event-stream',
        // The caller's negotiated protocol version, when it sent one, so the
        // transport validates the version the client is really speaking.
        ...(protocolVersion !== undefined ? { 'mcp-protocol-version': protocolVersion } : {}),
      },
      body: rawBody,
    });

    const webResponse = await transport.handleRequest(webRequest);
    const bodyText = await webResponse.text();

    // The token was accepted at verification and refused since (revoked or
    // expired inside the cache window): forget the verification so the next
    // request is refused without asking.
    if (upstreamRejectedBearer) {
      verifiedTokens.delete(digest);
      boundedSet(rejectedTokens, digest, deps.now() + REJECTED_TTL_MS);
      log(deps.logger, 'warn', 'remote.upstream_rejected_bearer', {});
      unauthorized(respond, deps);
      return;
    }

    respond(webResponse.status, collectResponseHeaders(webResponse), bodyText);
  } catch (err) {
    // An oversized body is the caller's fault and is not an internal error:
    // reporting it as 500 would hide a deliberate, attacker-reachable limit
    // behind a generic failure.
    if (err instanceof RequestBodyTooLargeError) {
      log(deps.logger, 'warn', 'remote.body_too_large', { limit: MAX_REQUEST_BODY_BYTES });
      respond(413, { 'Content-Type': 'application/json' }, JSON.stringify(jsonRpcError(-32600, 'Request body too large')));
      return;
    }
    log(deps.logger, 'error', 'remote.dispatch_failed', {
      message: err instanceof Error ? err.message : String(err),
    });
    respond(500, { 'Content-Type': 'application/json' }, JSON.stringify(jsonRpcError(-32603, 'Internal server error')));
  } finally {
    await transport.close().catch(() => undefined);
    await server.close().catch(() => undefined);
  }
}

/**
 * Builds the stateless request pipeline described in the file docblock.
 * Returns a plain `async (req, res) => void` function with no top-level
 * side effects of its own — constructing it opens no socket and reaches no
 * network; only actually CALLING the returned function (once per real HTTP
 * request, from `startRemote`'s `http.Server`, or directly from a test)
 * does anything.
 */
export function createRemoteHandler(deps: RemoteHandlerDeps): RemoteRequestHandler {
  const allowedOrigins = deps.allowedOrigins ?? [];

  return async function handleRemoteRequest(req, res) {
    let responded = false;
    const respond = (status: number, headers: Record<string, string>, body?: string): void => {
      if (responded) return;
      responded = true;
      res.writeHead(status, headers);
      res.end(body);
    };

    const method = (req.method ?? '').toUpperCase();

    // Liveness probe, ahead of every other check. Azure App Service polls a
    // GET endpoint and restarts the container when it fails, so this has to
    // answer before the POST-only rule below turns it into a 405 — and before
    // auth, since a probe carries no credentials.
    //
    // It reports only that the process is up: no config, no version, no
    // upstream reachability. This endpoint is unauthenticated, so anything it
    // returns is public.
    if (method === 'GET' && (req.url ?? '').split('?')[0] === '/health') {
      respond(200, { 'Content-Type': 'application/json' }, JSON.stringify({ status: 'ok' }));
      return;
    }

    const wellKnown = method === 'GET' ? wellKnownUpstream((req.url ?? '').split('?')[0], deps) : null;
    if (wellKnown !== null) {
      await relayWellKnown(wellKnown, respond, deps);
      return;
    }

    if (method !== 'POST') {
      respond(405, { Allow: 'POST', 'Content-Type': 'application/json' }, JSON.stringify(jsonRpcError(-32000, 'Method not allowed. This endpoint only accepts POST.')));
      return;
    }

    const originHeader = normalizeHeaderValue(req.headers['origin']);
    if (!isOriginAllowed(originHeader, allowedOrigins)) {
      log(deps.logger, 'warn', 'remote.origin_rejected', { origin: originHeader ?? null });
      respond(403, { 'Content-Type': 'application/json' }, JSON.stringify(jsonRpcError(-32003, 'Origin not allowed.')));
      return;
    }

    const authorizationHeader = normalizeHeaderValue(req.headers['authorization']);
    const bearer = extractBearerToken(authorizationHeader);

    // In OAuth mode any non-empty bearer is forwarded — an OAuth access token
    // is not `wk_`-shaped, and the prefix test was only ever a shape check,
    // never verification. In static-bearer mode the original `wk_` filter
    // still applies. Either way the upstream API is what actually decides.
    const bearerAccepted = bearer !== null && (isOAuthMode(deps) || WK_BEARER_PATTERN.test(bearer));

    if (!bearerAccepted) {
      log(deps.logger, 'warn', 'remote.auth_rejected', { reason: bearer === null ? 'missing' : 'bad_prefix' });
      // The challenge is what makes OAuth discoverable: Claude reads
      // `resource_metadata` off this 401 to find the protected-resource
      // document, and from there the authorization server. Anthropic honours
      // it ONLY on a 401 — never on a 200 — so this response code and this
      // header have to travel together (see `bearerChallenge`).
      unauthorized(respond, deps);
      return;
    }

    const throttleHash = hashBearer(bearer);
    const throttleResult = checkThrottle(throttleHash, deps.now());
    if (!throttleResult.allowed) {
      log(deps.logger, 'warn', 'remote.throttled', { throttleKey: throttleHash });
      respond(
        429,
        { 'Content-Type': 'application/json', 'Retry-After': String(throttleResult.retryAfterSeconds) },
        JSON.stringify(jsonRpcError(-32005, 'Too many requests.'))
      );
      return;
    }

    // Refused on the declared size alone, before anything is read. A body
    // that lies about its length (or declares none) is still stopped by the
    // running total in `readRawBody`, which only starts after verification.
    const declaredLength = Number(normalizeHeaderValue(req.headers['content-length']) ?? '');
    if (Number.isFinite(declaredLength) && declaredLength > MAX_REQUEST_BODY_BYTES) {
      log(deps.logger, 'warn', 'remote.body_too_large', { limit: MAX_REQUEST_BODY_BYTES });
      respond(413, { 'Content-Type': 'application/json' }, JSON.stringify(jsonRpcError(-32600, 'Request body too large')));
      return;
    }

    const clientIp = clientIpOf(req, deps);
    const digest = digestBearer(bearer);
    const verification = await verifyBearer(bearer, digest, clientIp, deps);

    if (verification.kind === 'unauthorized') {
      log(deps.logger, 'warn', 'remote.auth_rejected', { reason: 'rejected_upstream' });
      unauthorized(respond, deps);
      return;
    }
    if (verification.kind === 'limited') {
      respond(
        429,
        { 'Content-Type': 'application/json', 'Retry-After': String(verification.retryAfterSeconds) },
        JSON.stringify(jsonRpcError(-32005, 'Too many requests.'))
      );
      return;
    }
    if (verification.kind === 'unavailable') {
      respond(
        503,
        { 'Content-Type': 'application/json', 'Retry-After': '10' },
        JSON.stringify(jsonRpcError(-32002, 'Workel is temporarily unavailable. Try again shortly.'))
      );
      return;
    }

    log(deps.logger, 'info', 'remote.dispatch', { throttleKey: throttleHash });
    await dispatch(req, respond, bearer, deps, verification.identity, digest, clientIp);
  };
}

export interface StartRemoteOptions {
  env?: NodeJS.ProcessEnv;
  fetch?: FetchLike;
  logger?: RemoteLogger;
  now?: () => number;
  allowedOrigins?: string[];
  port?: number;
  /** Overrides `WORKEL_OAUTH_RESOURCE_METADATA_URL`; see `RemoteHandlerDeps` for what setting it switches on. */
  protectedResourceMetadataUrl?: string;
}

const consoleLogger: RemoteLogger = {
  info: (message, meta) => console.error(message, meta ?? {}),
  warn: (message, meta) => console.error(message, meta ?? {}),
  error: (message, meta) => console.error(message, meta ?? {}),
};

/**
 * Binds `createRemoteHandler`'s pipeline to a real Node `http.Server`. This
 * is the only place in the file that reads `process.env` — and even here,
 * only through `config.ts`'s existing exported `loadConfig()`, never a new
 * `env.SOMETHING` read of this module's own invention.
 *
 * That constraint has one real, honestly-stated cost: `loadConfig` requires
 * `WORKEL_API_KEY` to be set (`config.ts`'s `resolveApiKey`), a requirement
 * that makes sense for the stdio entry (`index.ts`), which serves exactly
 * one configured key for its whole process lifetime, but does NOT describe
 * this transport at all — the remote server's bearer arrives fresh on
 * every request (`dispatch()` above) and `WORKEL_API_KEY`, if set, is never
 * read by any request this process handles. Reusing `loadConfig` here is
 * still the right call for `baseUrl`/`enableWrites` — this file must not
 * re-derive `config.ts`'s own validation (an `https://` scheme check, a
 * boolean-flag parse) a second, drifting time — but it means an operator
 * deploying this entry must still set an (unused-per-request)
 * `WORKEL_API_KEY` purely to satisfy that loader. `config.ts` is out of
 * scope for this change; a follow-up that gives it a remote-shaped loader
 * (or exports its currently-private `resolveBaseUrl`/`parseBooleanFlag`
 * helpers directly) is the honest fix, not a workaround added here.
 */
export function startRemote(opts: StartRemoteOptions = {}): http.Server {
  const env = opts.env ?? process.env;
  const config = loadConfig(env);

  const handler = createRemoteHandler({
    fetch: opts.fetch ?? fetch,
    logger: opts.logger ?? consoleLogger,
    allowedOrigins: opts.allowedOrigins ?? [],
    now: opts.now ?? (() => Date.now()),
    baseUrl: config.baseUrl,
    writesEnabled: config.enableWrites,
    // Read here rather than inside the request pipeline, matching how
    // `writesEnabled` is resolved once by the caller — the handler stays a
    // pure function of its deps and never touches `process.env` itself.
    // Unset leaves the server in its original static-bearer mode.
    protectedResourceMetadataUrl: opts.protectedResourceMetadataUrl ?? env.WORKEL_OAUTH_RESOURCE_METADATA_URL,
  });

  const server = http.createServer((req, res) => {
    void handler(req as unknown as RemoteRequest, res as unknown as RemoteResponse);
  });

  server.listen(opts.port ?? DEFAULT_REMOTE_PORT);
  return server;
}

// Same idiom `index.ts` uses for the stdio entry: guarded so importing this
// module (every test in `remote.test.ts` does exactly that) never opens a
// real socket — only running this file directly (`node dist/remote.js`) does.
//
// The `typeof module` probe is what lets `worker.ts` import this file on
// Cloudflare Workers. There is no CommonJS wrapper there, so a bare
// `require.main === module` throws ReferenceError at MODULE LOAD and the
// Worker never boots — it fails before serving a single request, which is a
// confusing way to discover a missing shim. `typeof` on an undeclared
// identifier is safe and yields 'undefined'.
if (typeof module !== 'undefined' && typeof require !== 'undefined' && require.main === module) {
  startRemote({ env: process.env, fetch, allowedOrigins: [] });
}
