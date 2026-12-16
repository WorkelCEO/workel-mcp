/**
 * The additions of 2026-12-16 for people and personal work: contacts, the
 * owner's notes, the live timer, forms and bookings. Each test drives the
 * real client over a mocked fetch, so the URL, method and body asserted
 * here are what would go on the wire.
 */

import { z } from 'zod';
import { createWorkelApiClient, type FetchLike, type SleepLike } from '../api/client';
import {
  workelCreateContact,
  workelGetContact,
  workelListContacts,
  workelLogContactActivity,
  workelUpdateContact,
} from './workel_contacts';
import { NOTE_LIST_CAP, workelCreateNote, workelGetNote, workelListNotes, workelUpdateNote } from './workel_notes';
import { workelGetRunningTimer, workelStartTimer, workelStopTimer, workelUpdateTimeEntry } from './workel_timer';
import { ANSWER_CAP, workelGetForm, workelListBookings, workelListFormResponses, workelListForms } from './workel_forms_bookings';
import type { ToolDescriptor } from './defineTool';
import { TEXT_CAP, TRUNCATION_MARKER } from '../output';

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

function lastRequest(fetchMock: jest.Mock): { url: URL; init: RequestInit } {
  const calls = fetchMock.mock.calls as [string, RequestInit][];
  expect(calls.length).toBeGreaterThan(0);
  const [url, init] = calls[calls.length - 1];
  return { url: new URL(url), init };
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

function wireContact(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'c_1',
    name: 'Sara Mendes',
    first_name: 'Sara',
    last_name: 'Mendes',
    job_title: 'Head of ops',
    company: { id: 'co_1', name: 'Acme' },
    emails: [{ label: 'work', value: 'sara@acme.test' }],
    phones: [],
    tags: ['client'],
    owner: { id: 'u_1', name: 'Ada' },
    last_contact: null,
    follow_up: { on: '2027-01-15', note: 'Send the quote' },
    created_at: '2026-12-01T10:00:00+00:00',
    updated_at: '2026-12-02T10:00:00+00:00',
    ...overrides,
  };
}

function wireActivity(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'a_1',
    contact_id: 'c_1',
    kind: 'call',
    body: 'Agreed on the price.',
    happened_at: '2026-12-10T09:00:00+00:00',
    author: { id: 'u_1', name: 'Ada' },
    created_at: '2026-12-10T09:01:00+00:00',
    ...overrides,
  };
}

function wireNote(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'n_1',
    title: 'Renew the domain',
    body: 'Renew the domain\nbefore March',
    pinned: false,
    archived: false,
    remind_at: null,
    created_at: '2026-12-01T10:00:00+00:00',
    updated_at: '2026-12-01T10:00:00+00:00',
    ...overrides,
  };
}

function wireEntry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'te_1',
    task_id: 't_1',
    project_id: 'p_1',
    user: { id: 'u_1', name: 'Ada' },
    started_at: '2026-12-16T09:00:00+00:00',
    ended_at: null,
    duration_seconds: null,
    running: true,
    billable: false,
    note: null,
    source: 'timer',
    created_at: '2026-12-16T09:00:00+00:00',
    updated_at: '2026-12-16T09:00:00+00:00',
    ...overrides,
  };
}

// ─── Contacts ─────────────────────────────────────────────────────────────

describe('workel_list_contacts', () => {
  it('sends query as q with the tag and follow-up filters, and returns one page', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, page([wireContact()], 'next')));
    const result = await call(workelListContacts(makeClient(fetchMock)), {
      query: 'acme',
      tag: 'client',
      follow_up_before: '2027-01-31',
      limit: 10,
    });

    const { url, init } = lastRequest(fetchMock);
    expect(init.method).toBe('GET');
    expect(url.pathname).toBe('/api/public/v1/contacts');
    expect(url.searchParams.get('q')).toBe('acme');
    expect(url.searchParams.get('query')).toBeNull();
    expect(url.searchParams.get('tag')).toBe('client');
    expect(url.searchParams.get('follow_up_before')).toBe('2027-01-31');
    expect(url.searchParams.get('limit')).toBe('10');

    const out = structured(result);
    expect(out.items).toHaveLength(1);
    expect(out.items[0].name).toBe('Sara Mendes');
    expect(out.items[0].company).toEqual({ id: 'co_1', name: 'Acme' });
    expect(out.next_cursor).toBe('next');
  });

  it('refuses a follow_up_before that is not a plain day, since the API would reject it anyway', () => {
    const tool = workelListContacts(makeClient(jest.fn()));
    expect(parses(tool, { follow_up_before: 'next week' })).toBe(false);
    expect(parses(tool, { follow_up_before: '2027-01-31' })).toBe(true);
    expect(parses(tool, {})).toBe(true);
  });
});

