/**
 * `workel_list_events` — `GET /events` (`read:events` scope).
 *
 * Result set = events bound directly to the workspace OR to one of its
 * visible projects (`EventsController::index`); there is no per-project
 * filter argument on this endpoint at all — narrowing to one project's
 * events is not something this tool can do.
 *
 * Window semantics — verified directly against `EventsController::parseWindow`,
 * not assumed: `from`/`to` compare with `whereDate('date', '>='/'<=', ...)` —
 * i.e. from and to are INCLUSIVE of the boundary date itself. The window
 * between them cannot exceed the server's 400-day maximum; a wider window is
 * rejected by the server with a hard error rather than silently clamped, so
 * this tool does not attempt to pre-validate the window width itself.
 *
 * There is no `workel_get_event` tool — the server has no `GET /events/{id}`
 * endpoint at all, so a single event's full `description` is only ever
 * visible through this list (truncated, never omitted, for the same reason
 * `workel_list_task_comments` never omits `body`).
 */

import { z } from 'zod';
import type { WireCursorPage, WireEvent } from '../api/types';
import { mapEventFromWire } from '../api/mapping';
import { listEnvelope, truncateText } from '../output';
import { defineTool, type ToolFactory } from './defineTool';
import { READ_ANNOTATIONS, UNTRUSTED_CONTENT_NOTE, jsonToolResult, limitSchema, PAGINATION_NOTE, isoDateOrDateTimeSchema } from './conventions';

const DESCRIPTION =
  'List calendar events: those on the workspace plus those on its visible projects (no per-project ' +
  'filter). from and to are INCLUSIVE dates compared with the day an event STARTS, so an event ' +
  'that began before from is not returned even if it is still running; the window cannot exceed ' +
  'the 400-day maximum (a wider one is refused). Each event has date, end_day (its last day, equal ' +
  'to date for one day), all_day (true means no start_time/end_time), repeat and invited_user_ids ' +
  '(member ids, without the organiser). A repeating event is listed once, on its first day. A long ' +
  'description is truncated; there is no get-event tool. ' +
  PAGINATION_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

export const workelListEvents: ToolFactory = (client) =>
  defineTool({
    name: 'workel_list_events',
    description: DESCRIPTION,
    inputSchema: {
      limit: limitSchema,
      cursor: z.string().optional(),
      from: isoDateOrDateTimeSchema.optional(),
      to: isoDateOrDateTimeSchema.optional(),
    },
    annotations: { ...READ_ANNOTATIONS, title: 'List events' },
    scope: 'read:events',
    handler: async (args) => {
      const { limit, cursor, from, to } = args as {
        limit: number;
        cursor?: string;
        from?: string;
        to?: string;
      };
      const result = await client.get<WireCursorPage<WireEvent>>('/events', { limit, cursor, from, to });
      const items = result.data.data.map((event) => {
        const mapped = mapEventFromWire(event);
        return { ...mapped, description: mapped.description === null ? null : truncateText(mapped.description) };
      });
      return jsonToolResult(listEnvelope(items, result.data.meta.next_cursor));
    },
  });
