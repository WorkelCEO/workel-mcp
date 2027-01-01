import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { z } from 'zod';
import { WorkelApiError, type WorkelApiClient } from './api/client';
import { buildServer } from './server';

const any = z.object({}).passthrough();
const SECRET = 'whsec_' + 'A'.repeat(32);

/** The first answer a server gives, before the SDK's client drops the capabilities it does not know. */
let hello: any;

async function connect(scopes: string[], reply: jest.Mock) {
  const api = { get: reply, post: reply } as unknown as WorkelApiClient;
  const server = buildServer(api, { scopes });
  const client = new Client({ name: 'test', version: '0' });
  const [ours, theirs] = InMemoryTransport.createLinkedPair();
  hello = undefined;
  const send = ours.send.bind(ours);
  ours.send = (message, options) => { hello ??= message; return send(message, options); };
  await Promise.all([server.connect(ours), client.connect(theirs)]);
  return client;
}
const send = (client: Client, method: string, params: Record<string, unknown> = {}) => client.request({ method, params } as never, any);
const watch = { name: 'form.answered', arguments: { form_id: 'f' }, delivery: { mode: 'webhook', url: 'https://app.example/hook', secret: SECRET } };

it('offers events only to a connection that may use them', async () => {
  const off = await connect(['read:tasks'], jest.fn());
  expect(hello.result.capabilities).not.toHaveProperty('events');
  await expect(send(off, 'events/list')).rejects.toMatchObject({ code: -32601 });
  await connect(['read:alerts'], jest.fn());
  expect(hello.result.capabilities).toMatchObject({ events: {}, extensions: { 'io.modelcontextprotocol/events': {} } });
});

it('lists what can be watched, with what each takes', async () => {
  const client = await connect(['read:alerts'], jest.fn(async () => ({
    data: { data: [{ name: 'form.answered', description: 'Someone answers a form.', argument: 'form_id', argument_required: true },
      { name: 'call.recorded', description: 'A recording is ready.', argument: null, argument_required: false }] },
  })));
  const { events } = await send(client, 'events/list') as { events: any[] };
  expect(events[0]).toMatchObject({ delivery: ['webhook'], inputSchema: { required: ['form_id'] }, payloadSchema: { properties: { response: {} } } });
  expect(events[1].inputSchema).toEqual({ type: 'object', properties: {}, additionalProperties: false });
});

it('subscribes, and never gives the secret back', async () => {
  const reply = jest.fn(async () => ({ data: { data: { id: 'sub_1', event: 'form.answered', arguments: {}, expires_at: '2027-01-06T00:00:00Z' } } }));
  const client = await connect(['read:alerts'], reply);
  const result = await send(client, 'events/subscribe', { ...watch, cursor: null, ttlMs: 90_500 });
  expect(result).toEqual({ resultType: 'complete', id: 'sub_1', refreshBefore: '2027-01-06T00:00:00Z', cursor: null, truncated: false });
  expect(reply).toHaveBeenCalledWith('/alerts', { event: 'form.answered', arguments: { form_id: 'f' }, url: 'https://app.example/hook', secret: SECRET, ttl_seconds: 91 });
});

it('stops', async () => {
  const reply = jest.fn(async () => ({ data: { data: { stopped: true } } }));
  const client = await connect(['read:alerts'], reply);
  expect(await send(client, 'events/unsubscribe', watch)).toEqual({ resultType: 'complete' });
  expect(reply).toHaveBeenCalledWith('/alerts/unsubscribe', { event: 'form.answered', arguments: { form_id: 'f' }, url: 'https://app.example/hook' });
});

it.each([
  ['callback_failed', 422, 'challenge_failed', -32015, { reason: 'challenge_failed' }],
  ['validation_error', 422, 'arguments', -32602, undefined],
  ['resource_missing', 404, null, -32023, undefined],
  ['insufficient_scope', 403, null, -32024, undefined],
  ['limit_reached', 409, null, -32025, undefined],
])('answers %s with the code the extension has for it', async (code, status, param, expected, data) => {
  const client = await connect(['read:alerts'], jest.fn(async () => {
    throw new WorkelApiError({ message: 'No.', code, status, param, terminal: true, requestId: null });
  }));
  await expect(send(client, 'events/subscribe', watch)).rejects.toMatchObject({ code: expected, ...(data ? { data } : {}) });
});

it('refuses a way of delivery it does not have', async () => {
  const client = await connect(['read:alerts'], jest.fn());
  await expect(send(client, 'events/subscribe', { ...watch, delivery: { ...watch.delivery, mode: 'push' } })).rejects.toMatchObject({ code: -32026 });
});
