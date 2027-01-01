/**
 * `workel_show_tasks` / `workel_show_board` / `workel_show_day`: the three tools
 * whose answer is drawn as a card in clients that support MCP Apps (Claude,
 * ChatGPT). The page itself is `../cards/page.ts`.
 *
 * Separate from the `workel_list_*` tools on purpose. A card appears under every
 * call to a tool that carries one, and the list tools are what a model calls
 * several times on the way to an answer: each step would leave a card behind.
 * These are called once, when the answer IS the list. Each gathers all it needs
 * in that one call, with names instead of ids, already in order.
 *
 * A client without MCP Apps gets the same data as text, like any other tool.
 */

import { z } from 'zod';
import type { WorkelApiClient } from '../api/client';
import { mapEventFromWire, mapProjectColumnFromWire, mapTaskFromWire } from '../api/mapping';
import type { Task, WireCursorPage, WireEvent, WireItem, WireMember, WireProject, WireProjectColumn, WireTask } from '../api/types';
import { CARD_URI } from '../cards/page';
import { defineTool, type ToolContext, type ToolFactory } from './defineTool';
import { READ_ANNOTATIONS, UNTRUSTED_CONTENT_NOTE, NOT_FOUND_NOTE, isoDateSchema, jsonToolResult } from './conventions';

/** The API's own largest page: these calls want the whole set, not a page of it. */
export const PAGE_SIZE = 100;
/** How far one card reads. The API lists tasks by id, so sorting needs them all; past this the count reads "or more". */
export const MAX_PAGES = 3;
const MAX_ROWS = 20;
const MAX_ROWS_PER_COLUMN = 8;

const PRIORITY_VALUES = ['low', 'medium', 'high', 'urgent', 'none'] as const;
const PRIORITY_ORDER = ['urgent', 'high', 'medium', 'low'];

export const CARD_NOTE =
  'Where the app can show it, the person sees the result as a card with buttons, so do not write the ' +
  'same rows out again: add only what the card does not say. If no card appears, answer in text. ';

export const titleSchema = z.string().max(80).optional().describe('Heading for the card, in the person\'s language, such as "Due today".');

/** One task as a card shows it: names, not ids, and nothing a card has no room for. */
interface CardTask {
  id: string;
  title: string;
  url: string | null;
  due_date: string | null;
  due_time: string | null;
  priority: string | null;
  completed: boolean;
  column_id: string | null;
  column: string | null;
  project: string | null;
  /** The project's own mark, from an API that sends it. */
  emoji: string | null;
  /** In their own Inbox or a private project. */
  only_you?: true;
  assignees: string[];
}

/** Called with no context, a card offers no button and looks nothing else up. */
export const NOTHING_ELSE: ToolContext = { can: () => false };

export interface Names {
  projects: Map<string, string>;
  /** Project id to emoji, for the projects that have one. */
  emojis: Map<string, string>;
  /** Projects only this person can see: their Inbox and their private ones, when they let this connection use them. */
  own: Set<string>;
  members: Map<string, string>;
}

/** `YYYY-MM-DD` moved by whole days. The API's due filters are exclusive; the arguments here include the day named. */
export function shiftDay(day: string, by: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + by);
  return date.toISOString().slice(0, 10);
}

/** The regex admits 2026-02-31, which the arithmetic above would silently move into March. */
export const daySchema = isoDateSchema.refine((day) => {
  const date = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(day);
}, 'must be a real calendar day, YYYY-MM-DD');

export async function readTasks(
  client: WorkelApiClient,
  filters: Record<string, string | number | boolean | undefined>,
  maxPages = MAX_PAGES
): Promise<{ tasks: Task[]; atLeast: boolean }> {
  const tasks: Task[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page += 1) {
    const result = await client.get<WireCursorPage<WireTask>>('/tasks', { ...filters, limit: PAGE_SIZE, cursor });
    tasks.push(...result.data.data.map(mapTaskFromWire));
    const next = result.data.meta.next_cursor;
    if (next === null) return { tasks, atLeast: false };
    cursor = next;
  }
  return { tasks, atLeast: true };
}

/**
 * Names for the ids on a task. A nicety: a key without the scope, or a lookup
 * that fails, costs the card a name and never the answer.
 */
export async function readNames(client: WorkelApiClient, context: ToolContext, want: { projects: boolean }): Promise<Names> {
  const read = async <T extends { id: string; name: string }>(path: string, tool: string): Promise<T[]> => {
    if (!context.can(tool)) return [];
    try {
      const result = await client.get<WireCursorPage<T>>(path, { limit: PAGE_SIZE });
      return result.data.data;
    } catch {
      return [];
    }
  };
  const [projects, members] = await Promise.all([
    want.projects ? read<WireProject>('/projects', 'workel_list_projects') : [],
    read<WireMember>('/members', 'workel_list_members'),
  ]);
  return {
    projects: new Map(projects.map((row) => [row.id, row.inbox ? 'Your Inbox' : row.name])),
    emojis: new Map(projects.flatMap((row) => (row.emoji ? [[row.id, row.emoji]] : []))),
    own: new Set(projects.flatMap((row) => (row.inbox || row.private ? [row.id] : []))),
    members: new Map(members.map((row) => [row.id, row.name])),
  };
}

