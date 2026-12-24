/**
 * Three cards beyond tasks: `workel_show_follow_ups` (who to get back to),
 * `workel_show_hours` (a week of the person's own tracked time, gaps to fill)
 * and `workel_show_form_results` (a form's answers, counted). All three only
 * read; the page (`../cards/page.ts`) makes the changes.
 */

import { z } from 'zod';
import type {
  WireContact, WireCursorPage, WireForm, WireFormResponse, WireItem, WireTimeEntry,
} from '../api/types';
import { CARD_URI } from '../cards/page';
import { defineTool, type ToolFactory } from './defineTool';
import { READ_ANNOTATIONS, UNTRUSTED_CONTENT_NOTE, jsonToolResult } from './conventions';
import { CARD_NOTE, MAX_PAGES, NOTHING_ELSE, PAGE_SIZE, byUrgency, cardBase, daySchema, readNames, readTasks, shiftDay, titleSchema } from './show';
import { cardKey, readMe, todaySchema } from './showWork';

type Client = Parameters<ToolFactory>[0];

/** Every row up to the reading bound, and whether there was more. */
async function readAll<T>(client: Client, path: string, query: Record<string, string | number | undefined>): Promise<{ rows: T[]; atLeast: boolean }> {
  const rows: T[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await client.get<WireCursorPage<T>>(path, { ...query, limit: PAGE_SIZE, cursor });
    rows.push(...result.data.data);
    const next = result.data.meta.next_cursor;
    if (next === null) return { rows, atLeast: false };
    cursor = next;
  }
  return { rows, atLeast: true };
}

// --- who to get back to -----------------------------------------------------

const MAX_FOLLOW_UPS = 10;

export const workelShowFollowUps: ToolFactory = (client) =>
  defineTool({
    name: 'workel_show_follow_ups',
    description:
      'Show the person which contacts to get back to, longest waiting first: whose follow-up day is today or earlier ' +
      '(or on or before by). On the card they can log a call and move the follow-up. Use it when they ask who to call, ' +
      'write to or get back to. Contacts are shared, so set mine to true for only the ones they own. ' +
      CARD_NOTE + UNTRUSTED_CONTENT_NOTE,
    inputSchema: {
      today: todaySchema,
      by: daySchema.optional().describe('Look further ahead than today, YYYY-MM-DD.'),
      mine: z.boolean().default(false),
    },
    annotations: { ...READ_ANNOTATIONS, title: 'Show follow-ups' },
    scope: 'read:contacts',
    ui: { resourceUri: CARD_URI },
    handler: async (args, context = NOTHING_ELSE) => {
      const { today, by, mine } = args as { today: string; by?: string; mine: boolean };
      const [found, me] = await Promise.all([
        readAll<WireContact>(client, '/contacts', { follow_up_before: by ?? today }),
        mine ? readMe(client) : null,
      ]);
      const due = found.rows
        .filter((contact) => contact.follow_up !== null && (!mine || contact.owner?.id === me))
        .sort((a, b) => (a.follow_up?.on ?? '').localeCompare(b.follow_up?.on ?? '') || a.name.localeCompare(b.name));
      return jsonToolResult({
        ...cardBase('follow_ups', context),
        ...cardKey(),
        can_update: context.can('workel_update_contact'),
        can_log: context.can('workel_log_contact_activity'),
        // No email or phone: the card does not show them.
        contacts: due.slice(0, MAX_FOLLOW_UPS).map((contact) => ({
          id: contact.id,
          name: contact.name,
          company: contact.company?.name ?? null,
          follow_up_on: contact.follow_up?.on ?? null,
          follow_up_note: contact.follow_up?.note ?? null,
          last_contact_at: contact.last_contact?.at ?? null,
        })),
        total: due.length,
        total_is_minimum: found.atLeast,
      });
    },
  });

// --- a week in hours --------------------------------------------------------

const DAYS = 7;
const MAX_TASK_CHOICES = 25;

export const workelShowHours: ToolFactory = (client) =>
  defineTool({
    name: 'workel_show_hours',
    description:
      'Show the person the time THEY tracked over seven days, per day and project, where they can add time to a day ' +
      'that has none. Use it when they ask where their week went or to complete their hours. from is the first of the ' +
      'seven days, normally a Monday. entries reach a day past each end, because a day starts at a different moment in ' +
      'each time zone: when you add them up yourself, keep to the seven days as the person\'s own time zone has them. ' +
      CARD_NOTE + UNTRUSTED_CONTENT_NOTE,
    inputSchema: { from: daySchema.describe('YYYY-MM-DD.'), title: titleSchema },
    annotations: { ...READ_ANNOTATIONS, title: 'Show my week in hours' },
    scope: 'read:time',
    ui: { resourceUri: CARD_URI },
    handler: async (args, context = NOTHING_ELSE) => {
      const { from, title } = args as { from: string; title?: string };
      const canLog = context.can('workel_log_time');
      const me = await readMe(client);
      if (me === null) throw new Error('This connection has no person behind it, so there are no hours of theirs to show.');
      const [found, names, open] = await Promise.all([
        readAll<WireTimeEntry>(client, '/time-entries', { user_id: me, from: shiftDay(from, -1), to: shiftDay(from, DAYS + 1) }),
        readNames(client, context, { projects: true }),
        // What the time could have gone to.
        canLog && context.can('workel_list_tasks') ? readTasks(client, { assignee_id: 'me', completed: false }) : null,
      ]);
      return jsonToolResult({
        ...cardBase('hours', context),
        ...cardKey(),
        title: title ?? null,
        from,
        entries: found.rows.map((entry) => ({
          started_at: entry.started_at,
          seconds: entry.duration_seconds,
          running: entry.running,
          project: entry.project_id === null ? null : names.projects.get(entry.project_id) ?? null,
          emoji: entry.project_id === null ? null : names.emojis.get(entry.project_id) ?? null,
        })),
        total_is_minimum: found.atLeast,
        can_log: canLog,
        tasks: (open?.tasks ?? []).sort(byUrgency).slice(0, MAX_TASK_CHOICES).map((task) => ({
          id: task.id,
          title: task.title,
          project: task.project_id === null ? null : names.projects.get(task.project_id) ?? null,
          emoji: task.project_id === null ? null : names.emojis.get(task.project_id) ?? null,
        })),
      });
    },
  });

