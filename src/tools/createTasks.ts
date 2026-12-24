/**
 * `workel_create_tasks` — `POST /tasks/batch` (`write:tasks` scope).
 *
 * Several tasks for ONE project or column in one call: a plan, a checklist,
 * the action items of a meeting. Registered only under the D5 double opt-in
 * gate (`./registration.ts`), like every write.
 *
 * What the server does (verified against `TasksController::storeBatch`,
 * backend/services/laravel-backend/app/Http/Controllers/Api/PublicApi/V1/TasksController.php):
 * every check runs once, before anything is written — the target is a
 * project this key can see, the connection owner may create tasks there, and
 * EVERY assignee of EVERY task is a member of the workspace (one that is not
 * refuses the whole call, naming the entry). Then each task is created the
 * way `POST /tasks` creates one, with its own activity entry and webhook. If
 * a task fails part-way, the ones before it stay: the result lists them and,
 * under `errors`, the positions that were not created.
 *
 * One call spends ONE unit of the write budget, however many tasks it
 * carries — which is the point: 25 single creates would be most of a minute's
 * budget.
 *
 * A task here cannot name its own column, project or parent: a batch that
 * scatters tasks across projects is several calls, each with its own
 * permission check. Subtasks go through `workel_create_task`.
 */

import { z } from 'zod';
import type { WireTaskBatchResult } from '../api/types';
import { mapCreateTaskToWire, mapTaskFromWire, type CreateTaskInput } from '../api/mapping';
import { omitLongText } from '../output';
import { defineTool, type ToolFactory, type ToolResult } from './defineTool';
import { UNTRUSTED_CONTENT_NOTE, jsonToolResult, IDEMPOTENCY_NOTE, isoDateSchema } from './conventions';

const SCOPE = 'write:tasks';

/** The server's own cap (`TasksController::MAX_BATCH`). */
export const MAX_TASKS_PER_CALL = 25;

const PRIORITY_VALUES = ['low', 'medium', 'high', 'urgent', 'none'] as const;
const RECURRENCE_VALUES = ['daily', 'weekdays', 'weekly', 'monthly', 'yearly'] as const;
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

const DESCRIPTION =
  'Create up to 25 tasks in ONE project or column with a single call: a plan, a checklist, the ' +
  'action items from a meeting. When the person has not seen the tasks yet, propose them with ' +
  'workel_review_tasks instead. Give EXACTLY ONE of project_id (the tasks go in its first open ' +
  'column) or column_id, and tasks: a list where each has a title and may have description, ' +
  'priority, due_date and start_date (YYYY-MM-DD), due_time (HH:MM, needs due_date), assignee_ids, ' +
  'recurrence and recurrence_interval. Everything is checked before anything is created: one ' +
  'assignee who is not a workspace member refuses the whole call. The result lists the created ' +
  'tasks (each with url) in the order given; errors lists any that could not be created, by ' +
  'position. Tasks for different projects need one call per project; subtasks use ' +
  'workel_create_task with parent_task_id. ' +
  IDEMPOTENCY_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

export const TASK_SCHEMA = z.object({
  title: z.string().min(1).max(500),
  description: z.string().optional(),
  priority: z.enum(PRIORITY_VALUES).optional(),
  progress: z.number().int().min(0).max(100).optional(),
  due_date: isoDateSchema.optional(),
  due_time: z.string().regex(CLOCK, 'must be HH:MM, 24-hour').optional(),
  start_date: isoDateSchema.optional(),
  recurrence: z.enum(RECURRENCE_VALUES).optional(),
  recurrence_interval: z.number().int().min(1).max(99).optional(),
  assignee_ids: z.array(z.string().min(1)).optional(),
});

interface CreateTasksArgs {
  project_id?: string;
  column_id?: string;
  tasks: Array<z.infer<typeof TASK_SCHEMA>>;
  idempotency_key?: string;
}

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/** What the server would drop without a word, or null when every task is sound. */
export function lostField(tasks: Array<z.infer<typeof TASK_SCHEMA>>): string | null {
  const orphanTime = tasks.findIndex((task) => task.due_time !== undefined && task.due_date === undefined);
  if (orphanTime !== -1) {
    return (
      `tasks[${orphanTime}] has due_time without due_date. The server drops a time with no day, so ` +
      'that task would be created with no time and no indication why. Give it a due_date, or ' +
      'omit due_time.'
    );
  }
  const orphanInterval = tasks.findIndex(
    (task) => task.recurrence_interval !== undefined && task.recurrence === undefined
  );
  if (orphanInterval !== -1) {
    return (
      `tasks[${orphanInterval}] has recurrence_interval without recurrence. Give it a recurrence ` +
      '(daily, weekdays, weekly, monthly or yearly), or omit recurrence_interval.'
    );
  }
  return null;
}

function rejection(text: string): ToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

export const workelCreateTasks: ToolFactory = (client) =>
  defineTool({
    name: 'workel_create_tasks',
    description: DESCRIPTION,
    inputSchema: {
      project_id: z.string().min(1).optional(),
      column_id: z.string().min(1).optional(),
      tasks: z.array(TASK_SCHEMA).min(1).max(MAX_TASKS_PER_CALL),
      idempotency_key: z.string().optional(),
    },
    annotations: {
      title: 'Create several tasks',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    scope: SCOPE,
    handler: async (args) => {
      const input = args as unknown as CreateTasksArgs;

      if (hasOwn(args, 'column_id') && hasOwn(args, 'project_id')) {
        return rejection(
          'Both column_id and project_id were given. Supply exactly one: column_id to put every task ' +
            "in that column, or project_id to put them in the project's first open column."
        );
      }
      if (!hasOwn(args, 'column_id') && !hasOwn(args, 'project_id')) {
        return rejection(
          'Neither column_id nor project_id was given — one is required to place the tasks. Call ' +
            'workel_list_projects (or workel_list_project_columns) to find one, then retry.'
        );
      }

      const lost = lostField(input.tasks);
      if (lost !== null) return rejection(lost);

      // Each entry goes through the SAME mapper a single create uses, so the
      // renames (title -> title_text, due_date -> end_date, assignee_ids ->
      // user_ids) live in one place.
      const body: Record<string, unknown> = {
        tasks: input.tasks.map((task) => mapCreateTaskToWire(task as unknown as CreateTaskInput)),
      };
      if (hasOwn(args, 'column_id')) body.card_id = input.column_id;
      if (hasOwn(args, 'project_id')) body.project_id = input.project_id;

      const result = await client.post<WireTaskBatchResult>('/tasks/batch', body, {
        idempotencyKey: input.idempotency_key,
      });

      const tasks = result.data.data.map((task) =>
        omitLongText(mapTaskFromWire(task) as unknown as Record<string, unknown>)
      );

      return jsonToolResult({
        created: tasks.length,
        tasks,
        errors: result.data.errors ?? [],
        replayed: result.replayed ?? false,
      });
    },
  });
