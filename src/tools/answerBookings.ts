/**
 * Answering bookings: `GET /bookings/{id}/times` (`read:bookings`) and, under
 * `write:bookings`, `POST /bookings/{id}/accept`, `/decline`, `/reschedule`.
 *
 * Each answer emails the guest, somebody outside the workspace, in the name of
 * the connection's owner, so all three are marked destructive: it cannot be
 * taken back.
 */

import { z } from 'zod';
import type { WireBooking, WireItem } from '../api/types';
import { defineTool, type ToolFactory } from './defineTool';
import { READ_ANNOTATIONS, UNTRUSTED_CONTENT_NOTE, isoDateOrDateTimeSchema, jsonToolResult } from './conventions';
import { shapeBooking } from './workel_forms_bookings';

const SCOPE = 'write:bookings';

const ANSWER_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: true,
  // A booking that was answered is refused the second time, never answered twice.
  idempotentHint: true,
  openWorldHint: false,
};

const CONFIRM_NOTE = 'The guest is emailed at once, so say who, what and when, and get a clear yes first.';

const TIMES_DESCRIPTION =
  'List the start times a booking could move to, from `from` up to but not including `to` (at most 62 days; for one day, `to` is the day after): the times its ' +
  'booking page offers, with the host\'s hours, buffers and other meetings respected. time_zone is the ' +
  'host\'s; the times themselves are UTC. ' +
  UNTRUSTED_CONTENT_NOTE;

const ACCEPT_DESCRIPTION =
  'Accept a booking request that is waiting (workel_list_bookings, status pending). It is confirmed and ' +
  'goes on the calendar. ' + CONFIRM_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

const DECLINE_DESCRIPTION =
  'Decline a booking request that is waiting. reason is optional and the guest reads it as written. ' +
  'A booking that was already accepted cannot be cancelled from here. ' + CONFIRM_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

const RESCHEDULE_DESCRIPTION =
  'Move a confirmed booking to another time, with its calendar event. starts_at must be one of the times ' +
  'from workel_list_booking_times. Accept a waiting request before moving it. ' + CONFIRM_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

const path = (id: string, action: string) => `/bookings/${encodeURIComponent(id)}/${action}`;

export const workelListBookingTimes: ToolFactory = (client) =>
  defineTool({
    name: 'workel_list_booking_times',
    description: TIMES_DESCRIPTION,
    inputSchema: { id: z.string().min(1), from: isoDateOrDateTimeSchema, to: isoDateOrDateTimeSchema },
    annotations: { ...READ_ANNOTATIONS, title: 'List times for a booking' },
    scope: 'read:bookings',
    handler: async (args) => {
      const { id, from, to } = args as { id: string; from: string; to: string };
      const result = await client.get<WireItem<{ time_zone: string | null; times: string[] }>>(path(id, 'times'), {
        from,
        to,
      });
      return jsonToolResult(result.data.data);
    },
  });

export const workelAcceptBooking: ToolFactory = (client) =>
  defineTool({
    name: 'workel_accept_booking',
    description: ACCEPT_DESCRIPTION,
    inputSchema: { id: z.string().min(1) },
    annotations: { ...ANSWER_ANNOTATIONS, title: 'Accept booking' },
    scope: SCOPE,
    handler: async (args) => {
      const { id } = args as { id: string };
      const result = await client.post<WireItem<WireBooking>>(path(id, 'accept'), {});
      return jsonToolResult(shapeBooking(result.data.data));
    },
  });

export const workelDeclineBooking: ToolFactory = (client) =>
  defineTool({
    name: 'workel_decline_booking',
    description: DECLINE_DESCRIPTION,
    inputSchema: { id: z.string().min(1), reason: z.string().max(1000).optional() },
    annotations: { ...ANSWER_ANNOTATIONS, title: 'Decline booking' },
    scope: SCOPE,
    handler: async (args) => {
      const { id, reason } = args as { id: string; reason?: string };
      const result = await client.post<WireItem<WireBooking>>(path(id, 'decline'), reason === undefined ? {} : { reason });
      return jsonToolResult(shapeBooking(result.data.data));
    },
  });

export const workelRescheduleBooking: ToolFactory = (client) =>
  defineTool({
    name: 'workel_reschedule_booking',
    description: RESCHEDULE_DESCRIPTION,
    inputSchema: {
      id: z.string().min(1),
      starts_at: z.string().datetime({ offset: true }).describe('ISO 8601 with a zone, such as 2026-01-31T09:00:00Z'),
    },
    annotations: { ...ANSWER_ANNOTATIONS, title: 'Move booking' },
    scope: SCOPE,
    handler: async (args) => {
      const { id, starts_at } = args as { id: string; starts_at: string };
      const result = await client.post<WireItem<WireBooking>>(path(id, 'reschedule'), { starts_at });
      return jsonToolResult(shapeBooking(result.data.data));
    },
  });
