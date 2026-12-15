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
 * - There is no text search filter on this endpoint at all — no `q`, no
 *   title/description match of any kind.
 */

import { z } from 'zod';
import type { WireCursorPage, WireItem, WireTask } from '../api/types';
import { mapTaskFromWire } from '../api/mapping';
import { listEnvelope, omitLongText, truncateText } from '../output';
import { defineTool, type ToolFactory } from './defineTool';
import { READ_ANNOTATIONS, UNTRUSTED_CONTENT_NOTE, jsonToolResult, limitSchema, PAGINATION_NOTE, NOT_FOUND_NOTE, isoDateSchema, isoDateOrDateTimeSchema } from './conventions';

const SCOPE = 'read:tasks';


const LIST_DESCRIPTION =
  'List tasks, optionally narrowed by project_id, column_id, completed, due date and update time. ' +
  'due_before and due_after are EXCLUSIVE (YYYY-MM-DD; a task due exactly on the date matches ' +
  'neither); updated_since is INCLUSIVE (a date, or a date-time with an offset such as ' +
  '2026-01-31T09:00:00Z). There is no text search: narrow by the filters, or page and read the ' +
  'titles. description, cover image and attachments are left out here; workel_get_task returns them. ' +
  PAGINATION_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

const GET_DESCRIPTION =
  'Fetch one task by id in full: everything the list shows plus its description (truncated when ' +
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
