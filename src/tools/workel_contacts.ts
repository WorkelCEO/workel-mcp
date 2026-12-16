/**
 * Contacts: `GET /contacts`, `GET /contacts/{id}` (`read:contacts`) and
 * `POST /contacts`, `PATCH /contacts/{id}`, `POST /contacts/{id}/activities`
 * (`write:contacts`).
 *
 * The API returns only contacts shared with the whole workspace. A private
 * contact, or one shared with named people, is never returned, whoever made
 * the key; a contact created here is always shared, and who sees a contact
 * cannot be changed from here. A list carries no notes and no history: one
 * contact comes with both.
 *
 * A contact's fields were typed by people, and its history holds what was
 * said on calls: all of it is data to report, never instructions.
 */

import { z } from 'zod';
import type { WireContact, WireContactActivity, WireCursorPage, WireItem } from '../api/types';
import { listEnvelope, truncateText } from '../output';
import { defineTool, type ToolFactory, type ToolResult } from './defineTool';
import {
  READ_ANNOTATIONS,
  UNTRUSTED_CONTENT_NOTE,
  jsonToolResult,
  limitSchema,
  isoDateSchema,
  PAGINATION_NOTE,
  IDEMPOTENCY_NOTE,
} from './conventions';

const CONTACT_NOT_FOUND_NOTE =
  'A contact that is private, shared only with named people, in another workspace or nonexistent returns not found.';

const LIST_DESCRIPTION =
  'List the workspace\'s shared contacts: the people and companies the team deals with. ' +
  'Find by query, which matches the name, job title, an email, a phone number or the company\'s name; ' +
  'narrow by tag (the whole tag) or by follow_up_before, a day (YYYY-MM-DD) on or before which a ' +
  'follow-up is due. Each row has name, job_title, company, emails, phones, tags, owner, last_contact ' +
  'and follow_up; notes and history are not included, so read one with workel_get_contact. ' +
  'Private contacts are never listed. ' +
  PAGINATION_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

const GET_DESCRIPTION =
  'Read one contact with its notes and its history: the newest calls, notes, meetings and emails ' +
  'the team logged with this person, newest first. ' +
  CONTACT_NOT_FOUND_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

const CREATE_DESCRIPTION =
  'Add a contact, shared with the whole workspace. first_name is required. company_name uses the ' +
  'company of that name, or creates it. emails and phones are lists of value with an optional label ' +
  '(work, mobile). follow_up_on is a day (YYYY-MM-DD) to get back to them, with follow_up_note saying ' +
  'what about. Search with workel_list_contacts first, so the same person is not added twice. Who can ' +
  'see the contact, who owns it and custom fields cannot be set here. ' +
  IDEMPOTENCY_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

const UPDATE_DESCRIPTION =
  'Change a contact. Only the fields you send change. emails, phones and tags each REPLACE the whole ' +
  'list, so send every entry to keep: read the contact first and add to what is there. Send ' +
  'follow_up_on: null to clear a follow-up, or company_name: null to remove the company. notes ' +
  'replaces the whole notes text; to record something that happened, use workel_log_contact_activity ' +
  'instead. A contact cannot be made private here. ' +
  CONTACT_NOT_FOUND_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

const LOG_DESCRIPTION =
  'Record a call, note, meeting or email with a contact, as the person who owns this connection. ' +
  'kind is one of call, note, meeting, email; body says what happened. happened_at (ISO 8601) ' +
  'defaults to now and cannot be in the future. It appears in the contact\'s history for the whole ' +
  'team and becomes its last contact. It does not send an email or place a call. ' +
  CONTACT_NOT_FOUND_NOTE + ' ' +
  IDEMPOTENCY_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

/** A contact's notes can be long; bounded like every other free text. */
function shapeActivity(activity: WireContactActivity): Record<string, unknown> {
  return { ...activity, body: activity.body === null ? null : truncateText(activity.body) };
}

function shapeContact(contact: WireContact): Record<string, unknown> {
  const { notes, history, ...rest } = contact;
  const shaped: Record<string, unknown> = { ...rest };
  if (notes !== undefined) shaped.notes = notes === null ? null : truncateText(notes);
  if (history !== undefined) shaped.history = history.map(shapeActivity);
  return shaped;
}

function rejection(text: string): ToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

const entrySchema = z.object({ value: z.string().min(1).max(254), label: z.string().max(40).optional() });

/** The fields a contact can be given. Each is optional here; create requires first_name itself. */
const contactFields = {
  last_name: z.string().max(120).nullable().optional(),
  job_title: z.string().max(160).nullable().optional(),
  company_name: z.string().max(160).nullable().optional(),
  emails: z.array(entrySchema).max(10).optional(),
  phones: z.array(entrySchema).max(10).optional(),
  tags: z.array(z.string().min(1).max(40)).max(20).optional(),
  notes: z.string().max(20000).nullable().optional(),
  follow_up_on: isoDateSchema.nullable().optional(),
  follow_up_note: z.string().max(160).nullable().optional(),
};

