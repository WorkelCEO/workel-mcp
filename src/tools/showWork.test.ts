import { z } from 'zod';
import type { WorkelApiClient } from '../api/client';
import type { WireTask } from '../api/types';
import type { ToolContext, ToolFactory } from './defineTool';
import { workelReviewMessage } from './reviewMessage';
import { pickedChoices, workelShowFollowUps, workelShowFormResults, workelShowHours } from './showMine';
import { workelShowLateTasks, workelShowProjectStatus, workelShowTeamLoad } from './showWork';

type Query = Record<string, string | number | boolean | undefined>;
type Answer = unknown | ((query: Query) => unknown);

const TODAY = '2026-12-24';
const ALL: ToolContext = { can: () => true };
const without = (...tools: string[]): ToolContext => ({ can: (tool) => !tools.includes(tool) });
const page = (data: unknown[], next: string | null = null) => ({ data, meta: { next_cursor: next } });
const ME = { '/me': { user: { id: 'u1', name: 'Ana' } } };
const NAMES = {
  '/projects': page([{ id: 'p1', name: 'Website', emoji: '🚀' }, { id: 'p2', name: 'Hiring' }]),
  '/members': page(['Ana', 'Tom', 'Priya', 'Sam'].map((name, i) => ({ id: `u${i + 1}`, name, email: `${name}@example.test` }))),
};

function task(id: string, over: Partial<WireTask> = {}): WireTask {
  return {
    id, title: `Task ${id}`, description: 'long text', project_id: 'p1', card: { id: 'c1', name: 'To do', is_done: false },
    priority: null, due_date: null, due_time: null, progress: 0, completed: false, assignee_ids: [],
    created_at: null, updated_at: null, parent_task_id: null, url: `https://app.test/t/${id}`, ...over,
  };
}

async function call(factory: ToolFactory, routes: Record<string, Answer>, args: Record<string, unknown>, context = ALL) {
  const get = jest.fn(async (path: string, query: Query = {}) => {
    const answer = routes[path];
    if (answer === undefined) throw new Error(`unexpected GET ${path}`);
    return { data: typeof answer === 'function' ? (answer as (q: Query) => unknown)(query) : answer };
  });
  const tool = factory({ get } as unknown as WorkelApiClient);
  const result = await tool.handler(z.object(tool.inputSchema).parse(args), context);
  return { data: result.structuredContent as Record<string, any>, text: result.content[0].text as string, get };
}
const queryOf = (get: jest.Mock, path: string) => get.mock.calls.find(([one]) => one === path)?.[1];

describe('workel_show_late_tasks', () => {
  it('asks for the person\'s own unfinished tasks due before today, the latest missed first', async () => {
    const tasks = [task('old', { due_date: '2026-12-01' }), task('new', { due_date: '2026-12-23', assignee_ids: ['u1'] })];
    const { data, get } = await call(workelShowLateTasks, { '/tasks': page(tasks), ...NAMES }, { today: TODAY });

    expect(queryOf(get, '/tasks')).toMatchObject({ due_before: TODAY, completed: false, assignee_id: 'me' });
    expect(data.tasks.map((one: any) => one.id)).toEqual(['new', 'old']);
    expect(data.tasks[0]).toMatchObject({ project: 'Website', emoji: '🚀', assignees: [] });
  });

  it('says whose each task is when it shows everyone\'s', async () => {
    const tasks = [task('a', { due_date: '2026-12-23', assignee_ids: ['u2'] })];
    const { data, get } = await call(workelShowLateTasks, { '/tasks': page(tasks), ...NAMES }, { today: TODAY, assignee_id: 'anyone' });

    expect(queryOf(get, '/tasks')?.assignee_id).toBeUndefined();
    expect(data.tasks[0].assignees).toEqual(['Tom']);
  });
});

