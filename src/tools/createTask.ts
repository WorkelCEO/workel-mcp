/**
 * `workel_create_task` — `POST /tasks` (`write:tasks` scope).
 *
 * Registered only under the D5 double opt-in gate (`./registration.ts`):
 * this module only declares `scope: 'write:tasks'` on its descriptor —
 * `registration.ts` is the sole place that decides whether this factory is
 * ever handed to `buildServer` at all.
 *
 * MCP-facing vocabulary matches every read tool's: `title`, `column_id`,
 * `project_id`, `due_date`, `due_time`, `assignee_ids`. The wire rename to
 * `title_text`/`card_id`/`end_date`/`end_time`/`user_ids` happens ONLY in
 * `../api/mapping.ts`'s `mapCreateTaskToWire` — never re-implemented here.
 *
 * Three client-side rejections (zero fetch calls), each verified directly
 * against `StorePublicTaskRequest`/`TasksController::store`
 * (backend/services/laravel-backend/app/Http/{Requests,Controllers/Api/PublicApi/V1}/{StorePublicTaskRequest,TasksController}.php):
 *
 * 1. `column_id` AND `project_id` both given. `TasksController::store`
 *    reads `card_id` first and, when present, never even looks at
 *    `project_id` at all (TasksController.php:227-237) — silently honoring
 *    one and ignoring the other would be a worse experience than an
 *    explicit rejection naming which one wins.
 * 2. Neither `column_id` nor `project_id` given. `project_id` is
 *    `required_without:card_id` on the wire (StorePublicTaskRequest.php:67);
 *    rejecting here with guidance toward `workel_list_project_columns` /
 *    `workel_list_projects` / `workel_get_project` is more useful than the
 *    wire's generic "the project id field is required" message.
 * 3. `due_time` given without `due_date`. `TasksController::store` silently
 *    drops an orphan `end_time` when `end_date` is empty
 *    (TasksController.php:293-298 — "we never persist a floating HH:mm with
 *    no day"), so a caller who set only `due_time` would see the create
 *    succeed with NO time set at all and no indication why.
 *
 * Nothing else is pre-validated. A non-member `assignee_ids` entry (rejected
 * whole-request with the `invalid_assignee` code, TasksController.php:273-286),
 * an unknown `column_id`/`project_id`, or an archived/private/inbox project
 * all go straight to the wire and come back as the mapped upstream error
 * (`../api/errors.ts`) — this tool does not re-implement or anticipate any
 * of those checks.
 *
 * `idempotency_key` (D7, docs/MCP_SERVER_PLAN.md): forwarded verbatim to
 * `client.post`'s own `Idempotency-Key` header (`../api/client.ts`, T9). The
 * client already auto-generates a fresh one for its OWN transport retries
 * (a timeout re-sending the identical request); this field exists for the
 * different case D7 names explicitly — a model unsure whether its own
 * earlier tool call actually landed. Reusing the same `idempotency_key` on a
 * retry returns the ORIGINAL task rather than creating a second one, and the
 * result's `replayed: true` says so plainly rather than leaving the caller
 * to guess from two visually-identical task objects.
 */

import { z } from 'zod';
import type { WireItem, WireTask } from '../api/types';
import { mapCreateTaskToWire, mapTaskFromWire, type CreateTaskInput } from '../api/mapping';
import { defineTool, type ToolFactory, type ToolResult } from './defineTool';
import { UNTRUSTED_CONTENT_NOTE, jsonToolResult, IDEMPOTENCY_NOTE, isoDateSchema } from './conventions';

const SCOPE = 'write:tasks';

const PRIORITY_VALUES = ['low', 'medium', 'high', 'urgent', 'none'] as const;
const RECURRENCE_VALUES = ['daily', 'weekdays', 'weekly', 'monthly', 'yearly'] as const;

