/**
 * `workel_list_tasks` / `workel_get_task` — `GET /tasks` and
 * `GET /tasks/{id}` (`read:tasks` scope).
 *
 * A task is only reachable through a card belonging to a VISIBLE project
 * (`TasksController::visibleTasksQuery` — bound workspace, not inbox, not
 * archived, not private); a task outside that chain and a genuinely
 * nonexistent id both collapse to the same not-found result.
 *
 * Filter semantics — verified directly against `TasksController::applyFilters`,
 * not assumed:
 * - `due_before`/`due_after` compare with strict `<`/`>` against a task's due
 *   date — i.e. due_before and due_after are EXCLUSIVE of the date given (a
 *   task due exactly on that date is not returned by either).
 * - `updated_since` compares with `>=` — i.e. updated_since is INCLUSIVE (a
 *   task updated exactly at that instant IS returned).
 * - `query` is sent as `q`: words in the TITLE only, any case. It does not
 *   look in descriptions or comments.
 * - `assignee_id` takes a member id, or the word `me` for the person the
 *   connection acts as (`user` in workel_whoami).
 */

import { z } from 'zod';
import type { WireCursorPage, WireItem, WireTask } from '../api/types';
import { mapTaskFromWire } from '../api/mapping';
import { listEnvelope, omitLongText, truncateText } from '../output';
import { defineTool, type ToolFactory } from './defineTool';
import { READ_ANNOTATIONS, UNTRUSTED_CONTENT_NOTE, jsonToolResult, limitSchema, PAGINATION_NOTE, NOT_FOUND_NOTE, isoDateSchema, isoDateOrDateTimeSchema } from './conventions';

const SCOPE = 'read:tasks';

const PRIORITY_VALUES = ['low', 'medium', 'high', 'urgent', 'none'] as const;


const LIST_DESCRIPTION =
  'List tasks, optionally narrowed by words in the title (query), who it is assigned to ' +
  '(assignee_id: a member id, or "me" for the person this connection acts as), priority, ' +
  'project_id, column_id, completed, due date and update time. For "what is on my plate" use ' +
  'assignee_id "me" with completed false. query matches the TITLE only, in any case. ' +
  'parent_task_id lists that task\'s subtasks. ' +
  'due_before and due_after are EXCLUSIVE (YYYY-MM-DD; a task due exactly on the date matches ' +
  'neither); updated_since is INCLUSIVE (a date, or a date-time with an offset such as ' +
  '2026-01-31T09:00:00Z). Each task carries url (its page in Workel: give it to the person as a ' +
  'link), recurrence (how it repeats, or null), parent_task_id and subtask_count. ' +
  'description, cover image and attachments are left out here; workel_get_task returns them. ' +
  PAGINATION_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

const GET_DESCRIPTION =
  'Fetch one task by id in full: everything the list shows (including url, its page in Workel) plus its description (truncated when ' +
  'very long), cover_image (null when none) and attachments (each with a download url, size and ' +
  'uploader). For its history call workel_list_task_activity; for its discussion, ' +
  'workel_list_task_comments. ' +
  NOT_FOUND_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

interface ListTasksArgs {
  limit: number;
  cursor?: string;
  project_id?: string;
  column_id?: string;
  completed?: boolean;
  due_before?: string;
  due_after?: string;
  updated_since?: string;
  query?: string;
  assignee_id?: string;
  priority?: (typeof PRIORITY_VALUES)[number];
  parent_task_id?: string;
}

export const workelListTasks: ToolFactory = (client) =>
  defineTool({
    name: 'workel_list_tasks',
    description: LIST_DESCRIPTION,
    inputSchema: {
      limit: limitSchema,
      cursor: z.string().optional(),
      project_id: z.string().optional(),
      // Renamed on the wire to `card_id` (the server's vocabulary for a
      // board column) — see mapping.ts's file-level docblock on why every
      // rename happens explicitly rather than through a generic helper.
      column_id: z.string().optional(),
      completed: z.boolean().optional(),
      // The server accepts ONLY this exact shape for a date filter and
      // silently drops anything else rather than erroring — rejecting a
      // malformed date here, instead of silently forwarding a filter that
      // will be ignored, is more useful to a model than the server's own
      // permissive default.
      due_before: isoDateSchema.optional(),
      due_after: isoDateSchema.optional(),
      // Same reason: an unparseable updated_since came back as the whole,
      // unfiltered list, which a caller reads as "all of these changed".
      updated_since: isoDateOrDateTimeSchema.optional(),
      // Sent as `q`. The server caps it at 200 characters; refusing a longer
      // one here says so instead of searching for a silently cut string.
      query: z.string().min(1).max(200).optional(),
      assignee_id: z.string().min(1).optional(),
      // The server ignores a priority it does not know, which would come
      // back as every task: only the five real values get through.
      priority: z.enum(PRIORITY_VALUES).optional(),
      parent_task_id: z.string().min(1).optional(),
    },
    annotations: { ...READ_ANNOTATIONS, title: 'List tasks' },
    scope: SCOPE,
    handler: async (args) => {
      const {
        limit,
        cursor,
        project_id: projectId,
        column_id: columnId,
        completed,
        due_before: dueBefore,
        due_after: dueAfter,
        updated_since: updatedSince,
        query,
        assignee_id: assigneeId,
        priority,
        parent_task_id: parentTaskId,
      } = args as unknown as ListTasksArgs;

      const result = await client.get<WireCursorPage<WireTask>>('/tasks', {
        limit,
        cursor,
        project_id: projectId,
        card_id: columnId,
        completed,
        due_before: dueBefore,
        due_after: dueAfter,
        updated_since: updatedSince,
        q: query,
        assignee_id: assigneeId,
        priority,
        parent_task_id: parentTaskId,
      });
      const items = result.data.data.map((task) =>
        omitLongText(mapTaskFromWire(task) as unknown as Record<string, unknown>)
      );
      return jsonToolResult(listEnvelope(items, result.data.meta.next_cursor));
    },
  });

export const workelGetTask: ToolFactory = (client) =>
  defineTool({
    name: 'workel_get_task',
    description: GET_DESCRIPTION,
    inputSchema: {
      id: z.string().min(1),
    },
    annotations: { ...READ_ANNOTATIONS, title: 'Get task' },
    scope: SCOPE,
    handler: async (args) => {
      const { id } = args as { id: string };
      const result = await client.get<WireItem<WireTask>>(`/tasks/${encodeURIComponent(id)}`);
      const task = mapTaskFromWire(result.data.data);
      return jsonToolResult({
        ...task,
        description: task.description === null ? null : truncateText(task.description),
      });
    },
  });