describe('workel_show_team_load', () => {
  const due = (id: string, day: string | null, ...who: string[]) => task(id, { due_date: day, assignee_ids: who });
  const load = (tasks: WireTask[], context = ALL, next: string | null = null) =>
    call(workelShowTeamLoad, { '/tasks': page(tasks, next), ...ME, ...NAMES }, { today: TODAY }, context);

  it('sorts people into the states the Team page uses', async () => {
    const { data } = await load([
      due('1', '2026-12-23', 'u1'),
      due('2', '2026-12-24', 'u2'), due('3', '2026-12-25', 'u2'), due('4', '2026-12-25', 'u2'),
      due('5', '2026-12-28', 'u3'), due('6', '2026-12-30', 'u3'), due('7', '2026-12-31', 'u4'),
    ]);

    expect(Object.fromEntries(data.people.map((one: any) => [one.name, [one.state, one.due_week]]))).toEqual({
      Ana: ['late', 0], Tom: ['at_risk', 3], Priya: ['on_track', 2], Sam: ['room', 0],
    });
  });

  it('suggests at most two tasks, only ones that belong to that person alone and are due soon', async () => {
    const { data } = await load([
      due('shared', '2026-12-20', 'u2', 'u3'), due('b', '2026-12-22', 'u2'), due('a', '2026-12-21', 'u2'), due('c', '2026-12-23', 'u2'),
      due('far', '2027-03-01', 'u2'), due('x', '2026-12-28', 'u3'), due('y', '2026-12-28', 'u3'),
    ]);

    expect(data.suggestion).toMatchObject({ from: { name: 'Tom' }, to: { name: 'Sam' } });
    expect(data.suggestion.tasks.map((one: any) => one.id)).toEqual(['a', 'b']);
  });

  it('never offers the person asking somebody else\'s work, nor anything from a partial count', async () => {
    const tasks = [due('a', '2026-12-20', 'u2'), ...['u3', 'u4'].flatMap((who) => [due(who + '1', '2026-12-28', who), due(who + '2', '2026-12-28', who)])];

    expect((await load(tasks)).data).not.toHaveProperty('suggestion');
    expect((await load(tasks.slice(0, 1), ALL, 'more')).data).not.toHaveProperty('suggestion');
  });

  it('keeps emails out, and names the scope it lacks', async () => {
    expect((await load([])).text).not.toContain('example.test');
    await expect(load([], without('workel_list_members'))).rejects.toThrow('read:members');
  });
});

describe('workel_show_project_status', () => {
  const status = (open: WireTask[], finished: WireTask[], context = ALL) => call(workelShowProjectStatus, {
    '/projects/p1': { data: { id: 'p1', name: 'Website' } },
    '/tasks': (q: Query) => page(q.completed ? finished : open),
    ...NAMES,
  }, { project_id: 'p1', today: TODAY }, context);

  it('counts done, late and next, without subtasks, and lists what was finished lately', async () => {
    const done = { completed: true, progress: 100 };
    const { data } = await status(
      [task('late', { due_date: '2026-12-23' }), task('today', { due_date: TODAY }), task('undated'), task('sub', { parent_task_id: 'late' })],
      [task('f1', { ...done, completed_at: '2026-12-22T10:00:00Z' }), task('f2', { ...done, completed_at: '2026-10-01T10:00:00Z' }), task('f3', done)],
    );

    expect(data).toMatchObject({ title: 'Website', emoji: null, done: 3, open: 3, late: 1, next: 2, finished_lately: 1, can_save: true });
    expect(data.next_tasks.map((one: any) => one.id)).toEqual(['today', 'undated']);
    expect(data.finished_tasks.map((one: any) => one.id)).toEqual(['f1']);
  });

  it('names the scope it lacks', async () => {
    await expect(status([], [], without('workel_get_project'))).rejects.toThrow('read:projects');
  });
});