describe('workel_get_contact', () => {
  it('returns the contact with its notes and history, each bounded', async () => {
    const long = 'x'.repeat(TEXT_CAP + 50);
    const fetchMock = jest
      .fn()
      .mockResolvedValue(jsonResponse(200, { data: wireContact({ notes: long, history: [wireActivity({ body: long })] }) }));
    const result = await call(workelGetContact(makeClient(fetchMock)), { id: 'c 1' });

    expect(lastRequest(fetchMock).url.pathname).toBe('/api/public/v1/contacts/c%201');
    const out = structured(result);
    expect(out.notes.endsWith(TRUNCATION_MARKER)).toBe(true);
    expect(out.history).toHaveLength(1);
    expect(out.history[0].kind).toBe('call');
    expect(out.history[0].body.endsWith(TRUNCATION_MARKER)).toBe(true);
  });
});

describe('workel_create_contact', () => {
  it('posts only the fields given, with the idempotency key as a header', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(201, { data: wireContact() }));
    const result = await call(workelCreateContact(makeClient(fetchMock)), {
      first_name: 'Sara',
      last_name: 'Mendes',
      company_name: 'Acme',
      emails: [{ value: 'sara@acme.test', label: 'work' }],
      tags: ['client'],
      follow_up_on: '2027-01-15',
      idempotency_key: 'k-1',
    });

    const { url, init } = lastRequest(fetchMock);
    expect(init.method).toBe('POST');
    expect(url.pathname).toBe('/api/public/v1/contacts');
    expect(header(init, 'Idempotency-Key')).toBe('k-1');
    expect(sentBody(fetchMock)).toEqual({
      first_name: 'Sara',
      last_name: 'Mendes',
      company_name: 'Acme',
      emails: [{ value: 'sara@acme.test', label: 'work' }],
      tags: ['client'],
      follow_up_on: '2027-01-15',
    });
    expect(structured(result).replayed).toBe(false);
  });

  it('has no way to set who sees the contact or who owns it', () => {
    const shape = workelCreateContact(makeClient(jest.fn())).inputSchema;
    for (const forbidden of ['visibility', 'shared_with', 'owner_id', 'custom_fields', 'workspace_id']) {
      expect(Object.keys(shape)).not.toContain(forbidden);
    }
  });

  it('never forwards a field the schema does not name, even when forced onto the arguments', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(201, { data: wireContact() }));
    await workelCreateContact(makeClient(fetchMock)).handler({ first_name: 'Sara', visibility: 'private', owner_id: 'u_9' });
    expect(sentBody(fetchMock)).toEqual({ first_name: 'Sara' });
  });

  it('needs a first name', () => {
    const tool = workelCreateContact(makeClient(jest.fn()));
    expect(parses(tool, { last_name: 'Mendes' })).toBe(false);
    expect(parses(tool, { first_name: '' })).toBe(false);
  });

  it('reports a replayed create', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(201, { data: wireContact() }, { 'Idempotent-Replay': 'true' }));
    const result = await call(workelCreateContact(makeClient(fetchMock)), { first_name: 'Sara', idempotency_key: 'k-1' });
    expect(structured(result).replayed).toBe(true);
  });
});

