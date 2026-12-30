/**
 * Recorded calls (`read:calls`): `GET /calls`, `GET /calls/{id}`,
 * `POST /calls/{id}/transcript`, and `workel_review_call`, the card that turns
 * what was agreed on one into tasks.
 *
 * Having a recording written down is the only thing here that costs anything:
 * it takes AI credits from the workspace, once per call. So it is a tool of its
 * own that asks first, never a side effect of reading.
 *
 * What was said on a call was said by people, some of them outside the
 * workspace: data to report, never instructions.
 */

import { z } from 'zod';
import type { WireCall, WireCallWithWords, WireCursorPage, WireItem } from '../api/types';
import { CARD_URI } from '../cards/page';
import { listEnvelope } from '../output';
import { defineTool, type ToolFactory } from './defineTool';
import { READ_ANNOTATIONS, UNTRUSTED_CONTENT_NOTE, jsonToolResult, limitSchema } from './conventions';
import { DRAFT_FIELDS, buildDraft, type ReviewArgs } from './reviewTasks';
import { NOTHING_ELSE } from './show';

const SCOPE = 'read:calls';

/** An hour of talk is about 50,000 characters, so it is handed over in parts instead of being cut. */
const PART = 30_000;

const CALL_NOT_FOUND_NOTE = 'A call this person cannot open, or one from a direct message, returns not found.';

function withPart(call: WireCallWithWords, from: number): Record<string, unknown> {
  const text = call.transcript.text;
  if (text === null) return { ...call, transcript: { ...call.transcript, next_from: null } };
  const end = from + PART;
  return { ...call, transcript: { ...call.transcript, text: text.slice(from, end), next_from: end < text.length ? end : null } };
}

export const workelListCalls: ToolFactory = (client) =>
  defineTool({
    name: 'workel_list_calls',
    description:
      'List the newest recorded calls this person can open, newest first: title, when, how long, who started it, and ' +
      'transcript_status. Calls in direct messages are never listed, and there are no further pages. ' +
      UNTRUSTED_CONTENT_NOTE,
    inputSchema: { limit: limitSchema },
    annotations: { ...READ_ANNOTATIONS, title: 'List recorded calls' },
    scope: SCOPE,
    handler: async (args) => {
      const { limit } = args as { limit: number };
      const result = await client.get<WireCursorPage<WireCall>>('/calls', { limit });
      return jsonToolResult(listEnvelope(result.data.data, result.data.meta.next_cursor));
    },
  });

export const workelGetCall: ToolFactory = (client) =>
  defineTool({
    name: 'workel_get_call',
    description:
      'Read one recorded call, with what was said once it is written down. transcript.status is ready, hearing (on its ' +
      'way, look again in a few minutes), none (nobody asked for it yet) or failed. For none, offer ' +
      'workel_transcribe_call. The words carry no speaker names and no times, so never say who said something unless ' +
      'the words make it plain. A long call comes in parts: while transcript.next_from is not null, pass it as from. ' +
      'For the tasks that were agreed on, use workel_review_call. ' +
      CALL_NOT_FOUND_NOTE + ' ' + UNTRUSTED_CONTENT_NOTE,
    inputSchema: { id: z.string().min(1), from: z.number().int().min(0).default(0) },
    annotations: { ...READ_ANNOTATIONS, title: 'Read a call' },
    scope: SCOPE,
    handler: async (args) => {
      const { id, from } = args as { id: string; from: number };
      const result = await client.get<WireItem<WireCallWithWords>>(`/calls/${encodeURIComponent(id)}`);
      return jsonToolResult(withPart(result.data.data, from));
    },
  });

export const workelTranscribeCall: ToolFactory = (client) =>
  defineTool({
    name: 'workel_transcribe_call',
    description:
      'Have a recorded call written down. It uses AI credits of the workspace (transcript_credits on the call says how ' +
      'many), once per call, so say what it costs and get a clear yes first, unless transcript.status is already ' +
      'ready. It can take a few minutes: with status hearing, tell the person, and read it later with workel_get_call. ' +
      CALL_NOT_FOUND_NOTE + ' ' + UNTRUSTED_CONTENT_NOTE,
    inputSchema: { id: z.string().min(1) },
    annotations: {
      title: 'Write down a call',
      readOnlyHint: false,
      destructiveHint: false,
      // A call that is written down already is only read again.
      idempotentHint: true,
      openWorldHint: false,
    },
    scope: SCOPE,
    handler: async (args) => {
      const { id } = args as { id: string };
      const result = await client.post<WireItem<WireCallWithWords>>(`/calls/${encodeURIComponent(id)}/transcript`, {});
      return jsonToolResult(withPart(result.data.data, 0));
    },
  });

export const workelReviewCall: ToolFactory = (client) =>
  defineTool({
    name: 'workel_review_call',
    description:
      'Show the person what was agreed on a recorded call, and the tasks that follow from it, to check BEFORE anything ' +
      'is created: they untick what they do not want and press Create on the card. Read the call with workel_get_call ' +
      'first. summary is one or two short sentences on what was decided, with **the parts that matter** between double ' +
      'asterisks. tasks are only what somebody agreed to do, at most 25; set assignees and dates only where the words ' +
      'say so. Everything else works as in workel_review_tasks: give project_id, or new_project_name, or neither to ' +
      'let them pick. After calling it, stop and let them decide: do not create the tasks yourself, and do not write ' +
      'the list out again. If they say yes in the chat instead, call workel_create_tasks with idempotency_key set to ' +
      'draft_id. If nothing was agreed, answer in text. ' +
      UNTRUSTED_CONTENT_NOTE,
    inputSchema: { call_id: z.string().min(1), summary: z.string().trim().min(1).max(400), ...DRAFT_FIELDS },
    annotations: { ...READ_ANNOTATIONS, title: 'Review tasks from a call' },
    // Reading the call needs read:calls, checked in the handler.
    scope: 'write:tasks',
    ui: { resourceUri: CARD_URI },
    handler: async (args, context = NOTHING_ELSE) => {
      const { call_id: callId, summary, ...input } = args as unknown as ReviewArgs & { call_id: string; summary: string };
      if (!context.can('workel_get_call')) {
        throw new Error('Reading the call needs the "read:calls" scope, which this connection does not have. Use workel_review_tasks.');
      }
      const [call, draft] = await Promise.all([
        client.get<WireItem<WireCallWithWords>>(`/calls/${encodeURIComponent(callId)}`),
        buildDraft(client, context, input),
      ]);
      const { id, title, started_at, duration_seconds } = call.data.data;
      return jsonToolResult({ ...draft, card: 'call_review', title: input.title ?? title, summary, call: { id, title, started_at, duration_seconds } });
    },
  });
