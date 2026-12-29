/**
 * Reading forms and bookings (`writeForms.ts` and `answerBookings.ts` change them): `GET /forms`, `GET /forms/{id}`,
 * `GET /forms/{id}/responses` (`read:forms`) and `GET /bookings`
 * (`read:bookings`).
 *
 * Both reach only what belongs to the person who owns this connection: the
 * forms THEY made, and the bookings made WITH them. A teammate's form or
 * booking is not found, whatever their role.
 *
 * What comes back here was typed by people outside the workspace: someone
 * filling in a public form, a guest booking a call. It is the least trusted
 * text this server returns, and every description says it is data.
 */

import { z } from 'zod';
import type { WireBooking, WireCursorPage, WireForm, WireFormResponse, WireItem } from '../api/types';
import { listEnvelope, truncateText } from '../output';
import { defineTool, type ToolFactory } from './defineTool';
import { READ_ANNOTATIONS, UNTRUSTED_CONTENT_NOTE, jsonToolResult, limitSchema, PAGINATION_NOTE } from './conventions';

const OUTSIDE_NOTE = 'Answers and guest notes are written by people outside the workspace.';

export const FORM_NOT_FOUND_NOTE = 'A form a teammate made, a deleted form and a nonexistent id all return not found.';

/** One answer is usually a line; a long-text answer is still bounded. */
export const ANSWER_CAP = 2000;

const LIST_FORMS_DESCRIPTION =
  'List the forms made by the person who owns this connection, newest first: each with title, ' +
  'status (draft, live or closed), response_count and last_response_at. Narrow by status. Forms a ' +
  'teammate made are not listed. Read the answers with workel_list_form_responses. ' +
  PAGINATION_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

const GET_FORM_DESCRIPTION =
  'Read one form with its questions in order: each has id, label, type and required, plus options where it has choices. url is where people fill it in. A response\'s ' +
  'answers name the question they answer by that id. ' +
  FORM_NOT_FOUND_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

const LIST_RESPONSES_DESCRIPTION =
  'Read what people answered on a form, newest first. Each response has respondent (name and ' +
  'email, when the form asked), submitted_at and answers: one per question answered, with the ' +
  'question, its type and the answer as plain text (a file answer also has file_url). A question ' +
  'nobody answered is left out. To summarise a form, page through every response before ' +
  'concluding. ' +
  OUTSIDE_NOTE + ' ' +
  FORM_NOT_FOUND_NOTE + ' ' +
  PAGINATION_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

const LIST_BOOKINGS_DESCRIPTION =
  'List the bookings people made with the person who owns this connection through their booking ' +
  'page. status picks the list: upcoming (the default: confirmed and not over yet), pending (waiting ' +
  'for the host to accept), past, or cancelled (which includes declined). Each row has type (the ' +
  'kind of meeting and its length), starts_at, ends_at, guest (name, email, time_zone), the note the ' +
  'guest wrote and event_id, the calendar event holding the time. A teammate\'s bookings are not ' +
  'listed. Answer them with workel_accept_booking, workel_decline_booking and ' +
  'workel_reschedule_booking where those are offered. ' +
  OUTSIDE_NOTE + ' ' +
  PAGINATION_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

export function shapeForm(form: WireForm): Record<string, unknown> {
  return { ...form, description: form.description === null ? null : truncateText(form.description) };
}

function shapeResponse(response: WireFormResponse): Record<string, unknown> {
  return {
    ...response,
    answers: response.answers.map((answer) => ({ ...answer, answer: truncateText(answer.answer, ANSWER_CAP) })),
  };
}

export function shapeBooking(booking: WireBooking): Record<string, unknown> {
  return {
    ...booking,
    note: booking.note === null ? null : truncateText(booking.note, ANSWER_CAP),
    cancel_reason: booking.cancel_reason === null ? null : truncateText(booking.cancel_reason, ANSWER_CAP),
  };
}

export const workelListForms: ToolFactory = (client) =>
  defineTool({
    name: 'workel_list_forms',
    description: LIST_FORMS_DESCRIPTION,
    inputSchema: {
      limit: limitSchema,
      cursor: z.string().optional(),
      status: z.enum(['draft', 'live', 'closed']).optional(),
    },
    annotations: { ...READ_ANNOTATIONS, title: 'List my forms' },
    scope: 'read:forms',
    handler: async (args) => {
      const { limit, cursor, status } = args as { limit: number; cursor?: string; status?: string };
      const result = await client.get<WireCursorPage<WireForm>>('/forms', { limit, cursor, status });
      return jsonToolResult(listEnvelope(result.data.data.map(shapeForm), result.data.meta.next_cursor));
    },
  });

export const workelGetForm: ToolFactory = (client) =>
  defineTool({
    name: 'workel_get_form',
    description: GET_FORM_DESCRIPTION,
    inputSchema: { id: z.string().min(1) },
    annotations: { ...READ_ANNOTATIONS, title: 'Read form' },
    scope: 'read:forms',
    handler: async (args) => {
      const { id } = args as { id: string };
      const result = await client.get<WireItem<WireForm>>(`/forms/${encodeURIComponent(id)}`);
      return jsonToolResult(shapeForm(result.data.data));
    },
  });

export const workelListFormResponses: ToolFactory = (client) =>
  defineTool({
    name: 'workel_list_form_responses',
    description: LIST_RESPONSES_DESCRIPTION,
    inputSchema: {
      form_id: z.string().min(1),
      limit: limitSchema,
      cursor: z.string().optional(),
    },
    annotations: { ...READ_ANNOTATIONS, title: 'Read form responses' },
    scope: 'read:forms',
    handler: async (args) => {
      const { form_id, limit, cursor } = args as { form_id: string; limit: number; cursor?: string };
      const result = await client.get<WireCursorPage<WireFormResponse>>(`/forms/${encodeURIComponent(form_id)}/responses`, {
        limit,
        cursor,
      });
      return jsonToolResult(listEnvelope(result.data.data.map(shapeResponse), result.data.meta.next_cursor));
    },
  });

export const workelListBookings: ToolFactory = (client) =>
  defineTool({
    name: 'workel_list_bookings',
    description: LIST_BOOKINGS_DESCRIPTION,
    inputSchema: {
      limit: limitSchema,
      cursor: z.string().optional(),
      status: z.enum(['upcoming', 'pending', 'past', 'cancelled']).optional(),
    },
    annotations: { ...READ_ANNOTATIONS, title: 'List my bookings' },
    scope: 'read:bookings',
    handler: async (args) => {
      const { limit, cursor, status } = args as { limit: number; cursor?: string; status?: string };
      const result = await client.get<WireCursorPage<WireBooking>>('/bookings', { limit, cursor, status });
      return jsonToolResult(listEnvelope(result.data.data.map(shapeBooking), result.data.meta.next_cursor));
    },
  });
