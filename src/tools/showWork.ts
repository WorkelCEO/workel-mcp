/**
 * Three cards about tasks that end in a decision rather than a list:
 * `workel_show_late_tasks` (give each a new day, or tick it off),
 * `workel_show_team_load` (who is behind, who has room, two tasks to move) and
 * `workel_show_project_status` (done, late, next; saved as a doc on request).
 * All three only read. The page (`../cards/page.ts`) makes the changes.
 *
 * `today` is an argument because only the person's own calendar knows it: this
 * server and the API both run on UTC.
 */

import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Task, WireCursorPage, WireItem, WireMember, WireProject, WireTask } from '../api/types';
import { CARD_URI } from '../cards/page';
import { defineTool, type ToolFactory } from './defineTool';
import { NOT_FOUND_NOTE, READ_ANNOTATIONS, UNTRUSTED_CONTENT_NOTE, jsonToolResult } from './conventions';
import {
  CARD_NOTE, MAX_PAGES, NOTHING_ELSE, PAGE_SIZE, byUrgency, cardBase, daySchema, readNames, readTasks, shiftDay, toCardTask,
} from './show';

const MAX_LATE = 15;
const MAX_PEOPLE = 8;
const MAX_STATUS_ROWS = 4;

/** What a card needs so that pressing the same button twice does the thing once. */
export function cardKey(): { card_id: string; made_at: string } {
  return { card_id: randomUUID(), made_at: new Date().toISOString() };
}

export const todaySchema = daySchema.describe('The current day where the person is, YYYY-MM-DD.');

export const workelShowLateTasks: ToolFactory = (client) =>
  defineTool({
    name: 'workel_show_late_tasks',
    description:
      'Show the person their late tasks on a card where they give each one a new day or tick it off, and save all of it ' +
      'at once. Use it when they want to catch up, clean up or reschedule what is overdue; use workel_show_tasks to ' +
      'only look. assignee_id is a member id, "me" (the default) or "anyone". ' +
      CARD_NOTE + UNTRUSTED_CONTENT_NOTE,
    inputSchema: {
      today: todaySchema,
      assignee_id: z.string().min(1).default('me'),
      project_id: z.string().min(1).optional(),
    },
    annotations: { ...READ_ANNOTATIONS, title: 'Show late tasks' },
    scope: 'read:tasks',
    ui: { resourceUri: CARD_URI },
    handler: async (args, context = NOTHING_ELSE) => {
      const { today, assignee_id: assignee, project_id: projectId } = args as { today: string; assignee_id: string; project_id?: string };
      const [found, names] = await Promise.all([
        readTasks(client, {
          due_before: today, completed: false, project_id: projectId, assignee_id: assignee === 'anyone' ? undefined : assignee,
        }),
        readNames(client, context, { projects: true }),
      ]);
      // The most recently missed first: those are the ones still worth a new day.
      const late = found.tasks.sort((a, b) => (b.due_date ?? '').localeCompare(a.due_date ?? '') || byUrgency(a, b));
      return jsonToolResult({
        ...cardBase('late', context),
        tasks: late.slice(0, MAX_LATE).map((task) => ({
          ...toCardTask(task, names),
          // One person's own list need not say whose it is.
          ...(assignee === 'anyone' ? {} : { assignees: [] }),
        })),
        total: late.length,
        total_is_minimum: found.atLeast,
      });
    },
  });

// --- who is busy ------------------------------------------------------------

/** The Team page's own rules (TeamWorkloadService in the Workel app), so the card and the page agree. */
const AT_RISK_SOON = 3;
const ROOM_MAX = 1;
const SUGGEST_MAX = 2;

type LoadState = 'late' | 'at_risk' | 'on_track' | 'room';

interface Load {
  id: string;
  name: string;
  open: number;
  late: number;
  due_week: number;
  state: LoadState;
}

