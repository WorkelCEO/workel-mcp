/**
 * The planning additions of 2026-12-16: finding tasks by words, person and
 * priority, subtasks and repeating tasks, finishing a task in one word,
 * several tasks in one call, changing and deleting events, and finding a
 * free time. Each test drives the real client over a mocked fetch, so the
 * URL, method and body asserted here are what would go on the wire.
 */

import { z } from 'zod';
import { createWorkelApiClient, type FetchLike, type SleepLike } from '../api/client';
import { workelListTasks } from './workel_tasks';
import { workelCreateTask } from './createTask';
import { workelCreateTasks, MAX_TASKS_PER_CALL } from './createTasks';
import { workelUpdateTask } from './updateTask';
import { workelDeleteEvent, workelUpdateEvent } from './changeEvent';
import { freeStretches, workelFindFreeTime } from './workel_free_time';
import type { ToolDescriptor } from './defineTool';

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
  expect(fetchMock).toHaveBeenCalled();
  const calls = fetchMock.mock.calls as [string, RequestInit][];
  const [url, init] = calls[calls.length - 1];
  return { url: new URL(url), init };
}

function sentBody(fetchMock: jest.Mock): Record<string, unknown> {
  return JSON.parse(lastRequest(fetchMock).init.body as string);
}

/** Runs a tool the way the server does: arguments through its own schema first. */
async function call(descriptor: ToolDescriptor, args: Record<string, unknown>) {
  const parsed = z.object(descriptor.inputSchema).parse(args);
  return descriptor.handler(parsed);
}

function structured(result: { structuredContent?: unknown }): Record<string, any> {
  return result.structuredContent as Record<string, any>;
}

function wireTask(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 't_1',
    title: 'A task',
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
    start_date: null,
    recurrence: null,
    recurrence_interval: null,
    parent_task_id: null,
    subtask_count: 0,
    url: 'https://app.workel.com/t/t_1/a-task',
    ...overrides,
  };
}

function wireEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'e_1',
    title: 'Standup',
    description: null,
    date: '2027-03-02',
    end_day: '2027-03-02',
    all_day: false,
    start_time: '10:00',
    end_time: '10:30',
    location: null,
    project_id: null,
    workspace_id: 'w_1',
    color: null,
    repeat: 'none',
    invited_user_ids: [],
    created_at: null,
    updated_at: null,
    ...overrides,
  };
}

describe('workel_list_tasks — finding tasks', () => {
  it('sends query as q, with assignee_id, priority and parent_task_id', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, { data: [], meta: { next_cursor: null } }));

    await call(workelListTasks(makeClient(fetchMock)), {
      query: 'insurance',
      assignee_id: 'me',
      priority: 'urgent',
      parent_task_id: 't_parent',
    });

    const { url } = lastRequest(fetchMock);
    expect(url.pathname).toBe('/api/public/v1/tasks');
    expect(url.searchParams.get('q')).toBe('insurance');
    expect(url.searchParams.get('query')).toBeNull();
    expect(url.searchParams.get('assignee_id')).toBe('me');
    expect(url.searchParams.get('priority')).toBe('urgent');
    expect(url.searchParams.get('parent_task_id')).toBe('t_parent');
  });

  it('sends none of them when none is given', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, { data: [], meta: { next_cursor: null } }));

    await call(workelListTasks(makeClient(fetchMock)), {});

    const { url } = lastRequest(fetchMock);
    for (const key of ['q', 'assignee_id', 'priority', 'parent_task_id']) {
      expect(url.searchParams.has(key)).toBe(false);
    }
  });

  it('refuses a priority the server would silently ignore', () => {
    const schema = z.object(workelListTasks(makeClient(jest.fn())).inputSchema);

    expect(schema.safeParse({ priority: 'whenever' }).success).toBe(false);
  });

  it('returns the link, the repeat rule and the subtask fields', async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      jsonResponse(200, {
        data: [wireTask({ recurrence: 'weekly', recurrence_interval: 2, parent_task_id: 't_0', subtask_count: 3, start_date: '2027-01-04' })],
        meta: { next_cursor: null },
      })
    );

    const result = await call(workelListTasks(makeClient(fetchMock)), {});
    const [task] = structured(result).items;

    expect(task.url).toBe('https://app.workel.com/t/t_1/a-task');
    expect(task.recurrence).toBe('weekly');
    expect(task.recurrence_interval).toBe(2);
    expect(task.parent_task_id).toBe('t_0');
    expect(task.subtask_count).toBe(3);
    expect(task.start_date).toBe('2027-01-04');
  });

  it('reads a task from an API that predates the new fields as null and zero, not undefined', async () => {
    const old = wireTask();
    for (const key of ['start_date', 'recurrence', 'recurrence_interval', 'parent_task_id', 'subtask_count', 'url']) {
      delete old[key];
    }
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, { data: [old], meta: { next_cursor: null } }));

    const result = await call(workelListTasks(makeClient(fetchMock)), {});
    const [task] = structured(result).items;

    expect(task).toMatchObject({ url: null, recurrence: null, parent_task_id: null, subtask_count: 0, start_date: null });
  });
});