export function toCardTask(task: Task, names: Names): CardTask {
  return {
    id: task.id,
    title: task.title,
    url: task.url,
    due_date: task.due_date,
    due_time: task.due_time,
    priority: task.priority,
    completed: task.completed,
    column_id: task.column_id,
    column: task.column?.name ?? null,
    project: task.project_id === null ? null : names.projects.get(task.project_id) ?? null,
    emoji: task.project_id === null ? null : names.emojis.get(task.project_id) ?? null,
    ...(task.project_id !== null && names.own.has(task.project_id) ? { only_you: true } : {}),
    assignees: task.assignee_ids.flatMap((id) => names.members.get(id) ?? []),
  };
}

/** Soonest due first, undated last, then by priority. */
export function byUrgency(a: Task, b: Task): number {
  const when = (task: Task): string => `${task.due_date ?? '9999-12-31'} ${task.due_time ?? '99:99'}`;
  const rank = (task: Task): number => {
    const at = PRIORITY_ORDER.indexOf(task.priority ?? '');
    return at === -1 ? PRIORITY_ORDER.length : at;
  };
  return when(a).localeCompare(when(b)) || rank(a) - rank(b) || a.title.localeCompare(b.title);
}

/** What every card carries: which one it is, whether its buttons would work, and where they must act. */
export function cardBase(card: string, context: ToolContext): Record<string, unknown> {
  return {
    card,
    can_update: context.can('workel_update_task'),
    ...(context.workspace !== undefined ? { workspace: context.workspace } : {}),
  };
}

export const workelShowTasks: ToolFactory = (client) =>
  defineTool({
    name: 'workel_show_tasks',
    description:
      'Show the person a list of tasks, soonest due first, that they can finish from the card. Use it when they ask ' +
      'to see tasks ("what is due today?", "what is on my plate?"); use workel_list_tasks to look tasks up on the way ' +
      'to another answer. due_from and due_by INCLUDE the day given (YYYY-MM-DD); for "due today" set only due_by, so ' +
      'late tasks show too. assignee_id is a member id or "me". Finished tasks are left out unless completed is true. ' +
      'total counts every match; at most limit of them are returned. ' +
      CARD_NOTE +
      UNTRUSTED_CONTENT_NOTE,
    inputSchema: {
      title: titleSchema,
      due_from: daySchema.optional(),
      due_by: daySchema.optional(),
      assignee_id: z.string().min(1).optional(),
      project_id: z.string().min(1).optional(),
      column_id: z.string().min(1).optional(),
      priority: z.enum(PRIORITY_VALUES).optional(),
      query: z.string().min(1).max(200).optional().describe('Words in the title.'),
      completed: z.boolean().default(false),
      limit: z.number().int().min(1).max(MAX_ROWS).default(10),
    },
    annotations: { ...READ_ANNOTATIONS, title: 'Show tasks' },
    scope: 'read:tasks',
    ui: { resourceUri: CARD_URI },
    handler: async (args, context = NOTHING_ELSE) => {
      const a = args as {
        title?: string; due_from?: string; due_by?: string; assignee_id?: string; project_id?: string;
        column_id?: string; priority?: string; query?: string; completed: boolean; limit: number;
      };
      const [found, names] = await Promise.all([
        readTasks(client, {
          due_after: a.due_from === undefined ? undefined : shiftDay(a.due_from, -1),
          due_before: a.due_by === undefined ? undefined : shiftDay(a.due_by, 1),
          assignee_id: a.assignee_id,
          project_id: a.project_id,
          card_id: a.column_id,
          priority: a.priority,
          q: a.query,
          completed: a.completed,
        }),
        readNames(client, context, { projects: true }),
      ]);
      return jsonToolResult({
        ...cardBase('tasks', context),
        title: a.title ?? 'Tasks',
        tasks: found.tasks.sort(byUrgency).slice(0, a.limit).map((task) => toCardTask(task, names)),
        total: found.tasks.length,
        total_is_minimum: found.atLeast,
      });
    },
  });