function loadOf(member: WireMember, tasks: Task[], today: string): Load {
  const mine = tasks.filter((task) => task.assignee_ids.includes(member.id));
  const dueBy = (day: string): number => mine.filter((task) => task.due_date !== null && task.due_date >= today && task.due_date <= day).length;
  const late = mine.filter((task) => task.due_date !== null && task.due_date < today).length;
  const week = dueBy(shiftDay(today, 6));
  const state: LoadState = late > 0 ? 'late' : dueBy(shiftDay(today, 1)) >= AT_RISK_SOON ? 'at_risk' : week <= ROOM_MAX ? 'room' : 'on_track';
  return { id: member.id, name: member.name, open: mine.length, late, due_week: week, state };
}

export const workelShowTeamLoad: ToolFactory = (client) =>
  defineTool({
    name: 'workel_show_team_load',
    description:
      'Show the person how busy everyone is: open and late tasks per member, who has room, and up to two late or ' +
      'soon-due tasks they could move from the busiest person to someone with room, by pressing a button. Use it when ' +
      'they ask who is overloaded, who is free to take something, or how the team is doing. It counts tasks, not hours. ' +
      'project_id keeps it to one project. at_least means some open tasks were not read. ' +
      CARD_NOTE + UNTRUSTED_CONTENT_NOTE,
    inputSchema: { today: todaySchema, project_id: z.string().min(1).optional() },
    annotations: { ...READ_ANNOTATIONS, title: 'Show who is busy' },
    // The people need read:members, checked in the handler.
    scope: 'read:tasks',
    ui: { resourceUri: CARD_URI },
    handler: async (args, context = NOTHING_ELSE) => {
      const { today, project_id: projectId } = args as { today: string; project_id?: string };
      if (!context.can('workel_list_members')) {
        throw new Error('Showing who is busy also needs the "read:members" scope, which this connection does not have.');
      }
      const [found, members, me] = await Promise.all([
        readTasks(client, { completed: false, project_id: projectId }),
        client.get<WireCursorPage<WireMember>>('/members', { limit: PAGE_SIZE }),
        readMe(client),
      ]);
      const everyone = members.data.data.map((member) => loadOf(member, found.tasks, today));
      const weight = (one: Load): number => one.late * 2 + one.due_week;
      const busiest = [...everyone].sort((a, b) => weight(b) - weight(a) || b.open - a.open || a.name.localeCompare(b.name));

      const giver = busiest.find((one) => one.state === 'late' || one.state === 'at_risk');
      // The person asking decides who takes what, so they are never offered work themselves.
      const taker = busiest.filter((one) => one.state === 'room' && one.id !== me).sort((a, b) => a.due_week - b.due_week || a.open - b.open)[0];
      const moves = giver === undefined || taker === undefined || found.atLeast
        ? []
        : found.tasks
          // Someone else's task as well stays where it is.
          .filter((task) => task.assignee_ids.length === 1 && task.assignee_ids[0] === giver.id)
          .filter((task) => task.due_date !== null && task.due_date <= shiftDay(today, 6))
          .sort(byUrgency)
          .slice(0, SUGGEST_MAX);

      // Too many for a card: the busiest, and the ones with the most room.
      const shown = busiest.length <= MAX_PEOPLE ? busiest : [...busiest.slice(0, MAX_PEOPLE - 3), ...busiest.slice(-3)];
      return jsonToolResult({
        ...cardBase('load', context),
        can_move: context.can('workel_update_task') && context.can('workel_get_task'),
        people: shown,
        total: busiest.length,
        total_is_minimum: members.data.meta.next_cursor !== null,
        at_least: found.atLeast,
        ...(giver !== undefined && taker !== undefined && moves.length > 0
          ? {
              suggestion: {
                from: { id: giver.id, name: giver.name },
                to: { id: taker.id, name: taker.name },
                tasks: moves.map((task) => ({ id: task.id, title: task.title, url: task.url, due_date: task.due_date })),
              },
            }
          : {}),
      });
    },
  });

