/**
 * `workel_update_event` and `workel_delete_event` — `PATCH /events/{id}`
 * (`write:events`) and `DELETE /events/{id}` (`delete:events`).
 *
 * Both are registered only under the D5 double opt-in gate
 * (`./registration.ts`).
 *
 * What the server does (verified against `EventsController::update` /
 * `::destroy`, backend/services/laravel-backend/app/Http/Controllers/Api/PublicApi/V1/EventsController.php):
 *
 * - UPDATE runs the web calendar's own edit, so repeat rules, reminders, the
 *   guest list and the "updated" notice behave as they do in the app. A
 *   repeating event is changed as a WHOLE SERIES: there is no way here to
 *   change one day of it. An event cannot be moved to another project. The
 *   connection owner must be allowed to edit the event (its organiser, or
 *   someone who may edit any event); otherwise 403.
 * - `invited_user_ids` REPLACES the guest list, exactly like
 *   `workel_update_task`'s `assignee_ids`. An id outside the event's
 *   workspace or project is silently dropped, not refused: check
 *   `invited_user_ids` in the result.
 * - DELETE removes the event, the whole series for one that repeats, and
 *   tells its guests. Events have no Trash: it cannot be undone. That is why
 *   it has a scope of its own, `delete:events`, which a connection that may
 *   create and edit events does not thereby hold.
 *
 * The delete tool takes no `confirm` argument (conventions.test.ts forbids a
 * fake-safety parameter): whether to ask the person first is the host's and
 * the model's job, and the description says to.
 */

import { z } from 'zod';
import type { WireEvent, WireItem } from '../api/types';
import { mapEventFromWire, mapUpdateEventToWire, type UpdateEventInput } from '../api/mapping';
import { defineTool, type ToolFactory, type ToolResult } from './defineTool';
import { UNTRUSTED_CONTENT_NOTE, NOT_FOUND_NOTE, jsonToolResult, isoDateSchema } from './conventions';

const REPEAT_VALUES = ['none', 'daily', 'weekly', 'monthly', 'yearly'] as const;
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

const UPDATE_DESCRIPTION =
  'Change a calendar event by id: reschedule it (date, start_time, end_time as HH:MM 24-hour, ' +
  'end_day, all_day), rename it, or change its description, location, meet_link, color, reminder, ' +
  'repeat rule or guests. Send only what changes; an omitted field is left as it is. A repeating ' +
  'event is changed as a WHOLE SERIES (one day of it cannot be changed here). invited_user_ids ' +
  'REPLACES the guest list: send the complete list ([] removes everyone), reading the current one ' +
  'from workel_list_events first to add someone; an id that is not a member is silently dropped, ' +
  'so check invited_user_ids in the result. Guests are told about the change. Refused (forbidden) ' +
  'when the connection owner may not edit the event. ' +
  NOT_FOUND_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

const DELETE_DESCRIPTION =
  'Delete a calendar event by id and tell its guests. For a repeating event this deletes the ' +
  'WHOLE SERIES. It CANNOT BE UNDONE: events are not kept in the Trash. Say which event will be ' +
  'deleted (its title and date, from workel_list_events) and get a clear yes from the person ' +
  'before calling this. To move or shorten an event use workel_update_event instead. Refused ' +
  '(forbidden) when the connection owner may not delete the event. ' +
  NOT_FOUND_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

const UPDATE_FIELDS = [
  'title',
  'description',
  'date',
  'all_day',
  'end_day',
  'start_time',
  'end_time',
  'timezone',
  'reminder_at',
  'reminder_minutes_before',
  'repeat',
  'repeat_interval',
  'location',
  'meet_link',
  'color',
  'invited_user_ids',
] as const;

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function rejection(text: string): ToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

export const workelUpdateEvent: ToolFactory = (client) =>
  defineTool({
    name: 'workel_update_event',
    description: UPDATE_DESCRIPTION,
    inputSchema: {
      id: z.string().min(1),
      title: z.string().min(1).max(255).optional(),
      description: z.string().nullable().optional(),
      date: isoDateSchema.optional(),
      all_day: z.boolean().optional(),
      end_day: isoDateSchema.nullable().optional(),
      start_time: z.string().regex(CLOCK, 'must be HH:MM, 24-hour').optional(),
      end_time: z.string().regex(CLOCK, 'must be HH:MM, 24-hour').optional(),
      timezone: z.string().optional(),
      reminder_at: z.string().nullable().optional(),
      reminder_minutes_before: z.number().int().min(0).nullable().optional(),
      repeat: z.enum(REPEAT_VALUES).optional(),
      repeat_interval: z.number().int().min(1).optional(),
      location: z.string().nullable().optional(),
      meet_link: z.string().nullable().optional(),
      color: z.string().nullable().optional(),
      // Replacement, and not nullable: [] is the one way to say "nobody".
      invited_user_ids: z.array(z.string().min(1)).optional(),
    },
    annotations: {
      title: 'Update event',
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    scope: 'write:events',
    handler: async (args) => {
      const { id } = args as { id: string };

      // Explicit per-field presence, as in workel_update_task: an omitted
      // field must not reach the server as a value.
      const input: Record<string, unknown> = {};
      for (const field of UPDATE_FIELDS) {
        if (hasOwn(args, field)) input[field] = args[field];
      }

      if (Object.keys(input).length === 0) {
        return rejection(
          'Nothing to change: only id was given. Send at least one field to update, such as date, ' +
            'start_time and end_time to move the event, or title to rename it.'
        );
      }

      const wireBody = mapUpdateEventToWire(input as UpdateEventInput);
      const result = await client.patch<WireItem<WireEvent>>(`/events/${encodeURIComponent(id)}`, wireBody);

      return jsonToolResult(mapEventFromWire(result.data.data));
    },
  });

export const workelDeleteEvent: ToolFactory = (client) =>
  defineTool({
    name: 'workel_delete_event',
    description: DELETE_DESCRIPTION,
    inputSchema: {
      id: z.string().min(1),
    },
    annotations: {
      title: 'Delete event',
      readOnlyHint: false,
      destructiveHint: true,
      // Deleting twice is "not found" the second time, never a second deletion.
      idempotentHint: true,
      openWorldHint: false,
    },
    scope: 'delete:events',
    handler: async (args) => {
      const { id } = args as { id: string };
      await client.delete(`/events/${encodeURIComponent(id)}`);

      return jsonToolResult({ deleted: true, id });
    },
  });
