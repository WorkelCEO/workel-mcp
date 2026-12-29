/**
 * The five permissions of 2026-12-29: answering bookings, changing projects,
 * making forms, starting group chats, and the Trash. Each test drives the real
 * client over a mocked fetch, so what is asserted is what goes on the wire.
 */

import { z } from 'zod';
import { createWorkelApiClient, type FetchLike, type SleepLike } from '../api/client';
import {
  workelAcceptBooking,
  workelDeclineBooking,
  workelListBookingTimes,
  workelRescheduleBooking,
} from './answerBookings';
import { workelDeleteProjectColumn, workelUpdateProject, workelUpdateProjectColumn } from './changeProject';
import type { ToolDescriptor, ToolFactory } from './defineTool';
import { workelDeleteItem, workelRestoreItem } from './trash';
import { workelAddGroupChatMembers, workelCreateGroupChat, workelListGroupChats } from './workel_group_chats';
import { workelListProjects } from './workel_projects';
import { workelCreateForm, workelUpdateForm } from './writeForms';

const BASE = 'https://api.test/api/public/v1';

function setup(factory: ToolFactory, status: number, body?: unknown) {
  const fetchMock = jest.fn(async () => new Response(body === undefined ? null : JSON.stringify(body), { status }));
  const tool = factory(
    createWorkelApiClient({
      baseUrl: BASE,
      apiKey: 'wk_test_key',
      fetch: fetchMock as unknown as FetchLike,
      sleep: jest.fn() as unknown as SleepLike,
    })
  );
  const sent = () => {
    const [url, init] = (fetchMock.mock.calls as unknown as [string, RequestInit][])[0];
    return {
      line: `${init.method ?? 'GET'} ${url.replace(BASE, '')}`,
      body: init.body === undefined ? undefined : JSON.parse(init.body as string),
    };
  };
  return { tool, fetchMock, sent };
}

/** Runs a tool the way the server does: arguments through its own schema first. */
const call = (tool: ToolDescriptor, args: Record<string, unknown>) =>
  tool.handler(z.object(tool.inputSchema).parse(args));
const accepts = (tool: ToolDescriptor, args: Record<string, unknown>) =>
  z.object(tool.inputSchema).safeParse(args).success;

const BOOKING = {
  id: 'b1', status: 'confirmed', type: null, starts_at: null, ends_at: null, note: null, event_id: null,
  guest: { name: 'Ana', email: 'ana@example.test', time_zone: null }, cancelled_by: null, cancel_reason: null, created_at: null,
};
const PROJECT = { id: 'p1', name: 'Launch', description: null, archived: true, created_at: null, updated_at: null };
const FORM = {
  id: 'f1', title: 'Intake', description: null, status: 'draft', response_count: 0, last_response_at: null,
  questions: [], url: 'https://x.test/f/a', edit_url: 'https://x.test/forms/f1', created_at: null, updated_at: null,
};
const GROUP = { id: 'c1', name: 'Launch', members: [{ id: 'u1', name: 'Sam' }], created_at: null };

describe('what each tool sends', () => {
  it.each<[string, ToolFactory, Record<string, unknown>, unknown, string, unknown]>([
    ['accept', workelAcceptBooking, { id: 'b/1' }, BOOKING, 'POST /bookings/b%2F1/accept', {}],
    ['decline', workelDeclineBooking, { id: 'b1', reason: 'Away' }, BOOKING, 'POST /bookings/b1/decline', { reason: 'Away' }],
    ['reschedule', workelRescheduleBooking, { id: 'b1', starts_at: '2026-10-06T14:00:00Z' }, BOOKING, 'POST /bookings/b1/reschedule', { starts_at: '2026-10-06T14:00:00Z' }],
    ['archive', workelUpdateProject, { id: 'p1', archived: true }, PROJECT, 'PATCH /projects/p1', { archived: true }],
    ['clear a description', workelUpdateProject, { id: 'p1', description: null }, PROJECT, 'PATCH /projects/p1', { description: null }],
    ['move a column', workelUpdateProjectColumn, { project_id: 'p1', column_id: 'k1', position: 2 }, { id: 'k1', name: 'Doing', is_done: false, order: 2 }, 'PATCH /projects/p1/cards/k1', { position: 2 }],
    ['add people', workelAddGroupChatMembers, { id: 'c1', user_ids: ['u2'] }, GROUP, 'POST /group-chats/c1/members', { user_ids: ['u2'] }],
    ['change a form', workelUpdateForm, { id: 'f1', update_questions: [{ id: 'q1', required: false, after: 'start' }] }, FORM, 'PATCH /forms/f1', { update_questions: [{ id: 'q1', required: false, after: 'start' }] }],
    ['restore', workelRestoreItem, { type: 'doc', id: 'd1' }, { id: 'd1', name: 'Plan', deleted: false }, 'POST /docs/d1/restore', {}],
  ])('%s', async (_, factory, args, data, line, body) => {
    const { tool, sent } = setup(factory, 200, { data });
    const result = await call(tool, args);
    expect(result.isError).toBeFalsy();
    expect(sent()).toEqual({ line, body });
  });

  it('reads the times of a booking and the archived projects', async () => {
    const times = setup(workelListBookingTimes, 200, { data: { time_zone: 'UTC', times: [] } });
    await call(times.tool, { id: 'b1', from: '2026-10-05', to: '2026-10-06' });
    expect(times.sent().line).toBe('GET /bookings/b1/times?from=2026-10-05&to=2026-10-06');

    const archived = setup(workelListProjects, 200, { data: [PROJECT], meta: { next_cursor: null } });
    const result = await call(archived.tool, { archived: true });
    expect(archived.sent().line).toContain('archived=true');
    expect(result.structuredContent).toMatchObject({ items: [{ id: 'p1', archived: true }] });
  });
});