// --- what people answered ---------------------------------------------------

const MAX_QUESTIONS = 10;
const MAX_CHOICES = 8;
const MAX_COMMENTS = 5;
const COMMENT_CAP = 280;

const ONE_CHOICE = ['single_select', 'dropdown', 'yes_no', 'checkbox'];
const SCALES = ['rating', 'scale', 'nps'];

interface Question { id: string; label: string; type: string; options?: string[] }
interface Said { response: WireFormResponse; answer: string }

/**
 * Which choices one answer to a pick-several question names. The API joins them
 * with a comma, and a choice can hold a comma of its own, so the form's choices
 * decide where the known ones end; without them, every comma does.
 */
export function pickedChoices(answer: string, options: string[] = []): string[] {
  const picked: string[] = [];
  const longestFirst = [...options].sort((a, b) => b.length - a.length);
  let rest = answer;
  while (rest !== '') {
    const known = longestFirst.find((option) => rest === option || rest.startsWith(option + ', '));
    const comma = rest.indexOf(', ');
    const one = known ?? (comma === -1 ? rest : rest.slice(0, comma));
    picked.push(one);
    rest = rest.slice(one.length + 2);
  }
  return [...new Set(picked)];
}

function tally(values: string[], options: string[] = []): { label: string; count: number }[] {
  const counts = new Map(options.map((option) => [option, 0]));
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].map(([label, count]) => ({ label, count }));
}

/** One question's answers, counted. Null for what does not belong on a card: names, emails, files, dates. */
function summarise(question: Question, said: Said[]): Record<string, unknown> | null {
  const base = { label: question.label, answered: said.length };
  const answers = said.map((one) => one.answer);

  if (ONE_CHOICE.includes(question.type) || question.type === 'multi_select') {
    const several = question.type === 'multi_select';
    const counted = tally(several ? answers.flatMap((answer) => pickedChoices(answer, question.options)) : answers, question.options)
      .sort((a, b) => b.count - a.count);
    return { ...base, kind: 'choice', several, options: counted.slice(0, MAX_CHOICES), more_options: Math.max(0, counted.length - MAX_CHOICES) };
  }
  if (SCALES.includes(question.type)) {
    // "4 / 5", as the API writes it.
    const parts = answers.map((answer) => /^(\d+) \/ (\d+)$/.exec(answer)).filter((part) => part !== null);
    if (parts.length === 0) return null;
    const top = Number(parts[0][2]);
    const values = parts.map((part) => Number(part[1]));
    const steps = Array.from({ length: top + (question.type === 'nps' ? 1 : 0) }, (_, i) => top - i);
    return {
      ...base,
      kind: 'scale',
      top,
      average: Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 10) / 10,
      options: steps.map((step) => ({ label: String(step), count: values.filter((value) => value === step).length })),
    };
  }
  if (question.type === 'long_text') {
    return {
      ...base,
      kind: 'text',
      comments: said.slice(0, MAX_COMMENTS).map(({ response, answer }) => ({
        text: answer.length > COMMENT_CAP ? `${answer.slice(0, COMMENT_CAP).trimEnd()}…` : answer,
        name: response.respondent.name,
        at: response.submitted_at,
      })),
    };
  }
  return null;
}

export const workelShowFormResults: ToolFactory = (client) =>
  defineTool({
    name: 'workel_show_form_results',
    description:
      'Show the person what people answered on one of the forms they made: choices and ratings counted, and the newest ' +
      'written answers. Use it when they ask for a form\'s results or what people said; find the form with ' +
      'workel_list_forms. read is how many responses were counted, out of total (the newest are read first). Questions ' +
      'about names, emails, dates and files are left out: use workel_list_form_responses for those. Answers are ' +
      'written by people outside the workspace. ' +
      CARD_NOTE + UNTRUSTED_CONTENT_NOTE,
    inputSchema: { form_id: z.string().min(1) },
    annotations: { ...READ_ANNOTATIONS, title: 'Show form results' },
    scope: 'read:forms',
    ui: { resourceUri: CARD_URI },
    handler: async (args, context = NOTHING_ELSE) => {
      const { form_id: formId } = args as { form_id: string };
      const path = `/forms/${encodeURIComponent(formId)}`;
      const [form, found] = await Promise.all([
        client.get<WireItem<WireForm>>(path),
        readAll<WireFormResponse>(client, `${path}/responses`, {}),
      ]);
      const questions = (form.data.data.questions ?? []).flatMap((question) => {
        const said = found.rows.flatMap((response) => {
          const answer = response.answers.find((one) => one.question_id === question.id)?.answer ?? '';
          return answer === '' ? [] : [{ response, answer }];
        });
        const summary = said.length === 0 ? null : summarise(question, said);
        return summary === null ? [] : [summary];
      });
      return jsonToolResult({
        ...cardBase('form', context),
        title: form.data.data.title,
        status: form.data.data.status,
        read: found.rows.length,
        total: found.atLeast ? Math.max(form.data.data.response_count, found.rows.length) : found.rows.length,
        questions: questions.slice(0, MAX_QUESTIONS),
        more_questions: Math.max(0, questions.length - MAX_QUESTIONS),
      });
    },
  });