describe('workel_show_follow_ups', () => {
  const contact = (id: string, on: string, owner: string) => ({
    id, name: `Contact ${id}`, company: null, owner: { id: owner, name: 'x' }, emails: [{ value: 'secret@example.test' }], phones: [],
    follow_up: { on, note: 'Call back' }, last_contact: null,
  });
  const routes = { '/contacts': page([contact('b', TODAY, 'u2'), contact('a', '2026-12-20', 'u1')]), ...ME };

  it('puts the longest waiting first and leaves emails out', async () => {
    const { data, text, get } = await call(workelShowFollowUps, routes, { today: TODAY });

    expect(queryOf(get, '/contacts')).toMatchObject({ follow_up_before: TODAY });
    expect(data.contacts.map((one: any) => one.id)).toEqual(['a', 'b']);
    expect(text).not.toContain('example.test');
  });

  it('keeps to the person\'s own contacts, and further ahead, on request', async () => {
    const { data, get } = await call(workelShowFollowUps, routes, { today: TODAY, by: '2026-12-31', mine: true });

    expect(queryOf(get, '/contacts')).toMatchObject({ follow_up_before: '2026-12-31' });
    expect(data.contacts.map((one: any) => one.id)).toEqual(['a']);
  });
});

describe('workel_show_hours', () => {
  const routes = { '/time-entries': page([{ started_at: '2026-12-14T14:00:00Z', duration_seconds: 3600, running: false, project_id: 'p1' }]), '/tasks': page([task('a')]), ...ME, ...NAMES };

  it('reads only the person\'s own time, a day past each end for other time zones', async () => {
    const { data, get } = await call(workelShowHours, routes, { from: '2026-12-14' });

    expect(queryOf(get, '/time-entries')).toMatchObject({ user_id: 'u1', from: '2026-12-13', to: '2026-12-22' });
    expect(data.entries).toEqual([{ started_at: '2026-12-14T14:00:00Z', seconds: 3600, running: false, project: 'Website', emoji: '🚀' }]);
    expect(data.tasks).toHaveLength(1);
  });

  it('refuses rather than show everyone\'s time when it cannot tell who is asking', async () => {
    await expect(call(workelShowHours, { ...routes, '/me': { user: null } }, { from: '2026-12-14' })).rejects.toThrow('no person');
  });

  it('offers no tasks where time cannot be logged', async () => {
    expect((await call(workelShowHours, routes, { from: '2026-12-14' }, without('workel_log_time'))).data).toMatchObject({ can_log: false, tasks: [] });
  });
});

describe('workel_show_form_results', () => {
  const questions = [
    { id: 'q1', label: 'Source', type: 'single_select', options: ['A friend', 'Search', 'Other'] },
    { id: 'q2', label: 'Ease', type: 'rating' },
    { id: 'q3', label: 'Uses', type: 'multi_select', options: ['Chat', 'Calendar, tasks'] },
    { id: 'q4', label: 'Improve', type: 'long_text' },
    { id: 'q5', label: 'Email', type: 'email' },
    { id: 'q6', label: 'Unanswered', type: 'yes_no' },
  ];
  const response = (answers: Record<string, string>) => ({
    id: 'r', submitted_at: '2026-12-23T10:00:00Z', respondent: { name: 'Dana', email: 'dana@example.test' },
    answers: Object.entries(answers).map(([question_id, answer]) => ({ question_id, answer })),
  });

  it('counts choices and ratings, quotes written answers, and leaves emails out', async () => {
    const { data, text } = await call(workelShowFormResults, {
      '/forms/f1': { data: { id: 'f1', title: 'Feedback', status: 'live', response_count: 3, questions } },
      '/forms/f1/responses': page([
        response({ q1: 'Search', q2: '5 / 5', q3: 'Chat, Calendar, tasks', q4: 'More colours', q5: 'dana@example.test' }),
        response({ q1: 'Search', q2: '4 / 5', q3: 'Calendar, tasks' }),
        response({ q1: 'A friend', q2: '4 / 5' }),
      ]),
    }, { form_id: 'f1' });

    expect(data).toMatchObject({ read: 3, total: 3, more_questions: 0 });
    expect(data.questions.map((one: any) => one.label)).toEqual(['Source', 'Ease', 'Uses', 'Improve']);
    expect(data.questions[0].options).toEqual([{ label: 'Search', count: 2 }, { label: 'A friend', count: 1 }, { label: 'Other', count: 0 }]);
    expect(data.questions[1]).toMatchObject({ average: 4.3, top: 5 });
    expect(data.questions[2]).toMatchObject({ answered: 2, several: true, options: [{ label: 'Calendar, tasks', count: 2 }, { label: 'Chat', count: 1 }] });
    expect(data.questions[3].comments).toEqual([{ text: 'More colours', name: 'Dana', at: '2026-12-23T10:00:00Z' }]);
    expect(text).not.toContain('example.test');
  });

  it('splits several choices by the form\'s own list, and by commas without one', () => {
    expect(pickedChoices('Tea, green, Tea', ['Tea', 'Tea, green'])).toEqual(['Tea, green', 'Tea']);
    expect(pickedChoices('Tea, Coffee')).toEqual(['Tea', 'Coffee']);
  });
});