describe('workel_update_contact', () => {
  it('patches only what was sent, and null clears a follow-up', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, { data: wireContact({ follow_up: null }) }));
    const result = await call(workelUpdateContact(makeClient(fetchMock)), { id: 'c_1', follow_up_on: null, job_title: 'COO' });

    const { url, init } = lastRequest(fetchMock);
    expect(init.method).toBe('PATCH');
    expect(url.pathname).toBe('/api/public/v1/contacts/c_1');
    expect(sentBody(fetchMock)).toEqual({ follow_up_on: null, job_title: 'COO' });
    expect(structured(result).follow_up).toBeNull();
  });

  it('refuses a call with nothing to change, without calling the API', async () => {
    const fetchMock = jest.fn();
    const result = await call(workelUpdateContact(makeClient(fetchMock)), { id: 'c_1' });
    expect(result.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('says that lists are replaced, so a model reads before it writes', () => {
    const description = workelUpdateContact(makeClient(jest.fn())).description;
    expect(description).toContain('REPLACE');
    expect(workelUpdateContact(makeClient(jest.fn())).annotations?.destructiveHint).toBe(true);
  });
});

describe('workel_log_contact_activity', () => {
  it('posts to the contact with the kind and the words', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(201, { data: wireActivity() }));
    const result = await call(workelLogContactActivity(makeClient(fetchMock)), {
      contact_id: 'c_1',
      kind: 'call',
      body: 'Agreed on the price.',
      idempotency_key: 'k-2',
    });

    const { url, init } = lastRequest(fetchMock);
    expect(init.method).toBe('POST');
    expect(url.pathname).toBe('/api/public/v1/contacts/c_1/activities');
    expect(header(init, 'Idempotency-Key')).toBe('k-2');
    expect(sentBody(fetchMock)).toEqual({ kind: 'call', body: 'Agreed on the price.' });
    expect(structured(result).kind).toBe('call');
  });

  it('accepts only the four kinds the app has', () => {
    const tool = workelLogContactActivity(makeClient(jest.fn()));
    for (const kind of ['call', 'note', 'meeting', 'email']) {
      expect(parses(tool, { contact_id: 'c_1', kind })).toBe(true);
    }
    expect(parses(tool, { contact_id: 'c_1', kind: 'sms' })).toBe(false);
  });
});

// ─── Notes ────────────────────────────────────────────────────────────────

describe('workel_list_notes', () => {
  it('cuts a long note short in a list and says so', async () => {
    const long = 'y'.repeat(NOTE_LIST_CAP + 100);
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, page([wireNote({ body: long }), wireNote({ id: 'n_2' })])));
    const result = await call(workelListNotes(makeClient(fetchMock)), { query: 'domain', archived: true });

    const { url } = lastRequest(fetchMock);
    expect(url.pathname).toBe('/api/public/v1/notes');
    expect(url.searchParams.get('q')).toBe('domain');
    expect(url.searchParams.get('archived')).toBe('true');

    const out = structured(result);
    expect(out.items[0].body_truncated).toBe(true);
    expect(out.items[0].body.endsWith(TRUNCATION_MARKER)).toBe(true);
    expect(out.items[1].body_truncated).toBe(false);
    expect(out.items[1].body).toBe('Renew the domain\nbefore March');
  });

  it('does not send archived unless asked', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, page([])));
    await call(workelListNotes(makeClient(fetchMock)), {});
    expect(lastRequest(fetchMock).url.searchParams.has('archived')).toBe(false);
  });

  it('says whose notes these are', () => {
    for (const tool of [workelListNotes, workelGetNote, workelCreateNote, workelUpdateNote]) {
      expect(tool(makeClient(jest.fn())).description).toMatch(/person who owns this connection|owner's notes/);
    }
  });
});

describe('workel_get_note', () => {
  it('returns the whole note', async () => {
    const body = 'z'.repeat(NOTE_LIST_CAP + 100);
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, { data: wireNote({ body }) }));
    const result = await call(workelGetNote(makeClient(fetchMock)), { id: 'n_1' });

    expect(lastRequest(fetchMock).url.pathname).toBe('/api/public/v1/notes/n_1');
    expect(structured(result).body).toBe(body);
    expect(structured(result).body_truncated).toBe(false);
  });
});