export const workelShowBoard: ToolFactory = (client) =>
  defineTool({
    name: 'workel_show_board',
    description:
      "Show the person a project's board: its columns in order with the open tasks in each, which they can finish or " +
      'move from the card. Use it when they ask to see a board or where a project stands. Tasks are sorted by due ' +
      'date, not by their place on the board, and finished ones are only counted. not_shown is how many more a column ' +
      'holds; at_least means it was not counted to the end. ' +
      CARD_NOTE + NOT_FOUND_NOTE + ' ' + UNTRUSTED_CONTENT_NOTE,
    inputSchema: {
      project_id: z.string().min(1),
    },
    annotations: { ...READ_ANNOTATIONS, title: 'Show board' },
    // The tasks are the point, so without read:tasks there is no board to show;
    // the columns need read:projects, checked in the handler.
    scope: 'read:tasks',
    ui: { resourceUri: CARD_URI },
    handler: async (args, context = NOTHING_ELSE) => {
      const { project_id: projectId } = args as { project_id: string };
      if (!context.can('workel_list_project_columns')) {
        throw new Error('Showing a board also needs the "read:projects" scope, which this connection does not have.');
      }
      const path = `/projects/${encodeURIComponent(projectId)}`;
      const [project, columns, unfinished, finished, names] = await Promise.all([
        client.get<WireItem<WireProject>>(path),
        client.get<WireCursorPage<WireProjectColumn>>(`${path}/cards`, { limit: PAGE_SIZE }),
        readTasks(client, { project_id: projectId, completed: false }),
        readTasks(client, { project_id: projectId, completed: true }, 1),
        readNames(client, context, { projects: false }),
      ]);
      // Subtasks live inside their task, not on the board.
      const onBoard = (task: Task): boolean => task.parent_task_id === null;
      const open = unfinished.tasks.filter(onBoard).sort(byUrgency);
      const done = finished.tasks.filter(onBoard);

      const tasks: Task[] = [];
      const summary = columns.data.data
        .map(mapProjectColumnFromWire)
        .sort((x, y) => x.order - y.order)
        .map((column) => {
          const here = open.filter((task) => task.column_id === column.id);
          const shown = here.slice(0, MAX_ROWS_PER_COLUMN);
          tasks.push(...shown);
          return {
            id: column.id,
            name: column.name,
            is_done: column.is_done,
            not_shown: here.length - shown.length + (column.is_done ? done.filter((task) => task.column_id === column.id).length : 0),
            at_least: column.is_done ? finished.atLeast : unfinished.atLeast,
          };
        });

      return jsonToolResult({
        ...cardBase('board', context),
        title: project.data.data.name,
        emoji: project.data.data.emoji ?? null,
        project_id: projectId,
        columns: summary,
        tasks: tasks.map((task) => toCardTask(task, names)),
      });
    },
  });

export const workelShowDay: ToolFactory = (client) =>
  defineTool({
    name: 'workel_show_day',
    description:
      'Show the person one calendar day: every event on it, repeating and several-day ones included, and the tasks due ' +
      'that day. Use it when they ask what a day looks like. Set assignee_id to "me" to keep the tasks to their own; ' +
      'the events are always the whole workspace calendar. Late tasks from earlier days are not here: use ' +
      'workel_show_tasks for those. ' +
      CARD_NOTE +
      UNTRUSTED_CONTENT_NOTE,
    inputSchema: {
      date: daySchema.describe('YYYY-MM-DD.'),
      title: titleSchema,
      assignee_id: z.string().min(1).optional(),
    },
    annotations: { ...READ_ANNOTATIONS, title: 'Show day' },
    scope: 'read:events',
    ui: { resourceUri: CARD_URI },
    handler: async (args, context = NOTHING_ELSE) => {
      const { date, title, assignee_id: assigneeId } = args as { date: string; title?: string; assignee_id?: string };
      const withTasks = context.can('workel_list_tasks');
      const [events, due, names] = await Promise.all([
        // An API that predates `day` ignores it and applies from/to: the events
        // that START that day. `meta.day` is how the two answers are told apart.
        client.get<WireCursorPage<WireEvent> & { meta: { day?: string } }>('/events', {
          day: date, from: date, to: date, limit: PAGE_SIZE,
        }),
        withTasks
          ? readTasks(client, {
              due_after: shiftDay(date, -1), due_before: shiftDay(date, 1), assignee_id: assigneeId, completed: false,
            })
          : null,
        withTasks ? readNames(client, context, { projects: true }) : null,
      ]);
      return jsonToolResult({
        ...cardBase('day', context),
        ...(title !== undefined ? { title } : {}),
        date,
        events: events.data.data.map(mapEventFromWire).map((event) => ({
          id: event.id,
          title: event.title,
          date: event.date,
          end_day: event.end_day,
          all_day: event.all_day,
          start_time: event.start_time,
          end_time: event.end_time,
          location: event.location,
        })),
        ...(events.data.meta.day === undefined ? { repeats_missing: true } : {}),
        ...(due !== null && names !== null
          ? {
              tasks: due.tasks.sort(byUrgency).slice(0, MAX_ROWS).map((task) => toCardTask(task, names)),
              total: due.tasks.length,
              total_is_minimum: due.atLeast,
            }
          : {}),
      });
    },
  });