describe('changing nothing', () => {
  it.each<[string, ToolFactory, Record<string, unknown>]>([
    ['a project', workelUpdateProject, { id: 'p1' }],
    ['a column', workelUpdateProjectColumn, { project_id: 'p1', column_id: 'k1' }],
    ['a form', workelUpdateForm, { id: 'f1' }],
  ])('is refused here, before it is sent: %s', async (_, factory, args) => {
    const { tool, fetchMock } = setup(factory, 200, { data: {} });
    expect((await call(tool, args)).isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('forms', () => {
  it('is created with its questions, and hands back both links', async () => {
    const { tool, sent } = setup(workelCreateForm, 201, { data: FORM });
    const questions = [{ type: 'single_select', label: 'Budget', options: ['Under 5k', 'Over 5k'], required: true }];
    const result = await call(tool, { title: 'Intake', questions, idempotency_key: 'k' });
    expect(sent()).toEqual({ line: 'POST /forms', body: { title: 'Intake', questions } });
    expect(result.structuredContent).toMatchObject({ url: FORM.url, edit_url: FORM.edit_url, replayed: false });
  });

  it('refuses a question type Workel does not have, and a misspelled setting', () => {
    const { tool } = setup(workelCreateForm, 201, { data: FORM });
    expect(accepts(tool, { title: 'A', questions: [{ type: 'essay', label: 'Q' }] })).toBe(false);
    expect(accepts(tool, { title: 'A', questions: [{ type: 'short_text', label: 'Q', mandatory: true }] })).toBe(false);
  });
});

describe('group chats', () => {
  it('says when the group was made but its first message was not sent', async () => {
    const { tool } = setup(workelCreateGroupChat, 201, { data: GROUP, meta: { message_sent: false } });
    const result = await call(tool, { name: 'Launch', user_ids: ['u1'], text: 'Hello' });
    expect(result.structuredContent).toMatchObject({ id: 'c1', message_sent: false });
  });

  it('lists names and people', async () => {
    const { tool, sent } = setup(workelListGroupChats, 200, { data: [GROUP], meta: { next_cursor: null } });
    expect((await call(tool, {})).structuredContent).toMatchObject({ items: [GROUP], next_cursor: null });
    expect(sent().line).toBe('GET /group-chats?limit=25');
  });
});

describe('deleting', () => {
  it('always sends the name the person was told, and says it can come back', async () => {
    const { tool, sent } = setup(workelDeleteItem, 200, { data: { id: 't1', name: 'Write copy', deleted: true, can_restore: true } });
    expect(accepts(tool, { type: 'task', id: 't1' })).toBe(false);
    expect(accepts(tool, { type: 'task', id: 't1', name: '  ' })).toBe(false);
    expect(accepts(tool, { type: 'project', id: 'p1', name: 'Launch' })).toBe(false);

    const result = await call(tool, { type: 'task', id: 't1', name: 'Write copy' });
    expect(sent().line).toBe('DELETE /tasks/t1?name=Write+copy');
    expect(result.structuredContent).toEqual({ type: 'task', id: 't1', name: 'Write copy', deleted: true, can_restore: true });
  });

  it('says nothing was deleted when the name is not that item\'s', async () => {
    const { tool } = setup(workelDeleteItem, 409, { error: { type: 'invalid_request_error', code: 'name_mismatch', message: 'x', request_id: 'r' } });
    await expect(call(tool, { type: 'note', id: 'n1', name: 'Bank' })).rejects.toThrow(/Nothing was deleted/);
  });

  it('removes a column, which answers with no body', async () => {
    const { tool, sent } = setup(workelDeleteProjectColumn, 204);
    const result = await call(tool, { project_id: 'p1', column_id: 'k1' });
    expect(sent().line).toBe('DELETE /projects/p1/cards/k1');
    expect(result.structuredContent).toEqual({ deleted: true, id: 'k1', project_id: 'p1' });
  });
});

it('marks everything that reaches other people or takes something away, so apps ask first', () => {
  const ask = [
    workelAcceptBooking, workelDeclineBooking, workelRescheduleBooking, workelUpdateProject, workelUpdateProjectColumn,
    workelDeleteProjectColumn, workelUpdateForm, workelCreateGroupChat, workelAddGroupChatMembers, workelDeleteItem,
  ];
  for (const factory of ask) {
    const { tool } = setup(factory, 200);
    expect(`${tool.name} ${tool.annotations?.destructiveHint}`).toBe(`${tool.name} true`);
  }
});
