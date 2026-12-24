import { z } from 'zod';
import type { WorkelApiClient } from '../api/client';
import type { WireTask } from '../api/types';
import type { ToolContext, ToolFactory } from './defineTool';
import { workelShowBoard, workelShowDay, workelShowTasks } from './show';

type Query = Record<string, string | number | boolean | undefined>;
type Answer = unknown | ((query: Query) => unknown);

function wireTask(id: string, over: Partial<WireTask> = {}): WireTask {
  return {
    id, title: `Task ${id}`, description: 'long text', project_id: 'p1', card: { id: 'c1', name: 'To do', is_done: false },
    priority: null, due_date: null, due_time: null, progress: 0, completed: false, assignee_ids: [],
    created_at: null, updated_at: null, parent_task_id: null, url: `https://app.test/t/${id}`, ...over,
  };
}
const page = (data: unknown[], next: string | null = null, meta: object = {}) => ({ data, meta: { next_cursor: next, ...meta } });

function clientFor(routes: Record<string, Answer>) {
  const get = jest.fn(async (path: string, query: Query = {}) => {
    const answer = routes[path];
    if (answer === undefined) throw new Error(`unexpected GET ${path}`);
    return { data: typeof answer === 'function' ? (answer as (q: Query) => unknown)(query) : answer };
  });
  return { get, client: { get } as unknown as WorkelApiClient };
}

const ALL: ToolContext = { can: () => true };
const NAMES = {
  '/projects': page([{ id: 'p1', name: 'Website' }]),
  '/members': page([{ id: 'u1', name: 'Ana', email: 'ana@example.test' }]),
};

async function call(factory: ToolFactory, client: WorkelApiClient, args: Record<string, unknown>, context?: ToolContext) {
  const tool = factory(client);
  const result = await tool.handler(z.object(tool.inputSchema).parse(args), context);
  return { data: result.structuredContent as Record<string, any>, text: result.content[0].text };
}

describe('workel_show_tasks', () => {
  it('includes the days named, though the API filters exclude them, and leaves finished tasks out', async () => {
    const { client, get } = clientFor({ '/tasks': page([]), ...NAMES });
    await call(workelShowTasks, client, { due_from: '2026-03-01', due_by: '2026-12-31', assignee_id: 'me' }, ALL);

    expect(get.mock.calls.find(([path]) => path === '/tasks')?.[1]).toMatchObject({
      due_after: '2026-02-28', due_before: '2027-01-01', assignee_id: 'me', completed: false,
    });
  });

  it('reads every page before sorting, so the soonest task is first wherever the API put it', async () => {
    const { client } = clientFor({
      '/tasks': (q: Query) => q.cursor === undefined
        ? page([wireTask('none'), wireTask('later', { due_date: '2026-12-30' })], 'next')
        : page([wireTask('low', { due_date: '2026-12-24', priority: 'low' }), wireTask('urgent', { due_date: '2026-12-24', priority: 'urgent' })]),
      ...NAMES,
    });
    const { data } = await call(workelShowTasks, client, { limit: 3 }, ALL);

    expect(data.tasks.map((t: { id: string }) => t.id)).toEqual(['urgent', 'low', 'later']);
    expect(data).toMatchObject({ card: 'tasks', total: 4, total_is_minimum: false });
  });

  it('stops reading at a bound and says the count is a minimum', async () => {
    const { client, get } = clientFor({ '/tasks': page([wireTask('a')], 'more'), ...NAMES });
    const { data } = await call(workelShowTasks, client, {}, ALL);

    expect(get.mock.calls.filter(([path]) => path === '/tasks')).toHaveLength(3);
    expect(data.total_is_minimum).toBe(true);
  });

  it('gives names for ids, and never an email address or a description', async () => {
    const { client } = clientFor({ '/tasks': page([wireTask('a', { assignee_ids: ['u1', 'gone'] })]), ...NAMES });
    const { data, text } = await call(workelShowTasks, client, {}, ALL);

    expect(data.tasks[0]).toMatchObject({ project: 'Website', assignees: ['Ana'], column: 'To do' });
    expect(text).not.toMatch(/example\.test|long text/);
  });

  it('still answers when names may not be read or cannot be', async () => {
    const tasks = page([wireTask('a', { assignee_ids: ['u1'] })]);
    const only = clientFor({ '/tasks': tasks });
    const refused = await call(workelShowTasks, only.client, {}, { can: () => false });
    expect(only.get).toHaveBeenCalledTimes(1);
    const failed = await call(workelShowTasks, clientFor({ '/tasks': tasks }).client, {}, ALL);

    for (const { data } of [refused, failed]) expect(data.tasks[0]).toMatchObject({ project: null, assignees: [] });
  });

  it('offers buttons only where the update tool can be used, and names the workspace only when told', async () => {
    const { client } = clientFor({ '/tasks': page([]), ...NAMES });
    const readOnly = await call(workelShowTasks, client, {}, { can: (tool) => tool !== 'workel_update_task' });
    const two = await call(workelShowTasks, client, {}, { ...ALL, workspace: 'Acme' });

    expect(readOnly.data.can_update).toBe(false);
    expect(readOnly.data).not.toHaveProperty('workspace');
    expect(two.data).toMatchObject({ can_update: true, workspace: 'Acme' });
  });

  it('refuses a day that is not on the calendar', () => {
    const schema = z.object(workelShowTasks(clientFor({}).client).inputSchema);
    for (const day of ['2026-02-31', '2026-13-01', 'today']) expect(schema.safeParse({ due_by: day }).success).toBe(false);
  });
});

