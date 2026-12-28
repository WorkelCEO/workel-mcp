/**
 * The workspace additions of 2026-12-16: docs, project chat, project files,
 * the activity feed and search. Each test drives the real client over a
 * mocked fetch, so the URL, method and body asserted here are what would go
 * on the wire.
 */

import { z } from 'zod';
import { createWorkelApiClient, type FetchLike, type SleepLike } from '../api/client';
import { DOC_TEXT_CAP, workelCreateDoc, workelGetDoc, workelListDocs, workelUpdateDoc } from './workel_docs';
import { workelListChatMessages, workelListChats, workelPostChatMessage, workelSendDirectMessage } from './workel_chat';
import { FILE_TEXT_CAP, workelGetFile, workelListFiles, workelUploadFile } from './workel_files';
import { SEARCH_SCOPES, workelListActivity, workelSearch } from './workel_activity_search';
import { toolPermitted, type ToolDescriptor } from './defineTool';
import { TRUNCATION_MARKER } from '../output';

const BASE_URL = 'https://api.test/api/public/v1';

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers });
}

function makeClient(fetchMock: jest.Mock) {
  return createWorkelApiClient({
    baseUrl: BASE_URL,
    apiKey: 'wk_test_key',
    fetch: fetchMock as unknown as FetchLike,
    sleep: jest.fn() as unknown as SleepLike,
  });
}

function requests(fetchMock: jest.Mock): { url: URL; init: RequestInit }[] {
  return (fetchMock.mock.calls as [string, RequestInit][]).map(([url, init]) => ({ url: new URL(url), init }));
}

function lastRequest(fetchMock: jest.Mock): { url: URL; init: RequestInit } {
  const all = requests(fetchMock);
  expect(all.length).toBeGreaterThan(0);
  return all[all.length - 1];
}

function sentBody(fetchMock: jest.Mock): Record<string, unknown> {
  return JSON.parse(lastRequest(fetchMock).init.body as string);
}

function header(init: RequestInit, name: string): string | undefined {
  return (init.headers as Record<string, string>)[name];
}

/** Runs a tool the way the server does: arguments through its own schema first. */
async function call(descriptor: ToolDescriptor, args: Record<string, unknown>) {
  const parsed = z.object(descriptor.inputSchema).parse(args);
  return descriptor.handler(parsed);
}

function parses(descriptor: ToolDescriptor, args: Record<string, unknown>): boolean {
  return z.object(descriptor.inputSchema).safeParse(args).success;
}

function structured(result: { structuredContent?: unknown }): Record<string, any> {
  return result.structuredContent as Record<string, any>;
}

function page(rows: unknown[], nextCursor: string | null = null): unknown {
  return { data: rows, meta: { next_cursor: nextCursor } };
}

function wireDoc(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'd_1',
    name: 'Launch plan',
    description: null,
    project_id: 'p_1',
    created_by: 'u_1',
    url: 'https://app.workel.com/p/p_1/website/pages/d_1',
    created_at: '2026-12-01T10:00:00Z',
    updated_at: '2026-12-02T10:00:00Z',
    ...overrides,
  };
}

function wireMessage(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'm_1',
    chat_id: 'c_1',
    author: { id: 'u_1', name: 'Ada' },
    text: 'Shipping on Friday',
    attachments: [],
    reply_to_message_id: null,
    thread_root_id: null,
    edited: false,
    created_at: '2026-12-10T09:00:00Z',
    ...overrides,
  };
}

function wireFile(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'f_1',
    name: 'contract.pdf',
    type: 'application/pdf',
    size: 1234,
    project_id: 'p_1',
    folder_id: 'fo_1',
    url: 'https://files.test/contract.pdf',
    uploaded_by: { id: 'u_1', name: 'Ada' },
    created_at: '2026-12-01T10:00:00Z',
    updated_at: '2026-12-01T10:00:00Z',
    ...overrides,
  };
}

// ─── Docs ────────────────────────────────────────────────────────────────

