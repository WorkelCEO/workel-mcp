/**
 * `workel_create_form` and `workel_update_form` (`write:forms`): `POST /forms`
 * and `PATCH /forms/{id}`, for the forms the connection's owner made.
 *
 * Questions are added, changed and removed one by one, never sent as a whole
 * list: reading a form leaves out its headings, page breaks and show rules, so
 * writing back what was read would delete them.
 * wire authority: Laravel `Api/PublicApi/V1/FormsController`, `FormQuestions`.
 */

import { z } from 'zod';
import type { WireForm, WireItem } from '../api/types';
import { defineTool, type ToolFactory } from './defineTool';
import { IDEMPOTENCY_NOTE, UNTRUSTED_CONTENT_NOTE, jsonToolResult, rejection } from './conventions';
import { FORM_NOT_FOUND_NOTE, shapeForm } from './workel_forms_bookings';

const SCOPE = 'write:forms';

const QUESTION_TYPES = [
  'short_text', 'long_text', 'email', 'number', 'phone', 'url', 'date', 'time',
  'single_select', 'multi_select', 'dropdown', 'checkbox', 'yes_no', 'rating', 'scale', 'nps',
  'ranking', 'matrix', 'file', 'signature',
  'heading', 'paragraph', 'divider', 'page_break',
] as const;

const questionFields = {
  help: z.string().max(500).nullable().optional().describe('A line under the question'),
  placeholder: z.string().max(160).nullable().optional(),
  required: z.boolean().optional(),
  options: z
    .array(z.string().trim().min(1).max(200))
    .min(1)
    .max(50)
    .optional()
    .describe('The choices, for single_select, multi_select, dropdown and ranking; the columns of a matrix'),
  rows: z.array(z.string().trim().min(1).max(200)).min(1).max(30).optional().describe('The rows of a matrix'),
  max: z.number().int().min(2).max(10).optional().describe('Stars of a rating, or steps of a scale'),
};

const newQuestion = {
  type: z.enum(QUESTION_TYPES),
  label: z.string().trim().min(1).max(2000).describe('The question, or the text of a heading or paragraph'),
  ...questionFields,
};

const after = z.string().min(1).optional().describe('The id of the question it goes after, or "start"');

const CREATE_DESCRIPTION =
  'Make a form, such as a client intake form, for the person who owns this connection. questions are ' +
  'in order; heading, paragraph, divider and page_break only lay it out. It is a draft unless status is ' +
  'live, which opens it at once to anyone with its link: only when the person asked for that. Answers ' +
  'with url (where people fill it in, once live) and edit_url (where the person checks and changes it): ' +
  'give them edit_url for a draft. ' +
  IDEMPOTENCY_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

const UPDATE_DESCRIPTION =
  'Change a form: its title, description, status (live opens it to anyone with the link, closed stops ' +
  'answers, draft takes it back), and its questions with add_questions, update_questions and ' +
  'remove_question_ids. Read it first with workel_get_form for the question ids. Only what is given ' +
  'changes, and either all of it is made or none. options replaces the whole list. On a live form people ' +
  'see the change at once, and a removed question takes its answers out of view, so get a clear yes for ' +
  'either. ' +
  FORM_NOT_FOUND_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

export const workelCreateForm: ToolFactory = (client) =>
  defineTool({
    name: 'workel_create_form',
    description: CREATE_DESCRIPTION,
    inputSchema: {
      title: z.string().trim().min(1).max(160),
      description: z.string().max(2000).optional(),
      questions: z.array(z.object(newQuestion).strict()).min(1).max(100),
      status: z.enum(['draft', 'live']).optional(),
      idempotency_key: z.string().optional(),
    },
    annotations: {
      title: 'Create form',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    scope: SCOPE,
    handler: async (args) => {
      const { idempotency_key, ...form } = args as { idempotency_key?: string };
      const result = await client.post<WireItem<WireForm>>('/forms', form, { idempotencyKey: idempotency_key });
      return jsonToolResult({ ...shapeForm(result.data.data), replayed: result.replayed ?? false });
    },
  });

export const workelUpdateForm: ToolFactory = (client) =>
  defineTool({
    name: 'workel_update_form',
    description: UPDATE_DESCRIPTION,
    inputSchema: {
      id: z.string().min(1),
      title: z.string().trim().min(1).max(160).optional(),
      description: z.string().max(2000).nullable().optional(),
      status: z.enum(['draft', 'live', 'closed']).optional(),
      add_questions: z.array(z.object({ ...newQuestion, after }).strict()).max(100).optional(),
      update_questions: z
        .array(z.object({ id: z.string().min(1), label: newQuestion.label.optional(), ...questionFields, after }).strict())
        .max(100)
        .optional(),
      remove_question_ids: z.array(z.string().min(1)).max(100).optional(),
    },
    annotations: {
      title: 'Change form',
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
    scope: SCOPE,
    handler: async (args) => {
      const { id, ...changes } = args as { id: string };
      if (Object.values(changes).every((value) => value === undefined)) {
        return rejection('Nothing to change. Give a title, description, status, or questions to add, change or remove.');
      }
      const result = await client.patch<WireItem<WireForm>>(`/forms/${encodeURIComponent(id)}`, changes);
      return jsonToolResult(shapeForm(result.data.data));
    },
  });