describe('workel_create_task — subtasks and repeating tasks', () => {
  it('creates a subtask from parent_task_id alone', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(201, { data: wireTask({ parent_task_id: 't_parent' }) }));

    const result = await call(workelCreateTask(makeClient(fetchMock)), { title: 'Write the announcement', parent_task_id: 't_parent' });

    expect(result.isError).toBeUndefined();
    expect(sentBody(fetchMock)).toEqual({ title_text: 'Write the announcement', parent_task_id: 't_parent' });
    expect(structured(result).parent_task_id).toBe('t_parent');
  });

  it('sends start_date and the repeat rule under their wire names', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(201, { data: wireTask() }));

    await call(workelCreateTask(makeClient(fetchMock)), {
      title: 'Weekly report',
      project_id: 'p_1',
      start_date: '2027-01-04',
      due_date: '2027-01-08',
      recurrence: 'weekly',
      recurrence_interval: 2,
    });

    expect(sentBody(fetchMock)).toEqual({
      title_text: 'Weekly report',
      project_id: 'p_1',
      start_date: '2027-01-04',
      end_date: '2027-01-08',
      recurrence: 'weekly',
      recurrence_interval: 2,
    });
  });

  it.each([
    ['column_id and parent_task_id', { column_id: 'c_1', parent_task_id: 't_1' }],
    ['project_id and parent_task_id', { project_id: 'p_1', parent_task_id: 't_1' }],
  ])('refuses %s together without calling the API', async (_label, target) => {
    const fetchMock = jest.fn();

    const result = await call(workelCreateTask(makeClient(fetchMock)), { title: 'X', ...target });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('exactly one');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses recurrence_interval without recurrence', async () => {
    const fetchMock = jest.fn();

    const result = await call(workelCreateTask(makeClient(fetchMock)), { title: 'X', project_id: 'p_1', recurrence_interval: 2 });

    expect(result.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a repeat rule the API does not have', () => {
    const schema = z.object(workelCreateTask(makeClient(jest.fn())).inputSchema);

    expect(schema.safeParse({ title: 'X', project_id: 'p_1', recurrence: 'fortnightly' }).success).toBe(false);
  });
});

describe('workel_update_task — finishing a task', () => {
  it('sends completed: true and nothing else', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, { data: wireTask({ completed: true, progress: 100 }) }));

    const result = await call(workelUpdateTask(makeClient(fetchMock)), { id: 't_1', completed: true });

    const { url, init } = lastRequest(fetchMock);
    expect(init.method).toBe('PATCH');
    expect(url.pathname).toBe('/api/public/v1/tasks/t_1');
    expect(sentBody(fetchMock)).toEqual({ completed: true });
    expect(structured(result).completed).toBe(true);
  });

  it('sends completed: false to reopen (false is a value, not an omission)', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, { data: wireTask() }));

    await call(workelUpdateTask(makeClient(fetchMock)), { id: 't_1', completed: false });

    expect(sentBody(fetchMock)).toEqual({ completed: false });
  });

  it('refuses completed together with progress without calling the API', async () => {
    const fetchMock = jest.fn();

    const result = await call(workelUpdateTask(makeClient(fetchMock)), { id: 't_1', completed: true, progress: 50 });

    expect(result.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('clears the repeat rule with an explicit null', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, { data: wireTask() }));

    await call(workelUpdateTask(makeClient(fetchMock)), { id: 't_1', recurrence: null, start_date: '2027-02-01' });

    expect(sentBody(fetchMock)).toEqual({ recurrence: null, start_date: '2027-02-01' });
  });
});

