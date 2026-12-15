/**
 * `workel_list_project_columns` — `GET /projects/{id}/cards`
 * (`read:projects` scope).
 *
 * A Workel "card" at this endpoint is a board COLUMN (a kanban list such as
 * "To Do" / "In Progress" / "Done"), never a task — `CardResource`'s own
 * docblock is explicit about this, and it's the single most likely
 * misreading of this endpoint's name, hence spelling it out in the tool
 * description itself rather than trusting the tool name alone to convey it.
 */

import { z } from 'zod';
import type { WireCursorPage, WireProjectColumn } from '../api/types';
import { mapProjectColumnFromWire } from '../api/mapping';
import { listEnvelope } from '../output';
import { defineTool, type ToolFactory } from './defineTool';
import { READ_ANNOTATIONS, UNTRUSTED_CONTENT_NOTE, jsonToolResult, limitSchema, PAGINATION_NOTE, NOT_FOUND_NOTE } from './conventions';

const DESCRIPTION =
  "List a project's board columns. These columns are kanban lists, not tasks: a column such as " +
  '"To Do" holds tasks; pass its id as column_id to workel_list_tasks to see them. Sort by `order` ' +
  'for the board order (the list is not returned in it). is_done marks the column whose tasks ' +
  'count as complete. ' +
  NOT_FOUND_NOTE + ' ' + PAGINATION_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

export const workelListProjectColumns: ToolFactory = (client) =>
  defineTool({
    name: 'workel_list_project_columns',
    description: DESCRIPTION,
    inputSchema: {
      id: z.string().min(1),
      limit: limitSchema,
      cursor: z.string().optional(),
    },
    annotations: { ...READ_ANNOTATIONS, title: 'List project columns' },
    scope: 'read:projects',
    handler: async (args) => {
      const { id, limit, cursor } = args as { id: string; limit: number; cursor?: string };
      const result = await client.get<WireCursorPage<WireProjectColumn>>(
        `/projects/${encodeURIComponent(id)}/cards`,
        { limit, cursor }
      );
      const items = result.data.data.map(mapProjectColumnFromWire);
      return jsonToolResult(listEnvelope(items, result.data.meta.next_cursor));
    },
  });
