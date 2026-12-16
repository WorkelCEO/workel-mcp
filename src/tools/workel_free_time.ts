/**
 * `workel_find_free_time` — `GET /availability` (`read:events` scope).
 *
 * The API answers with each member's BUSY intervals (their Workel events,
 * connected calendars and bookings, merged) plus their time zone and working
 * hours — never a title or a reason. This tool adds the one step every
 * caller wants next: the stretches inside the window when NOBODY asked about
 * is busy, long enough for the meeting.
 *
 * What it does NOT do, on purpose: apply working hours. They are returned
 * per person, in each person's own zone, and the free stretches are in UTC;
 * turning "09:00-18:00 in Casablanca" into UTC for an arbitrary day needs a
 * time-zone database this server does not carry into every runtime it runs
 * in. The description tells the model to keep to those hours itself, with
 * both pieces in front of it. A free stretch here means "no event", not
 * "awake".
 *
 * The server caps the window at 8 days and the people at 20; both are
 * checked here first so the refusal names the limit.
 */

import { z } from 'zod';
import type { WireAvailability } from '../api/types';
import { defineTool, type ToolFactory, type ToolResult } from './defineTool';
import { READ_ANNOTATIONS, UNTRUSTED_CONTENT_NOTE, jsonToolResult, isoDateOrDateTimeSchema } from './conventions';

const MAX_PEOPLE = 20;
const MAX_WINDOW_DAYS = 8;
/** Enough to choose from; a week of half-hour gaps would otherwise be hundreds. */
const MAX_FREE_STRETCHES = 40;

const DESCRIPTION =
  'Find when people are free to meet. Give member_ids (from workel_list_members; include the ' +
  'person asking, whose id is user.id in workel_whoami), a window (from and to, at most 8 days ' +
  'apart; a bare date means midnight UTC) and duration_minutes. Returns free: the stretches, in ' +
  'UTC, when none of them has an event, each at least that long; and people: each one\'s ' +
  'time_zone, working_hours (in their own zone; days are 1 Monday to 7 Sunday) and busy ' +
  'intervals. free does NOT account for working hours or nights: pick a time inside everyone\'s ' +
  'working_hours yourself, converting from UTC with their time_zone. Only when someone is busy is ' +
  'known, never what with. An id that is not an active member of this workspace is left out of ' +
  'people: say so rather than treating them as free. To book the time, use workel_create_event. ' +
  UNTRUSTED_CONTENT_NOTE;

interface FindFreeTimeArgs {
  member_ids: string[];
  from: string;
  to: string;
  duration_minutes: number;
}

function rejection(text: string): ToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

/** A bare date or a date-time with no offset is read as UTC, the way the description says. */
function toInstant(value: string): Date {
  const hasOffset = /(?:Z|[+-]\d{2}:?\d{2})$/.test(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return new Date(`${value}T00:00:00Z`);
  return new Date(hasOffset ? value.replace(' ', 'T') : `${value.replace(' ', 'T')}Z`);
}

interface Span {
  start: number;
  end: number;
}

/** The gaps of at least `minMs` between merged `busy` spans, inside [from, to]. */
export function freeStretches(busy: Span[], from: number, to: number, minMs: number): Span[] {
  const sorted = busy
    .map((span) => ({ start: Math.max(span.start, from), end: Math.min(span.end, to) }))
    .filter((span) => span.end > span.start)
    .sort((a, b) => a.start - b.start);

  const free: Span[] = [];
  let cursor = from;
  for (const span of sorted) {
    if (span.start - cursor >= minMs) free.push({ start: cursor, end: span.start });
    cursor = Math.max(cursor, span.end);
  }
  if (to - cursor >= minMs) free.push({ start: cursor, end: to });

  return free;
}

export const workelFindFreeTime: ToolFactory = (client) =>
  defineTool({
    name: 'workel_find_free_time',
    description: DESCRIPTION,
    inputSchema: {
      member_ids: z.array(z.string().min(1)).min(1).max(MAX_PEOPLE),
      from: isoDateOrDateTimeSchema,
      to: isoDateOrDateTimeSchema,
      duration_minutes: z.number().int().min(5).max(1440).default(30),
    },
    annotations: { ...READ_ANNOTATIONS, title: 'Find free time' },
    scope: 'read:events',
    handler: async (args) => {
      const { member_ids: memberIds, from, to, duration_minutes: minutes } = args as unknown as FindFreeTimeArgs;

      const start = toInstant(from);
      const end = toInstant(to);
      if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
        return rejection('from and to must be dates (YYYY-MM-DD) or ISO 8601 date-times.');
      }
      if (end.getTime() <= start.getTime()) {
        return rejection('to must be after from.');
      }
      if (end.getTime() - start.getTime() > MAX_WINDOW_DAYS * 24 * 60 * 60 * 1000) {
        return rejection(
          `The window is longer than ${MAX_WINDOW_DAYS} days, the most that can be looked at in one call. ` +
            'Ask for a shorter window, or call again for the following days.'
        );
      }

      const result = await client.get<{ data: WireAvailability[] }>('/availability', {
        user_ids: memberIds,
        from: start.toISOString(),
        to: end.toISOString(),
      });
      const people = result.data.data;

      const busy: Span[] = [];
      for (const person of people) {
        for (const span of person.busy) {
          busy.push({ start: Date.parse(span.start), end: Date.parse(span.end) });
        }
      }

      const all = freeStretches(busy, start.getTime(), end.getTime(), minutes * 60 * 1000);
      const found = new Set(people.map((person) => person.user_id));

      return jsonToolResult({
        from: start.toISOString(),
        to: end.toISOString(),
        duration_minutes: minutes,
        free: all.slice(0, MAX_FREE_STRETCHES).map((span) => ({
          start: new Date(span.start).toISOString(),
          end: new Date(span.end).toISOString(),
          minutes: Math.round((span.end - span.start) / 60000),
        })),
        more_free_not_shown: Math.max(0, all.length - MAX_FREE_STRETCHES),
        people: people.map((person) => ({
          member_id: person.user_id,
          time_zone: person.time_zone,
          working_hours: person.working_hours,
          busy: person.busy,
        })),
        // Asked about but not an active member of this workspace: unknown, not free.
        not_found_member_ids: memberIds.filter((id) => !found.has(id)),
      });
    },
  });
