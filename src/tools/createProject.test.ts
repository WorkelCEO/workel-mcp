import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createWorkelApiClient, WorkelApiError, type FetchLike, type SleepLike } from '../api/client';
import { buildServer, type ServerCaps } from '../server';
import { workelAddProjectColumn, workelCreateProject } from './createProject';

const BASE_URL = 'https://api.test/api/public/v1';

/** A single-resource response in the `{data: ...}` envelope a Laravel API Resource emits. */
function itemResponse(status: number, record: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ data: record }), { status, headers });
}

function errorResponse(status: number, code: string, param?: string): Response {
  return new Response(JSON.stringify({ error: { type: 'invalid_request_error', code, message: 'hidden', param } }), { status });
}

function makeClient(fetchMock: jest.Mock) {
  return createWorkelApiClient({
    baseUrl: BASE_URL,
    apiKey: 'wk_test_key',
    fetch: fetchMock as unknown as FetchLike,
    sleep: jest.fn() as unknown as SleepLike,
  });
}

function lastRequest(fetchMock: jest.Mock): { url: URL; init: RequestInit; body: Record<string, unknown> } {
  const calls = fetchMock.mock.calls as [string, RequestInit][];
  const [url, init] = calls[calls.length - 1];
  return { url: new URL(url), init, body: JSON.parse(init.body as string) };
}

function parseArgs(descriptor: { inputSchema: Record<string, z.ZodTypeAny> }, raw: Record<string, unknown>) {
  return z.object(descriptor.inputSchema).parse(raw);
}

function registeredToolNames(server: McpServer): string[] {
  return Object.keys((server as unknown as { _registeredTools: Record<string, unknown> })._registeredTools);
}

const PROJECT = { id: 'p_1', name: 'Launch', description: 'Q3 launch', created_at: null, updated_at: null };
const COLUMN = { id: 'c_9', name: 'Review', is_done: false, order: 4 };