describe('workel_list_docs', () => {
  it('sends project_id and the words as q, and returns rows with a cursor', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, page([wireDoc()], 'next')));
    const result = await call(workelListDocs(makeClient(fetchMock)), { project_id: 'p_1', query: 'launch' });

    const { url, init } = lastRequest(fetchMock);
    expect(init.method ?? 'GET').toBe('GET');
    expect(url.pathname).toBe('/api/public/v1/docs');
    expect(url.searchParams.get('project_id')).toBe('p_1');
    expect(url.searchParams.get('q')).toBe('launch');
    expect(url.searchParams.get('query')).toBeNull();
    expect(url.searchParams.get('limit')).toBe('25');

    const out = structured(result);
    expect(out.next_cursor).toBe('next');
    expect(out.items).toHaveLength(1);
    expect(out.items[0]).toMatchObject({ id: 'd_1', name: 'Launch plan', url: expect.stringContaining('/pages/d_1') });
    // A list row has no body, and does not pretend to.
    expect(out.items[0]).not.toHaveProperty('text');
    expect(out.items[0]).not.toHaveProperty('text_truncated');
  });

  it('declares read:docs and is a read tool', () => {
    const tool = workelListDocs(makeClient(jest.fn()));
    expect(tool.scope).toBe('read:docs');
    expect(tool.annotations?.readOnlyHint).toBe(true);
  });
});

describe('workel_get_doc', () => {
  it('reads one doc with its text', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, { data: wireDoc({ text: '# Launch\n\nFriday.' }) }));
    const result = await call(workelGetDoc(makeClient(fetchMock)), { id: 'd 1/x' });

    expect(lastRequest(fetchMock).url.pathname).toBe('/api/public/v1/docs/d%201%2Fx');
    const out = structured(result);
    expect(out.text).toBe('# Launch\n\nFriday.');
    expect(out.text_truncated).toBe(false);
  });

  it('cuts a very long body and says so', async () => {
    const long = 'a'.repeat(DOC_TEXT_CAP + 500);
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, { data: wireDoc({ text: long }) }));
    const out = structured(await call(workelGetDoc(makeClient(fetchMock)), { id: 'd_1' }));

    expect(out.text_truncated).toBe(true);
    expect(out.text.length).toBe(DOC_TEXT_CAP + TRUNCATION_MARKER.length);
    expect(out.text.endsWith(TRUNCATION_MARKER)).toBe(true);
  });

  it('surfaces a 404 as an error, not as an empty doc', async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      jsonResponse(404, { error: { type: 'not_found', code: 'not_found', message: 'Not found.' } })
    );
    await expect(call(workelGetDoc(makeClient(fetchMock)), { id: 'nope' })).rejects.toThrow();
  });
});

describe('workel_create_doc', () => {
  it('posts name, text and project_id, and returns the doc with replayed: false', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(201, { data: wireDoc({ text: '# Notes' }) }));
    const result = await call(workelCreateDoc(makeClient(fetchMock)), {
      name: 'Launch plan',
      text: '# Notes',
      project_id: 'p_1',
      idempotency_key: 'key-1',
    });

    const { url, init } = lastRequest(fetchMock);
    expect(init.method).toBe('POST');
    expect(url.pathname).toBe('/api/public/v1/docs');
    expect(sentBody(fetchMock)).toEqual({ name: 'Launch plan', text: '# Notes', project_id: 'p_1' });
    expect(header(init, 'Idempotency-Key')).toBe('key-1');

    const out = structured(result);
    expect(out.id).toBe('d_1');
    expect(out.replayed).toBe(false);
  });

  it('sends only the name when nothing else is given (a workspace doc, empty)', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(201, { data: wireDoc({ project_id: null, text: '' }) }));
    await call(workelCreateDoc(makeClient(fetchMock)), { name: 'Ideas' });

    expect(sentBody(fetchMock)).toEqual({ name: 'Ideas' });
  });

  it('reports a replayed create', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValue(jsonResponse(201, { data: wireDoc() }, { 'Idempotent-Replay': 'true' }));
    const out = structured(await call(workelCreateDoc(makeClient(fetchMock)), { name: 'Launch plan', idempotency_key: 'k' }));

    expect(out.replayed).toBe(true);
  });

  it('refuses an empty name and an oversized body before any request', () => {
    const tool = workelCreateDoc(makeClient(jest.fn()));
    expect(parses(tool, { name: '' })).toBe(false);
    expect(parses(tool, { name: 'x', text: 'a'.repeat(100001) })).toBe(false);
    expect(parses(tool, { name: 'x', text: 'a'.repeat(100000) })).toBe(true);
  });

  it('declares write:docs, is not read-only, and points at the tool that changes one', () => {
    const tool = workelCreateDoc(makeClient(jest.fn()));
    expect(tool.scope).toBe('write:docs');
    expect(tool.annotations?.readOnlyHint).toBe(false);
    expect(tool.description).toContain('workel_update_doc');
  });
});