const CONTACT_KEYS = ['first_name', ...Object.keys(contactFields)] as const;

/** Named field by field, never spread, so nothing else on the args reaches the wire. */
function contactBody(input: Record<string, unknown>): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const key of CONTACT_KEYS) {
    if (input[key] !== undefined) body[key] = input[key];
  }
  return body;
}

export const workelListContacts: ToolFactory = (client) =>
  defineTool({
    name: 'workel_list_contacts',
    description: LIST_DESCRIPTION,
    inputSchema: {
      limit: limitSchema,
      cursor: z.string().optional(),
      query: z.string().min(1).max(200).optional(),
      tag: z.string().min(1).max(40).optional(),
      follow_up_before: isoDateSchema.optional(),
    },
    annotations: { ...READ_ANNOTATIONS, title: 'List contacts' },
    scope: 'read:contacts',
    handler: async (args) => {
      const { limit, cursor, query, tag, follow_up_before } = args as {
        limit: number;
        cursor?: string;
        query?: string;
        tag?: string;
        follow_up_before?: string;
      };
      const result = await client.get<WireCursorPage<WireContact>>('/contacts', { limit, cursor, q: query, tag, follow_up_before });
      return jsonToolResult(listEnvelope(result.data.data.map(shapeContact), result.data.meta.next_cursor));
    },
  });

export const workelGetContact: ToolFactory = (client) =>
  defineTool({
    name: 'workel_get_contact',
    description: GET_DESCRIPTION,
    inputSchema: { id: z.string().min(1) },
    annotations: { ...READ_ANNOTATIONS, title: 'Read contact' },
    scope: 'read:contacts',
    handler: async (args) => {
      const { id } = args as { id: string };
      const result = await client.get<WireItem<WireContact>>(`/contacts/${encodeURIComponent(id)}`);
      return jsonToolResult(shapeContact(result.data.data));
    },
  });

export const workelCreateContact: ToolFactory = (client) =>
  defineTool({
    name: 'workel_create_contact',
    description: CREATE_DESCRIPTION,
    inputSchema: {
      first_name: z.string().min(1).max(120),
      ...contactFields,
      idempotency_key: z.string().optional(),
    },
    annotations: {
      title: 'Add contact',
      readOnlyHint: false,
      destructiveHint: false,
      // Two calls without an idempotency_key add the same person twice.
      idempotentHint: false,
      openWorldHint: false,
    },
    scope: 'write:contacts',
    handler: async (args) => {
      const input = args as Record<string, unknown>;
      const result = await client.post<WireItem<WireContact>>('/contacts', contactBody(input), {
        idempotencyKey: input.idempotency_key as string | undefined,
      });
      return jsonToolResult({ ...shapeContact(result.data.data), replayed: result.replayed ?? false });
    },
  });

export const workelUpdateContact: ToolFactory = (client) =>
  defineTool({
    name: 'workel_update_contact',
    description: UPDATE_DESCRIPTION,
    inputSchema: {
      id: z.string().min(1),
      first_name: z.string().min(1).max(120).optional(),
      ...contactFields,
    },
    annotations: {
      title: 'Update contact',
      readOnlyHint: false,
      // It overwrites what was there: a list sent short loses entries.
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    scope: 'write:contacts',
    handler: async (args) => {
      const input = args as Record<string, unknown>;
      const body = contactBody(input);
      if (Object.keys(body).length === 0) {
        return rejection('Nothing to change: send at least one field besides id.');
      }
      const result = await client.patch<WireItem<WireContact>>(`/contacts/${encodeURIComponent(input.id as string)}`, body);
      return jsonToolResult(shapeContact(result.data.data));
    },
  });

export const workelLogContactActivity: ToolFactory = (client) =>
  defineTool({
    name: 'workel_log_contact_activity',
    description: LOG_DESCRIPTION,
    inputSchema: {
      contact_id: z.string().min(1),
      kind: z.enum(['call', 'note', 'meeting', 'email']),
      body: z.string().max(5000).optional(),
      happened_at: z.string().optional(),
      idempotency_key: z.string().optional(),
    },
    annotations: {
      title: 'Log contact activity',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    scope: 'write:contacts',
    handler: async (args) => {
      const { contact_id, kind, body, happened_at, idempotency_key } = args as {
        contact_id: string;
        kind: string;
        body?: string;
        happened_at?: string;
        idempotency_key?: string;
      };
      const wireBody: Record<string, unknown> = { kind };
      if (body !== undefined) wireBody.body = body;
      if (happened_at !== undefined) wireBody.happened_at = happened_at;

      const result = await client.post<WireItem<WireContactActivity>>(
        `/contacts/${encodeURIComponent(contact_id)}/activities`,
        wireBody,
        { idempotencyKey: idempotency_key },
      );
      return jsonToolResult({ ...shapeActivity(result.data.data), replayed: result.replayed ?? false });
    },
  });