describe('workel_create_project', () => {
  it('POSTs /projects with the name and description, and returns the project', async () => {
    const fetchMock = jest.fn().mockResolvedValue(itemResponse(201, PROJECT));
    const descriptor = workelCreateProject(makeClient(fetchMock));

    const result = await descriptor.handler(parseArgs(descriptor, { name: 'Launch', description: 'Q3 launch' }));

    const { url, init, body } = lastRequest(fetchMock);
    expect(init.method).toBe('POST');
    expect(url.pathname).toBe('/api/public/v1/projects');
    expect(body).toEqual({ name: 'Launch', description: 'Q3 launch' });
    expect(JSON.parse(result.content[0].text)).toEqual({ ...PROJECT, replayed: false });
  });

  it('leaves description off the wire when it is not given, and trims the name', async () => {
    const fetchMock = jest.fn().mockResolvedValue(itemResponse(201, { ...PROJECT, description: null }));
    const descriptor = workelCreateProject(makeClient(fetchMock));

    await descriptor.handler(parseArgs(descriptor, { name: '  Launch  ' }));

    expect(lastRequest(fetchMock).body).toEqual({ name: 'Launch' });
  });

  it.each([
    ['an empty name', { name: '   ' }],
    ['a name over 255 characters', { name: 'n'.repeat(256) }],
    ['a description over 500 characters', { name: 'Launch', description: 'd'.repeat(501) }],
  ])('rejects %s at the schema', (_label, raw) => {
    const descriptor = workelCreateProject(makeClient(jest.fn()));

    expect(z.object(descriptor.inputSchema).safeParse(raw).success).toBe(false);
  });

  it('sends the idempotency key and reports a replay', async () => {
    const fetchMock = jest.fn().mockResolvedValue(itemResponse(201, PROJECT, { 'Idempotent-Replay': 'true' }));
    const descriptor = workelCreateProject(makeClient(fetchMock));

    const result = await descriptor.handler(parseArgs(descriptor, { name: 'Launch', idempotency_key: 'retry-1' }));

    expect((lastRequest(fetchMock).init.headers as Record<string, string>)['Idempotency-Key']).toBe('retry-1');
    expect(JSON.parse(result.content[0].text).replayed).toBe(true);
  });

  it.each([
    [403, 'project_limit_reached'],
    [403, 'subscription_required'],
    [403, 'forbidden'],
  ])('surfaces a %i %s refusal as a mapped error, never the server text', async (status, code) => {
    const fetchMock = jest.fn().mockResolvedValue(errorResponse(status, code));
    const descriptor = workelCreateProject(makeClient(fetchMock));

    const failure = await descriptor.handler(parseArgs(descriptor, { name: 'Launch' })).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(WorkelApiError);
    expect((failure as WorkelApiError).code).toBe(code);
    expect((failure as WorkelApiError).message).not.toContain('hidden');
  });

  it('names the field when the name is already taken', async () => {
    const fetchMock = jest.fn().mockResolvedValue(errorResponse(422, 'validation_error', 'name'));
    const descriptor = workelCreateProject(makeClient(fetchMock));

    const failure = await descriptor.handler(parseArgs(descriptor, { name: 'Launch' })).catch((error: unknown) => error);

    expect((failure as WorkelApiError).message).toContain('name');
  });

  it('is a write, never destructive, never read-only', () => {
    const descriptor = workelCreateProject(makeClient(jest.fn()));

    expect(descriptor.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
  });
});

describe('workel_add_project_column', () => {
  it('POSTs /projects/{id}/cards with the name, and returns the column with its project', async () => {
    const fetchMock = jest.fn().mockResolvedValue(itemResponse(201, COLUMN));
    const descriptor = workelAddProjectColumn(makeClient(fetchMock));

    const result = await descriptor.handler(parseArgs(descriptor, { project_id: 'p_1', name: 'Review' }));

    const { url, init, body } = lastRequest(fetchMock);
    expect(init.method).toBe('POST');
    expect(url.pathname).toBe('/api/public/v1/projects/p_1/cards');
    expect(body).toEqual({ name: 'Review' });
    expect(JSON.parse(result.content[0].text)).toEqual({ ...COLUMN, project_id: 'p_1', replayed: false });
  });

  it('encodes the project id into the path, so an id cannot reach another route', async () => {
    const fetchMock = jest.fn().mockResolvedValue(itemResponse(201, COLUMN));
    const descriptor = workelAddProjectColumn(makeClient(fetchMock));

    await descriptor.handler(parseArgs(descriptor, { project_id: '../tasks?x=1', name: 'Review' }));

    expect(lastRequest(fetchMock).url.pathname).toBe('/api/public/v1/projects/..%2Ftasks%3Fx%3D1/cards');
  });

  it('surfaces a project this key cannot see as not found', async () => {
    const fetchMock = jest.fn().mockResolvedValue(errorResponse(404, 'not_found'));
    const descriptor = workelAddProjectColumn(makeClient(fetchMock));

    const failure = await descriptor.handler(parseArgs(descriptor, { project_id: 'p_private', name: 'Review' })).catch((error: unknown) => error);

    expect((failure as WorkelApiError).code).toBe('not_found');
  });
});

describe('both project writes are gated on write:projects', () => {
  const tools = [workelCreateProject, workelAddProjectColumn];

  it('register when the caller holds write:projects', () => {
    const caps: ServerCaps = { scopes: ['write:projects'] };

    expect(registeredToolNames(buildServer(makeClient(jest.fn()), caps, tools))).toEqual([
      'workel_create_project',
      'workel_add_project_column',
    ]);
  });

  it('do not register on read:projects or write:tasks alone', () => {
    const caps: ServerCaps = { scopes: ['read:projects', 'write:tasks'] };

    expect(registeredToolNames(buildServer(makeClient(jest.fn()), caps, tools))).toEqual([]);
  });
});