describe('workel_update_doc', () => {
  it('patches the doc with the edits as given, spaces included, and returns its new text', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, { data: wireDoc({ text: 'We ship in April.' }) }));
    const edits = [{ find: 'March', replace: 'April' }, { find: ' very', replace: '' }];
    const result = await call(workelUpdateDoc(makeClient(fetchMock)), { id: 'd/1', edits, add: '## Next', add_after: 'Goals' });

    const { url, init } = lastRequest(fetchMock);
    expect(init.method).toBe('PATCH');
    expect(url.pathname).toBe('/api/public/v1/docs/d%2F1');
    expect(sentBody(fetchMock)).toEqual({ edits, add: '## Next', add_after: 'Goals' });
    expect(structured(result).text).toBe('We ship in April.');
  });

  it('asks for something to change before any request', async () => {
    const fetchMock = jest.fn();
    for (const args of [{ id: 'd_1' }, { id: 'd_1', edits: [], add: '  ', add_after: 'Goals' }]) {
      expect((await call(workelUpdateDoc(makeClient(fetchMock)), args)).isError).toBe(true);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('says which edit was refused and what to do about it', async () => {
    const error = { type: 'invalid_request_error', code: 'text_not_unique', message: 'x', param: 'edits.1.find' };
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(422, { error }));
    const attempt = call(workelUpdateDoc(makeClient(fetchMock)), { id: 'd_1', edits: [{ find: 'a', replace: 'b' }] });
    await expect(attempt).rejects.toThrow(/more than once[\s\S]*edits\.1\.find/);
  });

  it('has a scope of its own, and is marked as able to remove what others wrote', () => {
    const tool = workelUpdateDoc(makeClient(jest.fn()));
    expect(tool.scope).toBe('write:doc_edits');
    expect(tool.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: false });
  });
});

// ─── Chat ────────────────────────────────────────────────────────────────

describe('workel_list_chats', () => {
  it('lists project chats, narrowed by project', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValue(jsonResponse(200, page([{ id: 'c_1', name: 'Website', project_id: 'p_1', updated_at: null }])));
    const out = structured(await call(workelListChats(makeClient(fetchMock)), { project_id: 'p_1' }));

    const { url } = lastRequest(fetchMock);
    expect(url.pathname).toBe('/api/public/v1/chats');
    expect(url.searchParams.get('project_id')).toBe('p_1');
    expect(out.items).toEqual([{ id: 'c_1', name: 'Website', project_id: 'p_1', updated_at: null }]);
  });

  it('says that direct messages are not available, so their absence is not read as a fault', () => {
    for (const factory of [workelListChats, workelListChatMessages, workelPostChatMessage]) {
      expect(factory(makeClient(jest.fn())).description).toContain('direct messages');
    }
  });
});

describe('workel_list_chat_messages', () => {
  it('reads a chat with since and until, and keeps the message text', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, page([wireMessage()], 'older')));
    const result = await call(workelListChatMessages(makeClient(fetchMock)), {
      chat_id: 'c_1',
      since: '2026-12-10',
      until: '2026-12-11T00:00:00Z',
      limit: 50,
    });

    const { url } = lastRequest(fetchMock);
    expect(url.pathname).toBe('/api/public/v1/chats/c_1/messages');
    expect(url.searchParams.get('since')).toBe('2026-12-10');
    expect(url.searchParams.get('until')).toBe('2026-12-11T00:00:00Z');
    expect(url.searchParams.get('limit')).toBe('50');

    const out = structured(result);
    expect(out.next_cursor).toBe('older');
    // The text IS the point of this tool: it must not be dropped as "long text".
    expect(out.items[0].text).toBe('Shipping on Friday');
    expect(out.items[0].author).toEqual({ id: 'u_1', name: 'Ada' });
  });

  it('bounds one very long message', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, page([wireMessage({ text: 'x'.repeat(9000) })])));
    const out = structured(await call(workelListChatMessages(makeClient(fetchMock)), { chat_id: 'c_1' }));

    expect(out.items[0].text.endsWith(TRUNCATION_MARKER)).toBe(true);
  });

  it('refuses a date that is not a date before any request', () => {
    const tool = workelListChatMessages(makeClient(jest.fn()));
    expect(parses(tool, { chat_id: 'c_1', since: 'yesterday' })).toBe(false);
    expect(parses(tool, { since: '2026-12-10' })).toBe(false);
  });
});