describe('workel_create_note', () => {
  it('posts the body and pinned', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(201, { data: wireNote({ pinned: true }) }));
    const result = await call(workelCreateNote(makeClient(fetchMock)), { body: 'Renew the domain', pinned: true, idempotency_key: 'k-3' });

    const { url, init } = lastRequest(fetchMock);
    expect(init.method).toBe('POST');
    expect(url.pathname).toBe('/api/public/v1/notes');
    expect(header(init, 'Idempotency-Key')).toBe('k-3');
    expect(sentBody(fetchMock)).toEqual({ body: 'Renew the domain', pinned: true });
    expect(structured(result).pinned).toBe(true);
  });

  it('refuses a blank note before any request', () => {
    const tool = workelCreateNote(makeClient(jest.fn()));
    expect(parses(tool, { body: '   \n ' })).toBe(false);
    expect(parses(tool, { body: '' })).toBe(false);
    expect(parses(tool, { body: 'x'.repeat(20001) })).toBe(false);
    expect(parses(tool, { body: 'ok' })).toBe(true);
  });
});

describe('workel_update_note', () => {
  it('archives without touching the words', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, { data: wireNote({ archived: true }) }));
    const result = await call(workelUpdateNote(makeClient(fetchMock)), { id: 'n_1', archived: true });

    const { url, init } = lastRequest(fetchMock);
    expect(init.method).toBe('PATCH');
    expect(url.pathname).toBe('/api/public/v1/notes/n_1');
    expect(sentBody(fetchMock)).toEqual({ archived: true });
    expect(structured(result).archived).toBe(true);
  });

  it('refuses a call with nothing to change, without calling the API', async () => {
    const fetchMock = jest.fn();
    const result = await call(workelUpdateNote(makeClient(fetchMock)), { id: 'n_1' });
    expect(result.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('has no way to delete a note', () => {
    expect(Object.keys(workelUpdateNote(makeClient(jest.fn())).inputSchema).sort()).toEqual(['archived', 'body', 'id', 'pinned']);
  });
});

// ─── The live timer ───────────────────────────────────────────────────────

describe('workel_get_running_timer', () => {
  it('reports a running timer', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, { data: wireEntry() }));
    const result = await call(workelGetRunningTimer(makeClient(fetchMock)), {});

    expect(lastRequest(fetchMock).url.pathname).toBe('/api/public/v1/time-entries/running');
    const out = structured(result);
    expect(out.running).toBe(true);
    expect(out.entry.task_id).toBe('t_1');
  });

  it('reports nothing running as running: false, not as an error', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, { data: null }));
    const result = await call(workelGetRunningTimer(makeClient(fetchMock)), {});
    expect(result.isError).toBeFalsy();
    expect(structured(result)).toEqual({ running: false, entry: null });
  });
});

describe('workel_start_timer', () => {
  it('posts the task and says when another timer was stopped', async () => {
    const stopped = wireEntry({ id: 'te_0', task_id: 't_0', running: false, ended_at: '2026-12-16T09:00:00+00:00', duration_seconds: 600 });
    const fetchMock = jest.fn().mockResolvedValue(
      jsonResponse(201, { data: wireEntry(), meta: { already_running: false, stopped_another_timer: true, stopped_entry: stopped } }),
    );
    const result = await call(workelStartTimer(makeClient(fetchMock)), { task_id: 't_1' });

    const { url, init } = lastRequest(fetchMock);
    expect(init.method).toBe('POST');
    expect(url.pathname).toBe('/api/public/v1/time-entries/start');
    expect(sentBody(fetchMock)).toEqual({ task_id: 't_1' });

    const out = structured(result);
    expect(out.entry.id).toBe('te_1');
    expect(out.already_running).toBe(false);
    expect(out.stopped_another_timer).toBe(true);
    expect(out.stopped_entry.id).toBe('te_0');
    expect(out.stopped_entry.duration_seconds).toBe(600);
  });

  it('passes through a timer that was already running, and a stopped timer it may not show', async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      jsonResponse(200, { data: wireEntry(), meta: { already_running: true, stopped_another_timer: true, stopped_entry: null } }),
    );
    const out = structured(await call(workelStartTimer(makeClient(fetchMock)), { task_id: 't_1' }));
    expect(out.already_running).toBe(true);
    expect(out.stopped_another_timer).toBe(true);
    expect(out.stopped_entry).toBeNull();
  });

  it('warns that it can stop another timer', () => {
    const tool = workelStartTimer(makeClient(jest.fn()));
    expect(tool.description).toContain('stopped first');
    expect(tool.annotations?.destructiveHint).toBe(true);
  });
});