describe('workel_create_tasks — several tasks in one call', () => {
  it('posts one batch with each task mapped like a single create', async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      jsonResponse(201, { data: [wireTask({ id: 't_1' }), wireTask({ id: 't_2', description: 'long text' })], errors: [] })
    );

    const result = await call(workelCreateTasks(makeClient(fetchMock)), {
      project_id: 'p_1',
      tasks: [
        { title: 'Draft the brief', priority: 'high', assignee_ids: ['u_1'] },
        { title: 'Review the brief', due_date: '2027-02-01', due_time: '14:00' },
      ],
    });

    const { url, init } = lastRequest(fetchMock);
    expect(init.method).toBe('POST');
    expect(url.pathname).toBe('/api/public/v1/tasks/batch');
    expect(sentBody(fetchMock)).toEqual({
      project_id: 'p_1',
      tasks: [
        { title_text: 'Draft the brief', priority: 'high', user_ids: ['u_1'] },
        { title_text: 'Review the brief', end_date: '2027-02-01', end_time: '14:00' },
      ],
    });
    const out = structured(result);
    expect(out.created).toBe(2);
    expect(out.tasks.map((t: { id: string }) => t.id)).toEqual(['t_1', 't_2']);
    expect(out.tasks[1]).not.toHaveProperty('description');
    expect(out.errors).toEqual([]);
    expect(out.replayed).toBe(false);
  });

  it('sends column_id as card_id', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(201, { data: [wireTask()], errors: [] }));

    await call(workelCreateTasks(makeClient(fetchMock)), { column_id: 'c_9', tasks: [{ title: 'One' }] });

    expect(sentBody(fetchMock)).toEqual({ card_id: 'c_9', tasks: [{ title_text: 'One' }] });
  });

  it('spends one idempotency key on the whole batch, and reports a replay', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValue(jsonResponse(201, { data: [wireTask()], errors: [] }, { 'Idempotent-Replay': 'true' }));

    const result = await call(workelCreateTasks(makeClient(fetchMock)), {
      project_id: 'p_1',
      tasks: [{ title: 'One' }],
      idempotency_key: 'plan-2027-02',
    });

    const headers = lastRequest(fetchMock).init.headers as Record<string, string>;
    expect(headers['Idempotency-Key']).toBe('plan-2027-02');
    expect(structured(result).replayed).toBe(true);
    expect(sentBody(fetchMock)).not.toHaveProperty('idempotency_key');
  });

  it('passes along the entries the server could not create', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValue(jsonResponse(201, { data: [wireTask()], errors: [{ index: 1, message: 'This task could not be created.' }] }));

    const result = await call(workelCreateTasks(makeClient(fetchMock)), { project_id: 'p_1', tasks: [{ title: 'A' }, { title: 'B' }] });

    expect(structured(result).created).toBe(1);
    expect(structured(result).errors).toEqual([{ index: 1, message: 'This task could not be created.' }]);
  });

  it.each([
    ['both targets', { project_id: 'p_1', column_id: 'c_1', tasks: [{ title: 'A' }] }],
    ['no target', { tasks: [{ title: 'A' }] }],
    ['a due_time with no due_date', { project_id: 'p_1', tasks: [{ title: 'A' }, { title: 'B', due_time: '09:00' }] }],
    ['a recurrence_interval with no recurrence', { project_id: 'p_1', tasks: [{ title: 'A', recurrence_interval: 2 }] }],
  ])('refuses %s without calling the API', async (_label, args) => {
    const fetchMock = jest.fn();

    const result = await call(workelCreateTasks(makeClient(fetchMock)), args);

    expect(result.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('names the entry at fault', async () => {
    const result = await call(workelCreateTasks(makeClient(jest.fn())), {
      project_id: 'p_1',
      tasks: [{ title: 'A' }, { title: 'B', due_time: '09:00' }],
    });

    expect(result.content[0].text).toContain('tasks[1]');
  });

  it('caps a call at the API limit and refuses an empty list', () => {
    const schema = z.object(workelCreateTasks(makeClient(jest.fn())).inputSchema);
    const tasks = (n: number) => Array.from({ length: n }, (_, i) => ({ title: `Task ${i}` }));

    expect(schema.safeParse({ project_id: 'p_1', tasks: tasks(MAX_TASKS_PER_CALL) }).success).toBe(true);
    expect(schema.safeParse({ project_id: 'p_1', tasks: tasks(MAX_TASKS_PER_CALL + 1) }).success).toBe(false);
    expect(schema.safeParse({ project_id: 'p_1', tasks: [] }).success).toBe(false);
  });

  it('surfaces a server refusal as an error result the server layer can show', async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      jsonResponse(422, {
        error: { type: 'invalid_request_error', code: 'invalid_assignee', message: 'One or more assignees are not members of this workspace.', param: 'tasks.1.user_ids', request_id: 'r_1' },
      })
    );

    await expect(
      call(workelCreateTasks(makeClient(fetchMock)), { project_id: 'p_1', tasks: [{ title: 'A' }, { title: 'B', assignee_ids: ['u_x'] }] })
    ).rejects.toThrow(/assignees/);
  });
});

