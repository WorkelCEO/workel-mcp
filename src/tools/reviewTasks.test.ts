import { z } from 'zod';
import type { WorkelApiClient } from '../api/client';
import type { ToolContext } from './defineTool';
import { workelReviewTasks } from './reviewTasks';

const page = (data: unknown[]) => ({ data, meta: { next_cursor: null } });
const ROUTES: Record<string, unknown> = {
  '/projects': page([{ id: 'p1', name: 'Website', emoji: '🚀' }, { id: 'p2', name: 'Hiring' }]),
  '/projects/p1': { data: { id: 'p1', name: 'Website' } },
  '/projects/p1/cards': page([{ id: 'c1', name: 'To do', is_done: false, order: 0 }]),
  '/members': page([{ id: 'u1', name: 'Ana', email: 'ana@example.test' }]),
};
const ALL: ToolContext = { can: () => true };

async function review(args: Record<string, unknown>, context: ToolContext = ALL, routes = ROUTES) {
  const post = jest.fn();
  const get = jest.fn(async (path: string) => {
    if (!(path in routes)) throw new Error(`unexpected GET ${path}`);
    return { data: routes[path] };
  });
  const tool = workelReviewTasks({ get, post } as unknown as WorkelApiClient);
  const result = await tool.handler(z.object(tool.inputSchema).parse({ tasks: [{ title: 'One' }], ...args }), context);
  expect(post).not.toHaveBeenCalled();
  return result.structuredContent as Record<string, any>;
}

it('returns the draft whole, with names for the card, and creates nothing', async () => {
  const tasks = [{ title: 'Write copy', description: 'All of it', due_date: '2026-12-30', due_time: '15:00', assignee_ids: ['u1'] }];
  expect(await review({ project_id: 'p1', column_id: 'c1', tasks })).toMatchObject({
    card: 'review', can_create: true, created: false, tasks, assignees: { u1: 'Ana' },
    project: { id: 'p1', name: 'Website' }, column: { id: 'c1', name: 'To do' },
  });
});

it('gives every draft a key of its own', async () => {
  const [a, b] = [await review({ project_id: 'p1' }), await review({ project_id: 'p1' })];
  expect(a.draft_id).not.toBe(b.draft_id);
  expect(Date.parse(a.drafted_at)).not.toBeNaN();
});

it('offers projects to pick from only when none was given', async () => {
  expect((await review({})).projects).toEqual([{ id: 'p1', name: 'Website', emoji: '🚀' }, { id: 'p2', name: 'Hiring', emoji: null }]);
  expect(await review({ project_id: 'p1' })).not.toHaveProperty('projects');
  expect(await review({ new_project_name: 'Launch' })).toMatchObject({ new_project_name: 'Launch' });
});

it('refuses a draft whose Create button could only fail', async () => {
  await expect(review({ project_id: 'p1', new_project_name: 'x' })).rejects.toThrow('Both');
  await expect(review({ column_id: 'c1' })).rejects.toThrow('project_id');
  await expect(review({ project_id: 'p1', column_id: 'zz' })).rejects.toThrow('not in that project');
  await expect(review({ project_id: 'nope' })).rejects.toThrow('/projects/nope');
  await expect(review({ project_id: 'p1', tasks: [{ title: 'x', assignee_ids: ['u9'] }] })).rejects.toThrow('"u9"');
  await expect(review({ project_id: 'p1', tasks: [{ title: 'x', due_time: '10:00' }] })).rejects.toThrow('due_time');
  await expect(review({ project_id: 'p1', tasks: [{ title: 'x', due_date: '2026-02-31' }] })).rejects.toThrow('real calendar day');
  await expect(review({}, ALL, { ...ROUTES, '/projects': page([]) })).rejects.toThrow('no project');
  await expect(review({ new_project_name: 'x' }, { can: (tool) => tool !== 'workel_create_project' })).rejects.toThrow('write:projects');
});

it('works without the scopes that only supply names', async () => {
  const out = await review({ project_id: 'p1', tasks: [{ title: 'x', assignee_ids: ['u1'] }] }, { can: (tool) => tool === 'workel_create_tasks' }, {});
  expect(out).toMatchObject({ project: { id: 'p1', name: null }, assignees: {} });
});