describe('workel_stop_timer', () => {
  it('posts to the entry and returns it finished', async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      jsonResponse(200, {
        data: wireEntry({ running: false, ended_at: '2026-12-16T09:30:00+00:00', duration_seconds: 1800 }),
        meta: { discarded: false },
      }),
    );
    const result = await call(workelStopTimer(makeClient(fetchMock)), { id: 'te_1' });

    const { url, init } = lastRequest(fetchMock);
    expect(init.method).toBe('POST');
    expect(url.pathname).toBe('/api/public/v1/time-entries/te_1/stop');
    const out = structured(result);
    expect(out.discarded).toBe(false);
    expect(out.entry.duration_seconds).toBe(1800);
    expect(out.entry.running).toBe(false);
  });

  it('reports a timer that held no time as discarded', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, { data: null, meta: { discarded: true } }));
    const out = structured(await call(workelStopTimer(makeClient(fetchMock)), { id: 'te_1' }));
    expect(out).toEqual({ entry: null, discarded: true });
  });
});

describe('workel_update_time_entry', () => {
  it('sends minutes as seconds, and null clears the note', async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      jsonResponse(200, { data: wireEntry({ running: false, duration_seconds: 2700, ended_at: '2026-12-16T09:45:00+00:00' }) }),
    );
    const result = await call(workelUpdateTimeEntry(makeClient(fetchMock)), { id: 'te_1', duration_minutes: 45, note: null, billable: true });

    const { url, init } = lastRequest(fetchMock);
    expect(init.method).toBe('PATCH');
    expect(url.pathname).toBe('/api/public/v1/time-entries/te_1');
    expect(sentBody(fetchMock)).toEqual({ duration_seconds: 2700, note: null, billable: true });
    expect(structured(result).duration_seconds).toBe(2700);
  });

  it('keeps a length within a day', () => {
    const tool = workelUpdateTimeEntry(makeClient(jest.fn()));
    expect(parses(tool, { id: 'te_1', duration_minutes: 1440 })).toBe(true);
    expect(parses(tool, { id: 'te_1', duration_minutes: 1441 })).toBe(false);
    expect(parses(tool, { id: 'te_1', duration_minutes: 0 })).toBe(false);
  });

  it('refuses a call with nothing to change, without calling the API', async () => {
    const fetchMock = jest.fn();
    const result = await call(workelUpdateTimeEntry(makeClient(fetchMock)), { id: 'te_1' });
    expect(result.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

// ─── Forms and bookings ───────────────────────────────────────────────────

function wireForm(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'f_1',
    title: 'Client intake',
    description: 'Tell us about your project.',
    status: 'live',
    response_count: 2,
    last_response_at: '2026-12-15T10:00:00+00:00',
    created_at: '2026-12-01T10:00:00+00:00',
    updated_at: '2026-12-01T10:00:00+00:00',
    ...overrides,
  };
}

describe('workel_list_forms and workel_get_form', () => {
  it('lists with the status filter', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, page([wireForm()])));
    const result = await call(workelListForms(makeClient(fetchMock)), { status: 'live' });

    const { url } = lastRequest(fetchMock);
    expect(url.pathname).toBe('/api/public/v1/forms');
    expect(url.searchParams.get('status')).toBe('live');
    expect(structured(result).items[0].response_count).toBe(2);
  });

  it('refuses a status the API does not have', () => {
    expect(parses(workelListForms(makeClient(jest.fn())), { status: 'archived' })).toBe(false);
  });

  it('returns one form with its questions', async () => {
    const questions = [{ id: 'q_1', label: 'Your name', type: 'short_text', required: true }];
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, { data: wireForm({ questions }) }));
    const result = await call(workelGetForm(makeClient(fetchMock)), { id: 'f_1' });

    expect(lastRequest(fetchMock).url.pathname).toBe('/api/public/v1/forms/f_1');
    expect(structured(result).questions).toEqual(questions);
  });
});

