/**
 * The Cloudflare Workers entry — a third transport shell around the SAME
 * `createRemoteHandler` the Node server uses (`./remote.ts`). This module
 * adapts Fetch's `Request`/`Response` to the small Node-shaped request/response
 * interfaces that handler expects, and does nothing else: no auth decisions, no
 * routing, no tool logic. Everything security-relevant stays in one place.
 *
 * Why Workers rather than a container: the frontend already deploys here, so
 * `mcp.workel.com` is a DNS record and a route on infrastructure that exists,
 * instead of a new App Service, a container registry push, and a Terraform
 * apply. The handler is transport-agnostic by design, which is what makes this
 * a ~100-line adapter rather than a port.
 *
 * Config comes from `env` bindings, never `process.env` — Workers has no
 * process. The names match the container's variables exactly so one runbook
 * covers both.
 *
 * One honest difference from the Node deployment: `remote.ts`'s front throttle
 * is a module-level Map, which on Workers is per-ISOLATE rather than
 * per-process. Isolates are many and short-lived, so that ceiling is softer
 * here. It is defense-in-depth either way — the authoritative per-key and
 * per-workspace limits live on the Public API and are reported live by
 * `/me`, so no amount of edge concurrency bypasses them. If this front
 * throttle ever needs to be authoritative, that is a Durable Object or the
 * Workers Rate Limiting API, not a bigger Map.
 */

import { createRemoteHandler, type RemoteRequest, type RemoteResponse } from './remote';

export interface WorkerEnv {
  /** Public API v1 base URL. The PUBLIC surface only — never internal, never the database. */
  WORKEL_API_BASE_URL?: string;
  /** Presence switches on OAuth mode; see RemoteHandlerDeps.protectedResourceMetadataUrl. */
  WORKEL_OAUTH_RESOURCE_METADATA_URL?: string;
  /** Comma-separated. Empty means: refuse any PRESENT Origin, still allow an absent one. */
  WORKEL_ALLOWED_ORIGINS?: string;
  /** "true" enables the write tools. Read-only by default, matching the stdio server. */
  WORKEL_ENABLE_WRITES?: string;
  /**
   * A SECRET (`wrangler secret put WORKEL_EDGE_SECRET`), never a plain var.
   * The same value as the API's `MCP_CONNECTOR_EDGE_SECRET`. Optional: without
   * it the caller's address is simply not forwarded. See
   * RemoteHandlerDeps.edgeSecret.
   */
  WORKEL_EDGE_SECRET?: string;
}

/**
 * Adapt a Fetch `Request` to the handler's request shape.
 *
 * The body is NOT read here. It is handed over as a lazy stream, so the
 * handler decides when (and whether) to read it: after the bearer has been
 * verified, and never past `MAX_REQUEST_BODY_BYTES`. Reading it up front, as
 * this adapter used to, buffered whatever an unauthenticated caller sent
 * before any check had run (MCP audit 2026-12-14).
 */
function toRemoteRequest(request: Request): RemoteRequest {
  const headers: Record<string, string> = {};
  request.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });

  return {
    method: request.method,
    headers,
    url: new URL(request.url).pathname,
    async *[Symbol.asyncIterator]() {
      if (request.body === null) return;
      const reader = request.body.getReader();
      let finished = false;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) {
            finished = true;
            return;
          }
          if (value.byteLength > 0) yield Buffer.from(value);
        }
      } finally {
        // The handler stopped early (the size cap): drop the rest unread.
        if (!finished) await reader.cancel().catch(() => undefined);
      }
    },
  };
}

/**
 * Collect what the handler writes into a real `Response`.
 *
 * The handler calls writeHead/end exactly once per request (it guards on a
 * `responded` flag), so a promise resolved by `end` is a faithful translation
 * rather than a race.
 */
function createCollector(): { res: RemoteResponse; response: Promise<Response> } {
  let resolve!: (r: Response) => void;
  const response = new Promise<Response>((r) => {
    resolve = r;
  });

  let status = 500;
  let headers: Record<string, string> = {};

  const res: RemoteResponse = {
    writeHead(s, h) {
      status = s;
      headers = h ?? {};
    },
    end(chunk) {
      resolve(new Response(chunk ?? null, { status, headers }));
    },
  };

  return { res, response };
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const handler = createRemoteHandler({
      // A wrapper, not the bare global: Workers' fetch throws "Illegal
      // invocation" when called with any `this` but the global, and nothing
      // downstream should have to remember never to call it as a method.
      fetch: (input, init) => fetch(input, init),
      logger: {
        // console in Workers goes to the observability log stream. Kept to the
        // same three levels the Node logger uses so log shape does not depend
        // on where the server happens to run.
        info: (message, meta) => console.log(message, meta ?? {}),
        warn: (message, meta) => console.warn(message, meta ?? {}),
        error: (message, meta) => console.error(message, meta ?? {}),
      },
      now: () => Date.now(),
      baseUrl: env.WORKEL_API_BASE_URL ?? 'https://api.workel.com/api/public/v1',
      writesEnabled: env.WORKEL_ENABLE_WRITES === 'true',
      protectedResourceMetadataUrl: env.WORKEL_OAUTH_RESOURCE_METADATA_URL,
      // Cloudflare sets this header itself and overwrites anything the caller
      // sent, so on Workers it is the caller's real address.
      clientIpHeader: 'cf-connecting-ip',
      edgeSecret: env.WORKEL_EDGE_SECRET,
      allowedOrigins: (env.WORKEL_ALLOWED_ORIGINS ?? '')
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean),
    });

    const { res, response } = createCollector();
    await handler(toRemoteRequest(request), res);

    return response;
  },
};
