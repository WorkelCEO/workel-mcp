import type { WorkelApiClient } from '../api/client';
import { workelReviewAutomation, workelCreateAutomation } from './automations';
import type { ToolContext, ToolFactory } from './defineTool';
import { workelShowClient } from './showClient';
import { workelShowDay, workelShowTasks } from './show';
import { workelShowChanges, workelUndoChanges } from './undo';
import { workelGetCall, workelReviewCall, workelTranscribeCall } from './workel_calls';
import { workelDraftMailReply, workelShowMail } from './workel_mail';
import { workelAddSheetRows, workelReviewSheetRows, workelUpdateSheetCells } from './workel_sheets';

type Answer = (path: string, sent?: unknown) => unknown;

function api(answer: Answer) {
  const reply = jest.fn(async (path: string, sent?: unknown) => ({ data: answer(path, sent), requestId: null, replayed: false }));
  return { client: { get: reply, post: reply, patch: reply } as unknown as WorkelApiClient, reply };
}
const ALL: ToolContext = { can: () => true };
const without = (...names: string[]): ToolContext => ({ can: (name) => !names.includes(name) });

async function run(factory: ToolFactory, answer: Answer, args: Record<string, unknown>, context: ToolContext = ALL) {
  const { client, reply } = api(answer);
  const result = await factory(client).handler(args, context);
  return { out: result.structuredContent as Record<string, any>, reply };
}

const call = (text: string | null, status = 'ready') => ({
  data: { id: '7', title: 'Call with Northwind', started_at: '2026-12-30T15:00:00Z', duration_seconds: 1920, transcript_status: status,
    transcript: { status, text, partial: false, reason: null } },
});

describe('calls', () => {
  it('hands a long call over in parts, with nothing lost between them', async () => {
    const text = 'a'.repeat(30_000) + 'b'.repeat(10);
    const first = (await run(workelGetCall, () => call(text), { id: '7', from: 0 })).out;
    expect(first.transcript.next_from).toBe(30_000);
    const second = (await run(workelGetCall, () => call(text), { id: '7', from: first.transcript.next_from })).out;
    expect(first.transcript.text + second.transcript.text).toBe(text);
    expect(second.transcript.next_from).toBeNull();
  });

  it('says it is on its way when a call is being written down', async () => {
    const { out, reply } = await run(workelTranscribeCall, () => call(null, 'hearing'), { id: 'a/b' });
    expect(reply).toHaveBeenCalledWith('/calls/a%2Fb/transcript', {});
    expect(out.transcript).toMatchObject({ status: 'hearing', text: null, next_from: null });
  });

  const review = { call_id: '7', summary: 'You agreed on **one thing**.', new_project_name: 'Launch', tasks: [{ title: 'Send the plan' }] };

  it('opens the draft with the call, and never repeats what was said on it', async () => {
    const { out } = await run(workelReviewCall, (path) => (path.startsWith('/calls') ? call('secret words') : { data: [], meta: { next_cursor: null } }), review);
    expect(out).toMatchObject({ card: 'call_review', created: false, title: 'Call with Northwind', call: { id: '7', duration_seconds: 1920 }, tasks: review.tasks });
    expect(out.draft_id).toBeTruthy();
    expect(JSON.stringify(out)).not.toContain('secret words');
  });

  it('names the scope it lacks', async () => {
    await expect(run(workelReviewCall, () => call('x'), review, without('workel_get_call'))).rejects.toThrow('read:calls');
  });
});

describe('automations', () => {
  const rule = { name: 'Late tasks', trigger: { type: 'on_schedule', every: 'week', weekday: 1, time: '09:00' }, match: 'all', conditions: [],
    steps: [{ type: 'chat', chat_id: 'c', text: 'Late: {late_tasks}' }] };
  const words = { when: 'Every Monday at 9:00 AM', only_if: [], any: false, then: ['Post in Launch'] };

  it('only previews, and keeps the rule as given for the button', async () => {
    const { out, reply } = await run(workelReviewAutomation, () => ({ data: { words, rule: {}, recent: null } }), rule);
    expect(reply.mock.calls.map(([path]) => path)).toEqual(['/automations/preview']);
    expect(out).toMatchObject({ card: 'automation', created: false, can_create: true, words, rule });
  });

  it('keeps the fields of a trigger and a step, which differ by type', () => {
    const { client } = api(() => null);
    const { trigger, steps } = workelReviewAutomation(client).inputSchema;
    expect(trigger.parse(rule.trigger)).toEqual(rule.trigger);
    expect(steps.parse(rule.steps)).toEqual(rule.steps);
  });

  it('sends the draft\'s key, so that two presses make one rule', async () => {
    const { reply } = await run(workelCreateAutomation, () => ({ data: { id: 'a' } }), { ...rule, idempotency_key: 'draft' });
    expect(reply).toHaveBeenCalledWith('/automations', { ...rule, sentence: undefined }, { idempotencyKey: 'draft' });
  });
});

describe('one client', () => {
  it('leaves out email addresses and phones, and passes on a part it may not read as null', async () => {
    const contact = { id: 'm', name: 'Maya Chen', job_title: null, company: { id: 'n', name: 'Northwind' }, emails: [{ value: 'maya@x.example' }],
      phones: [{ value: '555' }], follow_up: { on: '2026-12-28', note: 'Price' }, last_contact: null, notes: null, history: [] };
    const { out } = await run(workelShowClient, () => ({ data: { contact, projects: [], tasks: null, time: null, bookings: null, form_answers: null } }), { id: 'm' });
    expect(out).toMatchObject({ card: 'client', tasks: null, contact: { company: 'Northwind', follow_up_on: '2026-12-28' } });
    expect(JSON.stringify(out)).not.toMatch(/maya@|555/);
  });
});