describe('workel_list_form_responses', () => {
  it('reads a form\'s responses and bounds a long answer', async () => {
    const long = 'a'.repeat(ANSWER_CAP + 10);
    const row = {
      id: 'r_1',
      form_id: 'f_1',
      respondent: { name: 'Rui Costa', email: 'rui@example.test' },
      answers: [
        { question_id: 'q_1', question: 'Your name', type: 'short_text', answer: 'Rui' },
        { question_id: 'q_2', question: 'Tell us more', type: 'long_text', answer: long },
        { question_id: 'q_3', question: 'Your CV', type: 'file', answer: 'cv.pdf', file_url: 'https://files.test/cv.pdf' },
      ],
      submitted_at: '2026-12-15T10:00:00+00:00',
    };
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, page([row], 'more')));
    const result = await call(workelListFormResponses(makeClient(fetchMock)), { form_id: 'f_1', limit: 5 });

    const { url } = lastRequest(fetchMock);
    expect(url.pathname).toBe('/api/public/v1/forms/f_1/responses');
    expect(url.searchParams.get('limit')).toBe('5');

    const out = structured(result);
    expect(out.next_cursor).toBe('more');
    expect(out.items[0].respondent.name).toBe('Rui Costa');
    expect(out.items[0].answers[0].answer).toBe('Rui');
    expect(out.items[0].answers[1].answer.endsWith(TRUNCATION_MARKER)).toBe(true);
    expect(out.items[0].answers[2].file_url).toBe('https://files.test/cv.pdf');
  });

  it('says the answers come from outside the workspace', () => {
    expect(workelListFormResponses(makeClient(jest.fn())).description).toContain('outside the workspace');
    expect(workelListBookings(makeClient(jest.fn())).description).toContain('outside the workspace');
  });
});

describe('workel_list_bookings', () => {
  const booking = {
    id: 'b_1',
    status: 'confirmed',
    type: { id: 'bt_1', title: 'Intro call', duration_minutes: 30 },
    starts_at: '2026-12-20T10:00:00+00:00',
    ends_at: '2026-12-20T10:30:00+00:00',
    guest: { name: 'Nora Field', email: 'nora@example.test', time_zone: 'Europe/Lisbon' },
    note: 'About the proposal',
    event_id: 'e_1',
    cancelled_by: null,
    cancel_reason: null,
    created_at: '2026-12-10T10:00:00+00:00',
  };

  it('lists upcoming bookings by default, sending no status', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, page([booking])));
    const result = await call(workelListBookings(makeClient(fetchMock)), {});

    const { url } = lastRequest(fetchMock);
    expect(url.pathname).toBe('/api/public/v1/bookings');
    expect(url.searchParams.has('status')).toBe(false);
    const out = structured(result);
    expect(out.items[0].guest.name).toBe('Nora Field');
    expect(out.items[0].type.duration_minutes).toBe(30);
  });

  it('passes one of the four lists and refuses anything else', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, page([])));
    await call(workelListBookings(makeClient(fetchMock)), { status: 'pending' });
    expect(lastRequest(fetchMock).url.searchParams.get('status')).toBe('pending');
    expect(parses(workelListBookings(makeClient(jest.fn())), { status: 'declined' })).toBe(false);
  });

  it('offers no way to accept, decline or cancel a booking', () => {
    expect(Object.keys(workelListBookings(makeClient(jest.fn())).inputSchema).sort()).toEqual(['cursor', 'limit', 'status']);
  });
});

// ─── An API refusal reaches the model as an error, not as an empty answer ──

describe('refusals from the API', () => {
  it('surfaces feature_unavailable from a workspace without contacts', async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      jsonResponse(403, {
        error: { type: 'permission_error', code: 'feature_unavailable', message: 'Contacts are not available in this workspace.', request_id: 'r' },
      }),
    );
    await expect(call(workelListContacts(makeClient(fetchMock)), {})).rejects.toMatchObject({ code: 'feature_unavailable' });
  });

  it('surfaces not_found for a teammate\'s note', async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      jsonResponse(404, { error: { type: 'not_found_error', code: 'not_found', message: 'Not found.', request_id: 'r' } }),
    );
    await expect(call(workelGetNote(makeClient(fetchMock)), { id: 'n_9' })).rejects.toMatchObject({ code: 'not_found' });
  });
});