describe('workel_review_message', () => {
  const chats = [{ id: 'h1', name: null, project_id: 'p1' }, { id: 'h2', name: 'Hiring talk', project_id: 'p2' }];
  const routes = { '/chats': (q: Query) => page(chats.filter((one) => q.project_id === undefined || one.project_id === q.project_id)), ...NAMES };
  const review = (args: Record<string, unknown>, context = ALL) => call(workelReviewMessage, routes, { text: ' Hello ', ...args }, context);

  it('finds a project\'s chat, names it after the project, and gives each draft its own key', async () => {
    const [a, b] = [await review({ project_id: 'p1' }), await review({ project_id: 'p1' })];

    expect(a.data).toMatchObject({ card: 'message', can_send: true, sent: false, text: 'Hello', chat: { id: 'h1', name: 'Website', emoji: '🚀' }, chats: [] });
    expect(a.data.draft_id).not.toBe(b.data.draft_id);
  });

  it('chooses no chat by itself when none was named', async () => {
    const { data } = await review({});
    expect(data).not.toHaveProperty('chat');
    expect(data.chats.map((one: any) => one.id)).toEqual(['h2', 'h1']);
  });

  it('drafts a direct message to a member, found on whichever page, and to nobody else', async () => {
    const members = { '/members': (q: Query) => (q.cursor === undefined ? { ...page([{ id: 'u1', name: 'Ada' }]), meta: { next_cursor: 'n' } } : page([{ id: 'u9', name: 'Sam' }])) };
    const draft = (args: Record<string, unknown>, context = ALL) => call(workelReviewMessage, { ...routes, ...members }, { text: 'Hello', ...args }, context);

    expect((await draft({ user_id: 'u9' })).data).toMatchObject({ card: 'message', can_send: true, person: { id: 'u9', name: 'Sam' }, chats: [] });
    // Allowed to post in project chats only: the card shows the draft without a Send button.
    expect((await draft({ user_id: 'u9' }, without('workel_send_direct_message'))).data.can_send).toBe(false);
    await expect(draft({ user_id: 'stranger' })).rejects.toThrow('not a member');
    await expect(draft({ user_id: 'u9', project_id: 'p1' })).rejects.toThrow('not both');
    await expect(draft({ user_id: 'u9' }, without('workel_list_members'))).rejects.toThrow('read:members');
  });

  it('refuses a chat it cannot see, and a connection that cannot look', async () => {
    await expect(review({ chat_id: 'nope' })).rejects.toThrow('workel_list_chats');
    await expect(review({ project_id: 'p9' })).rejects.toThrow('no project chat');
    await expect(review({}, without('workel_list_chats'))).rejects.toThrow('read:chat');
  });
});