describe('workel_send_direct_message', () => {
  it('sends the text to one person and says who that was', async () => {
    const recipient = { id: 'u_2', name: 'Sam' };
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(201, { data: wireMessage({ text: 'On it' }), meta: { recipient } }));
    const result = await call(workelSendDirectMessage(makeClient(fetchMock)), { user_id: 'u_2', text: 'On it', idempotency_key: 'k' });

    const { url, init } = lastRequest(fetchMock);
    expect(url.pathname).toBe('/api/public/v1/direct-messages');
    expect(header(init, 'Idempotency-Key')).toBe('k');
    expect(sentBody(fetchMock)).toEqual({ user_id: 'u_2', text: 'On it' });
    expect(structured(result)).toMatchObject({ text: 'On it', recipient, replayed: false });
  });

  it('refuses blank text before any request, and asks for a yes first', async () => {
    const fetchMock = jest.fn();
    const tool = workelSendDirectMessage(makeClient(fetchMock));
    expect((await call(tool, { user_id: 'u_2', text: '  ' })).isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(tool.description).toContain('clear yes');
    expect(tool.annotations?.destructiveHint).toBe(true);
  });
});

describe('workel_post_chat_message', () => {
  it('posts the text and nothing else', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(201, { data: wireMessage({ text: 'On it' }) }));
    const result = await call(workelPostChatMessage(makeClient(fetchMock)), {
      chat_id: 'c_1',
      text: 'On it',
      idempotency_key: 'k-9',
    });

    const { url, init } = lastRequest(fetchMock);
    expect(init.method).toBe('POST');
    expect(url.pathname).toBe('/api/public/v1/chats/c_1/messages');
    expect(sentBody(fetchMock)).toEqual({ text: 'On it' });
    expect(header(init, 'Idempotency-Key')).toBe('k-9');
    expect(structured(result)).toMatchObject({ id: 'm_1', text: 'On it', replayed: false });
  });

  it('refuses blank text without calling the API', async () => {
    const fetchMock = jest.fn();
    const result = await call(workelPostChatMessage(makeClient(fetchMock)), { chat_id: 'c_1', text: '   \n ' });

    expect(result.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses text over the limit before any request', () => {
    const tool = workelPostChatMessage(makeClient(jest.fn()));
    expect(parses(tool, { chat_id: 'c_1', text: 'a'.repeat(4001) })).toBe(false);
    expect(parses(tool, { chat_id: 'c_1', text: 'a'.repeat(4000) })).toBe(true);
    expect(parses(tool, { chat_id: 'c_1', text: '' })).toBe(false);
  });

  it('declares write:chat, asks clients to confirm, and tells the model who it speaks as', () => {
    const tool = workelPostChatMessage(makeClient(jest.fn()));
    expect(tool.scope).toBe('write:chat');
    expect(tool.annotations?.readOnlyHint).toBe(false);
    expect(tool.annotations?.destructiveHint).toBe(true);
    expect(tool.description).toContain('get a clear yes');
    // The way to confirm is the conversation, never a parameter the model can set itself.
    expect(Object.keys(tool.inputSchema)).toEqual(['chat_id', 'text', 'idempotency_key']);
  });
});

// ─── Files ───────────────────────────────────────────────────────────────

describe('workel_list_files', () => {
  it('sends the filters, with the words as q', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, page([wireFile()])));
    const out = structured(
      await call(workelListFiles(makeClient(fetchMock)), { project_id: 'p_1', folder_id: 'fo_1', query: 'contract' })
    );

    const { url } = lastRequest(fetchMock);
    expect(url.pathname).toBe('/api/public/v1/files');
    expect(url.searchParams.get('project_id')).toBe('p_1');
    expect(url.searchParams.get('folder_id')).toBe('fo_1');
    expect(url.searchParams.get('q')).toBe('contract');
    expect(out.items[0]).toMatchObject({ id: 'f_1', name: 'contract.pdf', url: 'https://files.test/contract.pdf' });
  });
});