const DESCRIPTION =
  'Create a task. Give EXACTLY ONE of column_id, project_id or parent_task_id: column_id (from ' +
  "workel_list_project_columns) puts it in that column; project_id puts it in the project's first " +
  'open column; parent_task_id makes it a SUBTASK of that task, in the same column (a subtask ' +
  'cannot have subtasks of its own). More than one, or none, is refused before anything is sent. ' +
  'For several tasks at once use workel_create_tasks. due_date and start_date are YYYY-MM-DD and ' +
  'due_time is HH:MM; due_time is only meaningful alongside due_date and is refused without one. ' +
  'recurrence (daily, weekdays, weekly, monthly, yearly) makes it repeat, every ' +
  'recurrence_interval periods (2 with weekly is every other week); with no due_date the first ' +
  'one falls due today. The result has url, the task\'s page in Workel. ' +
  'assignee_ids must all be workspace members (workel_list_members): one that is not rejects the ' +
  'whole request, with no partial assignment. ' +
  IDEMPOTENCY_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

interface CreateTaskArgs {
  title: string;
  column_id?: string;
  project_id?: string;
  description?: string;
  priority?: (typeof PRIORITY_VALUES)[number];
  progress?: number;
  due_date?: string;
  due_time?: string;
  assignee_ids?: string[];
  start_date?: string;
  recurrence?: (typeof RECURRENCE_VALUES)[number];
  recurrence_interval?: number;
  parent_task_id?: string;
  idempotency_key?: string;
}

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/** A well-formed client-side rejection — never a thrown exception, so it never invents a fake protocol-level failure for what is, structurally, an ordinary tool result. */
function rejection(text: string): ToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

export const workelCreateTask: ToolFactory = (client) =>
  defineTool({
    name: 'workel_create_task',
    description: DESCRIPTION,
    inputSchema: {
      title: z.string().min(1),
      column_id: z.string().optional(),
      project_id: z.string().optional(),
      description: z.string().optional(),
      priority: z.enum(PRIORITY_VALUES).optional(),
      progress: z.number().int().optional(),
      due_date: z.string().optional(),
      due_time: z.string().optional(),
      assignee_ids: z.array(z.string()).optional(),
      start_date: isoDateSchema.optional(),
      recurrence: z.enum(RECURRENCE_VALUES).optional(),
      recurrence_interval: z.number().int().min(1).max(99).optional(),
      parent_task_id: z.string().min(1).optional(),
      idempotency_key: z.string().optional(),
    },
    annotations: {
      title: 'Create task',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    scope: SCOPE,
    handler: async (args) => {
      const input = args as unknown as CreateTaskArgs;

      // Exactly one way to say where the task goes. The server would pick
      // one and ignore the rest; a caller that sent two meant something by
      // both, so it is told instead.
      const targets = ['column_id', 'project_id', 'parent_task_id'].filter((key) => hasOwn(args, key));
      if (targets.length > 1) {
        return rejection(
          `${targets.join(' and ')} were given together. Supply exactly one: column_id to target a ` +
            "specific board column, project_id to let the server pick that project's first open " +
            'column, or parent_task_id to create a subtask in its parent\'s column.'
        );
      }
      if (targets.length === 0) {
        return rejection(
          'None of column_id, project_id or parent_task_id was given — one is required to place the ' +
            'new task. Call workel_list_project_columns (or workel_get_project / workel_list_projects) ' +
            'to find a column_id or project_id first, then retry with one of them set.'
        );
      }
      if (hasOwn(args, 'recurrence_interval') && !hasOwn(args, 'recurrence')) {
        return rejection(
          'recurrence_interval was given without recurrence. It only says how often a repeating task ' +
            'repeats: supply recurrence (daily, weekdays, weekly, monthly or yearly) too, or omit it.'
        );
      }

      if (hasOwn(args, 'due_time') && !hasOwn(args, 'due_date')) {
        return rejection(
          'due_time was given without due_date. The server silently drops due_time when due_date is ' +
            'absent, so this task would be created with no time set and no indication why. Supply ' +
            'due_date alongside due_time, or omit due_time.'
        );
      }

      // `input` still carries `idempotency_key` as an own property here, but
      // `mapCreateTaskToWire` only ever reads the eight fields it explicitly
      // checks (`../api/mapping.ts`) — an extra key is never copied onto the
      // wire body, so no stripping step is needed before this call.
      const wireBody = mapCreateTaskToWire(input as unknown as CreateTaskInput);
      const result = await client.post<WireItem<WireTask>>('/tasks', wireBody, {
        idempotencyKey: input.idempotency_key,
      });
      const task = mapTaskFromWire(result.data.data);

      return jsonToolResult({ ...task, replayed: result.replayed ?? false });
    },
  });