describe('workel_show_board', () => {
  const columns = page([
    { id: 'done', name: 'Done', is_done: true, order: 2 },
    { id: 'c1', name: 'To do', is_done: false, order: 0 },
    { id: 'c2', name: 'Doing', is_done: false, order: 1 },
  ]);
  const doneCard = { id: 'done', name: 'Done', is_done: true };
  const routes = (open: WireTask[], finished: WireTask[]) => ({
    '/projects/p1': { data: { id: 'p1', name: 'Website' } },
    '/projects/p1/cards': columns,
    '/tasks': (q: Query) => page(q.completed ? finished : open),
    ...NAMES,
  });

  it('puts columns in board order, counts what it leaves out, and only counts finished tasks', async () => {
    const open = Array.from({ length: 10 }, (_, i) => wireTask(`t${i}`));
    open.push(wireTask('sub', { parent_task_id: 't0' }));
    const { client } = clientFor(routes(open, [wireTask('f1', { completed: true, card: doneCard }), wireTask('f2', { completed: true, card: doneCard })]));
    const { data } = await call(workelShowBoard, client, { project_id: 'p1' }, ALL);

    expect(data).toMatchObject({ card: 'board', title: 'Website' });
    expect(data.columns.map((c: any) => [c.id, c.not_shown])).toEqual([['c1', 2], ['c2', 0], ['done', 2]]);
    expect(data.tasks).toHaveLength(8);
    expect(data.tasks.some((t: any) => t.id === 'sub' || t.completed)).toBe(false);
  });

  it('names the missing scope instead of failing on the columns call', async () => {
    const { client, get } = clientFor({});
    await expect(call(workelShowBoard, client, { project_id: 'p1' }, { can: () => false })).rejects.toThrow('read:projects');
    expect(get).not.toHaveBeenCalled();
  });
});

describe('workel_show_day', () => {
  const event = {
    id: 'e1', title: 'Standup', description: 'secret agenda', date: '2026-12-24', end_day: '2026-12-24', all_day: false,
    start_time: '09:00', end_time: '09:15', location: null, project_id: null, workspace_id: 'w', color: null, repeat: 'daily',
    created_at: null, updated_at: null,
  };

  it('asks for the day itself, with from/to for an API that does not know it', async () => {
    const { client, get } = clientFor({ '/events': page([event], null, { day: '2026-12-24' }), '/tasks': page([wireTask('a')]), ...NAMES });
    const { data } = await call(workelShowDay, client, { date: '2026-12-24', assignee_id: 'me' }, ALL);

    expect(get.mock.calls.find(([path]) => path === '/events')?.[1]).toMatchObject({ day: '2026-12-24', from: '2026-12-24', to: '2026-12-24' });
    expect(get.mock.calls.find(([path]) => path === '/tasks')?.[1]).toMatchObject({ due_after: '2026-12-23', due_before: '2026-12-25', assignee_id: 'me' });
    expect(data.events).toEqual([expect.objectContaining({ title: 'Standup', start_time: '09:00' })]);
    expect(data).not.toHaveProperty('repeats_missing');
    expect(data.total).toBe(1);
  });

  it('says so when the API could not include repeating events', async () => {
    const { client } = clientFor({ '/events': page([event]) });
    const { data } = await call(workelShowDay, client, { date: '2026-12-24' });

    expect(data.repeats_missing).toBe(true);
    // No read:tasks: the day still shows, without a tasks list.
    expect(data).not.toHaveProperty('tasks');
  });
});