/** The id of the person this connection acts as. */
export async function readMe(client: Parameters<ToolFactory>[0]): Promise<string | null> {
  const me = await client.get<WireItem<{ user: { id: string } | null }>>('/me');
  return me.data.data.user?.id ?? null;
}

// --- how a project is going -------------------------------------------------

export const workelShowProjectStatus: ToolFactory = (client) =>
  defineTool({
    name: 'workel_show_project_status',
    description:
      'Show the person how a project is going: how many tasks are done, what is late, what is next and what was ' +
      'finished lately, with a button that saves it as a Workel doc to share. Use it when they ask for a status or how ' +
      'something is going; use workel_show_board for the tasks column by column. Subtasks are not counted. A count with ' +
      'its _is_minimum set was not read to the end. ' +
      CARD_NOTE + NOT_FOUND_NOTE + ' ' + UNTRUSTED_CONTENT_NOTE,
    inputSchema: { project_id: z.string().min(1), today: todaySchema },
    annotations: { ...READ_ANNOTATIONS, title: 'Show project status' },
    // The project's name needs read:projects, checked in the handler.
    scope: 'read:tasks',
    ui: { resourceUri: CARD_URI },
    handler: async (args, context = NOTHING_ELSE) => {
      const { project_id: projectId, today } = args as { project_id: string; today: string };
      if (!context.can('workel_get_project')) {
        throw new Error('Showing a project\'s status also needs the "read:projects" scope, which this connection does not have.');
      }
      const [project, unfinished, finished, names] = await Promise.all([
        client.get<WireItem<WireProject>>(`/projects/${encodeURIComponent(projectId)}`),
        readTasks(client, { project_id: projectId, completed: false }),
        readFinished(client, projectId),
        readNames(client, context, { projects: false }),
      ]);
      const open = unfinished.tasks.filter((task) => task.parent_task_id === null).sort(byUrgency);
      const late = open.filter((task) => task.due_date !== null && task.due_date < today);
      const next = open.filter((task) => task.due_date === null || task.due_date >= today);
      // A day of slack: the API's clock is UTC, the week is the person's.
      const since = shiftDay(today, -7);
      const lately = finished.tasks
        .filter((task) => (task.completed_at ?? '') >= since)
        .sort((a, b) => (b.completed_at ?? '').localeCompare(a.completed_at ?? ''));
      const some = (tasks: Task[]) => tasks.slice(0, MAX_STATUS_ROWS).map((task) => toCardTask(task, names));

      return jsonToolResult({
        ...cardBase('status', context),
        ...cardKey(),
        can_save: context.can('workel_create_doc'),
        title: project.data.data.name,
        emoji: project.data.data.emoji ?? null,
        project_id: projectId,
        today,
        done: finished.tasks.length,
        done_is_minimum: finished.atLeast,
        open: open.length,
        open_is_minimum: unfinished.atLeast,
        late: late.length,
        late_tasks: some(late),
        next: next.length,
        next_tasks: some(next),
        finished_lately: lately.length,
        finished_tasks: lately.slice(0, MAX_STATUS_ROWS).map((task) => ({
          id: task.id, title: task.title ?? '', url: task.url ?? null,
          assignees: task.assignee_ids.flatMap((id) => names.members.get(id) ?? []),
        })),
      });
    },
  });

/** Finished tasks straight from the wire: only this card needs `completed_at`. */
async function readFinished(client: Parameters<ToolFactory>[0], projectId: string): Promise<{ tasks: WireTask[]; atLeast: boolean }> {
  const tasks: WireTask[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await client.get<WireCursorPage<WireTask>>('/tasks', { project_id: projectId, completed: true, limit: PAGE_SIZE, cursor });
    tasks.push(...result.data.data.filter((task) => (task.parent_task_id ?? null) === null));
    const next = result.data.meta.next_cursor;
    if (next === null) return { tasks, atLeast: false };
    cursor = next;
  }
  return { tasks, atLeast: true };
}