describe('workel_update_event', () => {
  it('PATCHes only the fields given, renaming the guest list', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, { data: wireEvent({ date: '2027-03-05', invited_user_ids: ['u_2'] }) }));

    const result = await call(workelUpdateEvent(makeClient(fetchMock)), {
      id: 'e_1',
      date: '2027-03-05',
      start_time: '15:00',
      end_time: '15:30',
      invited_user_ids: ['u_2'],
    });

    const { url, init } = lastRequest(fetchMock);
    expect(init.method).toBe('PATCH');
    expect(url.pathname).toBe('/api/public/v1/events/e_1');
    expect(sentBody(fetchMock)).toEqual({ date: '2027-03-05', start_time: '15:00', end_time: '15:30', invited_users: ['u_2'] });
    expect(structured(result)).toMatchObject({ id: 'e_1', date: '2027-03-05', invited_user_ids: ['u_2'] });
  });

  it('sends an empty guest list as an empty list, and a cleared field as null', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, { data: wireEvent() }));

    await call(workelUpdateEvent(makeClient(fetchMock)), { id: 'e_1', invited_user_ids: [], location: null });

    expect(sentBody(fetchMock)).toEqual({ invited_users: [], location: null });
  });

  it('refuses a call that changes nothing without calling the API', async () => {
    const fetchMock = jest.fn();

    const result = await call(workelUpdateEvent(makeClient(fetchMock)), { id: 'e_1' });

    expect(result.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never sends a field the API does not let an integration change', () => {
    const keys = Object.keys(workelUpdateEvent(makeClient(jest.fn())).inputSchema);

    for (const forbidden of ['project_id', 'workspace_id', 'scope', 'occurrence_date', 'google_calendar', 'kind', 'confirm']) {
      expect(keys).not.toContain(forbidden);
    }
  });

  it('escapes the id into the path', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, { data: wireEvent() }));

    await call(workelUpdateEvent(makeClient(fetchMock)), { id: 'a/b?c', title: 'Renamed' });

    expect(lastRequest(fetchMock).url.pathname).toBe('/api/public/v1/events/a%2Fb%3Fc');
  });
});

describe('workel_delete_event', () => {
  it('sends DELETE with no body and reports what was deleted', async () => {
    const fetchMock = jest.fn().mockResolvedValue(new Response(null, { status: 204 }));

    const result = await call(workelDeleteEvent(makeClient(fetchMock)), { id: 'e_1' });

    const { url, init } = lastRequest(fetchMock);
    expect(init.method).toBe('DELETE');
    expect(init.body).toBeUndefined();
    expect(url.pathname).toBe('/api/public/v1/events/e_1');
    expect(structured(result)).toEqual({ deleted: true, id: 'e_1' });
  });

  it('needs delete:events, not write:events, and is marked destructive', () => {
    const descriptor = workelDeleteEvent(makeClient(jest.fn()));

    expect(descriptor.scope).toBe('delete:events');
    expect(descriptor.annotations?.destructiveHint).toBe(true);
    expect(descriptor.annotations?.readOnlyHint).toBe(false);
    expect(descriptor.description).toContain('CANNOT BE UNDONE');
    expect(Object.keys(descriptor.inputSchema)).toEqual(['id']);
  });

  it('reports not found as an error, not as a deletion', async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      jsonResponse(404, { error: { type: 'invalid_request_error', code: 'not_found', message: 'Resource not found.', request_id: 'r_1' } })
    );

    await expect(call(workelDeleteEvent(makeClient(fetchMock)), { id: 'gone' })).rejects.toThrow();
  });
});

describe('freeStretches', () => {
  const H = 60 * 60 * 1000;

  it('returns the gaps between busy spans that are long enough', () => {
    const free = freeStretches(
      [
        { start: 1 * H, end: 2 * H },
        { start: 2.25 * H, end: 3 * H },
        { start: 5 * H, end: 6 * H },
      ],
      0,
      8 * H,
      30 * 60 * 1000
    );

    // 0-1h, (2h-2h15 is too short), 3h-5h, 6h-8h.
    expect(free).toEqual([
      { start: 0, end: 1 * H },
      { start: 3 * H, end: 5 * H },
      { start: 6 * H, end: 8 * H },
    ]);
  });

  it('merges overlapping spans from different people and clips to the window', () => {
    const free = freeStretches(
      [
        { start: -5 * H, end: 1 * H },
        { start: 0.5 * H, end: 3 * H },
        { start: 2 * H, end: 2.5 * H },
        { start: 7 * H, end: 20 * H },
      ],
      0,
      8 * H,
      H
    );

    expect(free).toEqual([{ start: 3 * H, end: 7 * H }]);
  });

  it('is the whole window when nobody is busy, and nothing when it is all taken', () => {
    expect(freeStretches([], 0, 2 * H, H)).toEqual([{ start: 0, end: 2 * H }]);
    expect(freeStretches([{ start: 0, end: 2 * H }], 0, 2 * H, H)).toEqual([]);
  });
});