describe('workel_get_file', () => {
  it('returns the details and the words inside, from two requests', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(200, { data: wireFile() }))
      .mockResolvedValueOnce(
        jsonResponse(200, { data: { id: 'f_1', name: 'contract.pdf', readable: true, text: 'Term: 12 months', truncated: false } })
      );
    const out = structured(await call(workelGetFile(makeClient(fetchMock)), { id: 'f_1' }));

    expect(requests(fetchMock).map((r) => r.url.pathname)).toEqual([
      '/api/public/v1/files/f_1',
      '/api/public/v1/files/f_1/text',
    ]);
    expect(out).toMatchObject({
      id: 'f_1',
      url: 'https://files.test/contract.pdf',
      readable: true,
      text: 'Term: 12 months',
      text_truncated: false,
    });
  });

  it('reports a file whose words cannot be read, rather than an empty string', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(200, { data: wireFile({ name: 'logo.png', type: 'image/png' }) }))
      .mockResolvedValueOnce(jsonResponse(200, { data: { id: 'f_1', name: 'logo.png', readable: false, text: null, truncated: false } }));
    const out = structured(await call(workelGetFile(makeClient(fetchMock)), { id: 'f_1' }));

    expect(out.readable).toBe(false);
    expect(out.text).toBeNull();
    expect(out.text_truncated).toBe(false);
  });

  it('skips the second request with include_text: false', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, { data: wireFile() }));
    const out = structured(await call(workelGetFile(makeClient(fetchMock)), { id: 'f_1', include_text: false }));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(out).not.toHaveProperty('text');
  });

  it('says so when the text was cut, by the API or here', async () => {
    const cutByApi = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(200, { data: wireFile() }))
      .mockResolvedValueOnce(jsonResponse(200, { data: { id: 'f_1', name: 'a', readable: true, text: 'short', truncated: true } }));
    expect(structured(await call(workelGetFile(makeClient(cutByApi)), { id: 'f_1' })).text_truncated).toBe(true);

    const cutHere = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(200, { data: wireFile() }))
      .mockResolvedValueOnce(
        jsonResponse(200, { data: { id: 'f_1', name: 'a', readable: true, text: 'b'.repeat(FILE_TEXT_CAP + 1), truncated: false } })
      );
    const out = structured(await call(workelGetFile(makeClient(cutHere)), { id: 'f_1' }));
    expect(out.text_truncated).toBe(true);
    expect(out.text.endsWith(TRUNCATION_MARKER)).toBe(true);
  });
});

describe('workel_upload_file', () => {
  function sentForm(fetchMock: jest.Mock): FormData {
    const { init } = lastRequest(fetchMock);
    expect(init.body).toBeInstanceOf(FormData);
    return init.body as FormData;
  }

  it('sends the file and its project as one multipart form', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(201, { data: wireFile({ name: 'report.md' }) }));
    const result = await call(workelUploadFile(makeClient(fetchMock)), {
      project_id: 'p_1',
      filename: 'report.md',
      content: '# Report',
      folder_id: 'fo_1',
      idempotency_key: 'up-1',
    });

    const { url, init } = lastRequest(fetchMock);
    expect(init.method).toBe('POST');
    expect(url.pathname).toBe('/api/public/v1/files');
    expect(header(init, 'Idempotency-Key')).toBe('up-1');
    // fetch derives multipart's boundary itself; a hand-set type has none.
    expect(header(init, 'Content-Type')).toBeUndefined();

    const form = sentForm(fetchMock);
    expect(form.get('project_id')).toBe('p_1');
    expect(form.get('folder_id')).toBe('fo_1');
    const file = form.get('file') as File;
    expect(file.name).toBe('report.md');
    expect(await file.text()).toBe('# Report');

    expect(structured(result)).toMatchObject({ id: 'f_1', name: 'report.md', replayed: false });
  });

  it('leaves folder_id out when none is given, so the API picks the root folder', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(201, { data: wireFile() }));
    await call(workelUploadFile(makeClient(fetchMock)), { project_id: 'p_1', filename: 'a.txt', content: 'a' });

    expect(sentForm(fetchMock).has('folder_id')).toBe(false);
  });

  it('decodes base64 into the original bytes', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(201, { data: wireFile() }));
    const bytes = Buffer.from([0, 255, 16, 32]);
    await call(workelUploadFile(makeClient(fetchMock)), {
      project_id: 'p_1',
      filename: 'a.bin',
      content: bytes.toString('base64'),
      encoding: 'base64',
      content_type: 'application/octet-stream',
    });

    const file = sentForm(fetchMock).get('file') as File;
    expect(Buffer.from(await file.arrayBuffer())).toEqual(bytes);
    expect(file.type).toBe('application/octet-stream');
  });

  it('refuses content that is not base64 when base64 was claimed', async () => {
    const fetchMock = jest.fn();
    await expect(
      call(workelUploadFile(makeClient(fetchMock)), {
        project_id: 'p_1',
        filename: 'a.bin',
        content: 'not base64 !!',
        encoding: 'base64',
      })
    ).rejects.toThrow(/not valid base64/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('needs a project, declares write:files and takes no path', () => {
    const tool = workelUploadFile(makeClient(jest.fn()));
    expect(parses(tool, { filename: 'a.txt', content: 'a' })).toBe(false);
    expect(tool.scope).toBe('write:files');
    expect(Object.keys(tool.inputSchema)).not.toContain('path');
  });
});

// ─── Activity ────────────────────────────────────────────────────────────

describe('workel_list_activity', () => {
  it('sends every filter under the API name', async () => {
    const row = {
      id: 'a_1',
      action: 'completed the task "Ship"',
      actor: { id: 'u_1', name: 'Ada' },
      subject: { type: 'task', id: 't_1' },
      occurred_at: '2026-12-15T12:00:00Z',
    };
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, page([row], 'more')));
    const out = structured(
      await call(workelListActivity(makeClient(fetchMock)), {
        project_id: 'p_1',
        actor_id: 'me',
        since: '2026-12-14',
        until: '2026-12-16',
        limit: 10,
      })
    );

    const { url } = lastRequest(fetchMock);
    expect(url.pathname).toBe('/api/public/v1/activity');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      limit: '10',
      project_id: 'p_1',
      actor_id: 'me',
      since: '2026-12-14',
      until: '2026-12-16',
    });
    expect(out.items).toEqual([row]);
    expect(out.next_cursor).toBe('more');
  });

  it('declares read:activity and says what the feed leaves out', () => {
    const tool = workelListActivity(makeClient(jest.fn()));
    expect(tool.scope).toBe('read:activity');
    expect(tool.description).toContain('does not cover docs, files, calendar events or chat');
  });
});