describe('undo', () => {
  it('asks for the last request only, unless told otherwise', async () => {
    const none = () => ({ data: [], meta: { next_cursor: null } });
    expect((await run(workelShowChanges, none, { latest: true })).reply).toHaveBeenCalledWith('/changes', { latest: true });
    expect((await run(workelShowChanges, none, { latest: false })).reply).toHaveBeenCalledWith('/changes', {});
  });

  it('passes on what was kept', async () => {
    const results = [{ id: 1, task_id: 't', title: 'A', undone: false, note: 'It was changed again since.' }];
    expect((await run(workelUndoChanges, () => ({ data: results }), { ids: [1] })).out).toEqual({ results });
  });
});

describe('sheets', () => {
  const sheet = (path: string, sent: any) => {
    const all = [['Item', 'Spent'], ['Design', 10], ['Copy', 5], ['Total', 15]].map(([A, B], i) => ({ row: i + 1, cells: { A, B } }));
    return { data: { id: 's', name: 'Budget', can_edit: true, revision: 4, url: 'https://x.example', tab: { id: '1', name: 'One' },
      tabs: [{ id: '1', name: 'One', last_row: 4 }], rows: all.slice(sent.from_row - 1, sent.from_row - 1 + sent.rows), not_calculated: [], formulas: {} } };
  };

  it('shows the new row where it would go, with the rows around it, and changes nothing', async () => {
    const { out, reply } = await run(workelReviewSheetRows, sheet, { id: 's', rows: [['Photos', 3]], before_row: 4 });
    expect(out).toMatchObject({ card: 'sheet_rows', at: 4, last_row: 4, added: false, new_rows: [['Photos', 3]], sheet: { revision: 4 } });
    expect(out.head.cells.A).toBe('Item');
    expect(out.rows.map((row: any) => row.row)).toEqual([2, 3, 4]);
    expect(reply.mock.calls.every(([path]) => path === '/sheets/s')).toBe(true);
  });

  it('goes after the last row when no place, or one past the end, is given', async () => {
    expect((await run(workelReviewSheetRows, sheet, { id: 's', rows: [['x']] })).out.at).toBe(5);
    expect((await run(workelReviewSheetRows, sheet, { id: 's', rows: [['x']], before_row: 90 })).out.at).toBe(5);
  });

  it('says before the card that the person cannot change that sheet', async () => {
    const locked = (path: string, sent: any) => ({ data: { ...sheet(path, sent).data, can_edit: false } });
    await expect(run(workelReviewSheetRows, locked, { id: 's', rows: [['x']] })).rejects.toThrow('not change it');
  });

  it('sends the revision, and one key per draft', async () => {
    const { reply } = await run(workelAddSheetRows, () => ({ data: {} }), { id: 's', rows: [['x']], revision: 4, idempotency_key: 'k' });
    expect(reply).toHaveBeenCalledWith('/sheets/s/rows', { rows: [['x']], tab: undefined, before_row: undefined, revision: 4 }, { idempotencyKey: 'k' });
  });

  it('takes only names of cells', () => {
    const { cells } = workelUpdateSheetCells(api(() => null).client).inputSchema;
    expect(cells.safeParse({ C4: 1, d5: null }).success).toBe(true);
    expect(cells.safeParse({ 'C4:D5': 1 }).success).toBe(false);
  });
});

describe('mail', () => {
  const thread = { id: '1', subject: 'Price', from: { name: 'Maya', email: 'm@x.example' }, snippet: '', url: 'https://x.example', unread: true };

  it('puts each written reply beside its email, and sends none', async () => {
    const { out, reply } = await run(workelShowMail, () => ({ data: [thread, { ...thread, id: '2' }], meta: { next_cursor: null } }),
      { waiting: true, unread: false, drafts: [{ thread_id: '1', text: 'Hi' }], limit: 10 });
    expect(out.threads.map((one: any) => one.draft)).toEqual(['Hi', null]);
    expect(reply.mock.calls).toEqual([['/mail/threads', { limit: 10, cursor: undefined, q: undefined, waiting: true }]]);
  });

  it('saves a draft, never a sent email', async () => {
    const { reply } = await run(workelDraftMailReply, () => ({ data: { id: 'd', sent: false } }), { thread_id: '1', text: 'Hi', reply_all: false });
    expect(reply).toHaveBeenCalledWith('/mail/threads/1/drafts', { text: 'Hi', reply_all: false }, undefined);
  });
});

describe('the person\'s own list', () => {
  const task = (id: string, project_id: string) => ({ id, title: id, project_id, due_date: '2026-12-30', due_time: null, priority: null, completed: false,
    card_id: 'c', url: null, assignee_ids: [], assignees: [] });
  const answer = (path: string) => ({
    data: path === '/projects' ? [{ id: 'open', name: 'Launch' }, { id: 'mine', name: 'Reviews', private: true }, { id: 'inbox', name: 'x', private: true, inbox: true }]
      : path === '/tasks' ? [task('a', 'open'), task('b', 'mine'), task('c', 'inbox')] : [],
    meta: { next_cursor: null },
  });

  it.each([[workelShowTasks, { completed: false, limit: 10 }], [workelShowDay, { date: '2026-12-30', tasks: true }]])(
    'marks what only they can see', async (factory, args) => {
      const { out } = await run(factory, answer, args);
      expect(out.tasks.map((one: any) => [one.project, one.only_you])).toEqual([['Launch', undefined], ['Reviews', true], ['Your Inbox', true]]);
    });
});