describe('workel_find_free_time', () => {
  const people = [
    {
      user_id: 'u_1',
      time_zone: 'Africa/Casablanca',
      working_hours: { start: '09:00', end: '18:00', days: [1, 2, 3, 4, 5] },
      busy: [{ start: '2027-03-02T09:00:00Z', end: '2027-03-02T10:00:00Z' }],
    },
    {
      user_id: 'u_2',
      time_zone: 'Europe/Paris',
      working_hours: null,
      busy: [{ start: '2027-03-02T09:30:00Z', end: '2027-03-02T11:00:00Z' }],
    },
  ];

  it('asks for the members as a list and returns when all of them are free', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, { data: people }));

    const result = await call(workelFindFreeTime(makeClient(fetchMock)), {
      member_ids: ['u_1', 'u_2'],
      from: '2027-03-02T08:00:00Z',
      to: '2027-03-02T13:00:00Z',
      duration_minutes: 60,
    });

    const { url } = lastRequest(fetchMock);
    expect(url.pathname).toBe('/api/public/v1/availability');
    expect(url.searchParams.getAll('user_ids[]')).toEqual(['u_1', 'u_2']);
    expect(url.searchParams.get('from')).toBe('2027-03-02T08:00:00.000Z');
    expect(url.searchParams.get('to')).toBe('2027-03-02T13:00:00.000Z');

    const out = structured(result);
    expect(out.free).toEqual([
      { start: '2027-03-02T08:00:00.000Z', end: '2027-03-02T09:00:00.000Z', minutes: 60 },
      { start: '2027-03-02T11:00:00.000Z', end: '2027-03-02T13:00:00.000Z', minutes: 120 },
    ]);
    expect(out.people.map((p: { member_id: string }) => p.member_id)).toEqual(['u_1', 'u_2']);
    expect(out.people[0].working_hours).toEqual({ start: '09:00', end: '18:00', days: [1, 2, 3, 4, 5] });
    expect(out.not_found_member_ids).toEqual([]);
  });

  it('names the people the workspace does not know instead of treating them as free', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, { data: [people[0]] }));

    const result = await call(workelFindFreeTime(makeClient(fetchMock)), {
      member_ids: ['u_1', 'u_stranger'],
      from: '2027-03-02',
      to: '2027-03-03',
    });

    expect(structured(result).not_found_member_ids).toEqual(['u_stranger']);
    expect(structured(result).duration_minutes).toBe(30);
  });

  it('reads a bare date as midnight UTC', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, { data: [] }));

    await call(workelFindFreeTime(makeClient(fetchMock)), { member_ids: ['u_1'], from: '2027-03-02', to: '2027-03-04' });

    const { url } = lastRequest(fetchMock);
    expect(url.searchParams.get('from')).toBe('2027-03-02T00:00:00.000Z');
    expect(url.searchParams.get('to')).toBe('2027-03-04T00:00:00.000Z');
  });

  it.each([
    ['a window longer than 8 days', { from: '2027-03-01', to: '2027-03-10' }],
    ['a window that ends before it starts', { from: '2027-03-05', to: '2027-03-01' }],
  ])('refuses %s without calling the API', async (_label, window) => {
    const fetchMock = jest.fn();

    const result = await call(workelFindFreeTime(makeClient(fetchMock)), { member_ids: ['u_1'], ...window });

    expect(result.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses no people, and more than twenty', () => {
    const schema = z.object(workelFindFreeTime(makeClient(jest.fn())).inputSchema);
    const window = { from: '2027-03-02', to: '2027-03-03' };

    expect(schema.safeParse({ member_ids: [], ...window }).success).toBe(false);
    expect(schema.safeParse({ member_ids: Array.from({ length: 21 }, (_, i) => `u_${i}`), ...window }).success).toBe(false);
  });

  it('is a read: never offered behind the write flag, never destructive', () => {
    const descriptor = workelFindFreeTime(makeClient(jest.fn()));

    expect(descriptor.scope).toBe('read:events');
    expect(descriptor.annotations?.readOnlyHint).toBe(true);
    expect(descriptor.annotations?.destructiveHint).toBe(false);
  });
});