// ─── Search ──────────────────────────────────────────────────────────────

describe('workel_search', () => {
  const body = {
    data: [
      { type: 'task', id: 't_1', title: 'Launch checklist', project_id: 'p_1', url: 'https://app.workel.com/t/t_1/x', updated_at: null },
      { type: 'file', id: 'f_1', title: 'launch.pdf', project_id: 'p_1', url: null, updated_at: null },
    ],
    meta: { searched: ['task', 'file'], not_searched: ['project', 'doc'] },
  };

  it('sends the words as q and the kinds as a list, and passes through what could not be searched', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, body));
    const out = structured(
      await call(workelSearch(makeClient(fetchMock)), { query: 'launch', types: ['task', 'file', 'task'], limit: 5 })
    );

    const { url } = lastRequest(fetchMock);
    expect(url.pathname).toBe('/api/public/v1/search');
    expect(url.searchParams.get('q')).toBe('launch');
    expect(url.searchParams.getAll('types[]')).toEqual(['task', 'file']);
    expect(url.searchParams.get('limit')).toBe('5');

    expect(out.results).toEqual(body.data);
    expect(out.searched).toEqual(['task', 'file']);
    // "Could not look" must stay distinguishable from "nothing there".
    expect(out.not_searched).toEqual(['project', 'doc']);
  });

  it('sends no types at all when none are named', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, body));
    await call(workelSearch(makeClient(fetchMock)), { query: 'launch' });

    const { url } = lastRequest(fetchMock);
    expect(url.searchParams.getAll('types[]')).toEqual([]);
    expect(url.searchParams.get('limit')).toBe('10');
  });

  it('refuses one letter, an unknown kind and more per kind than the API allows', () => {
    const tool = workelSearch(makeClient(jest.fn()));
    expect(parses(tool, { query: 'a' })).toBe(false);
    expect(parses(tool, { query: 'ab' })).toBe(true);
    expect(parses(tool, { query: 'ab', types: ['chat'] })).toBe(false);
    expect(parses(tool, { query: 'ab', types: [] })).toBe(false);
    expect(parses(tool, { query: 'ab', limit: 26 })).toBe(false);
  });

  it('is offered on any one of the four read scopes, and on none of the others', () => {
    const tool = workelSearch(makeClient(jest.fn()));

    expect(tool.scope).toBeUndefined();
    expect(tool.anyScope).toEqual(SEARCH_SCOPES);
    for (const scope of SEARCH_SCOPES) {
      expect(toolPermitted(tool, [scope])).toBe(true);
    }
    expect(toolPermitted(tool, [])).toBe(false);
    expect(toolPermitted(tool, ['read:events', 'read:members', 'read:chat', 'read:activity', 'write:tasks'])).toBe(false);
  });
});
