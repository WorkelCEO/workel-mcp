/**
 * `workel_review_tasks`: draft tasks as a card, for the person to check before
 * any of them exists. They untick what they do not want and press Create; the
 * card then calls `workel_create_project` (when the project is new) and
 * `workel_create_tasks` itself. The page is `../cards/page.ts`.
 *
 * This call only reads. It sits with the write tools because without them its
 * button could do nothing.
 *
 * Creating twice is the thing to prevent: a double press, a card reopened from
 * an old conversation, a "yes" typed in the chat as well. Every one of those
 * sends the same `draft_id` as its idempotency key, so the API replays the
 * first answer, or refuses a different selection. It keeps a key for a day;
 * `drafted_at` lets the card stop offering the button before then.
 */

import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { WorkelApiClient } from '../api/client';
import { mapProjectColumnFromWire } from '../api/mapping';
import type { WireCursorPage, WireItem, WireProject, WireProjectColumn } from '../api/types';
import { CARD_URI } from '../cards/page';
import { defineTool, type ToolContext, type ToolFactory } from './defineTool';
import { NOT_FOUND_NOTE, READ_ANNOTATIONS, UNTRUSTED_CONTENT_NOTE, jsonToolResult } from './conventions';
import { MAX_TASKS_PER_CALL, TASK_SCHEMA, lostField } from './createTasks';
import { NOTHING_ELSE, PAGE_SIZE, daySchema, readNames, titleSchema } from './show';

/** More choices than this belong in the chat. */
const MAX_PROJECT_CHOICES = 8;

const DRAFT_SCHEMA = TASK_SCHEMA.extend({ due_date: daySchema.optional(), start_date: daySchema.optional() });

export interface ReviewArgs {
  title?: string;
  project_id?: string;
  column_id?: string;
  new_project_name?: string;
  tasks: Array<z.infer<typeof DRAFT_SCHEMA>>;
}

/** What a draft is made of, shared with `workel_review_call`. */
export const DRAFT_FIELDS = {
  title: titleSchema,
  project_id: z.string().min(1).optional(),
  column_id: z.string().min(1).optional(),
  new_project_name: z.string().trim().min(1).max(255).optional(),
  tasks: z.array(DRAFT_SCHEMA).min(1).max(MAX_TASKS_PER_CALL),
};

/** Checks a draft against the workspace and returns what the card needs. Nothing is created. */
export async function buildDraft(client: WorkelApiClient, context: ToolContext, input: ReviewArgs): Promise<Record<string, unknown>> {
  const { project_id: projectId, column_id: columnId, new_project_name: newProject } = input;

  if (projectId !== undefined && newProject !== undefined) {
    throw new Error('Both project_id and new_project_name were given. Supply one, or neither to let the person pick.');
  }
  if (columnId !== undefined && projectId === undefined) {
    throw new Error('column_id needs the project_id it belongs to.');
  }
  if (newProject !== undefined && !context.can('workel_create_project')) {
    throw new Error('Creating a project needs the "write:projects" scope, which this connection does not have. Use an existing project.');
  }
  const lost = lostField(input.tasks);
  if (lost !== null) throw new Error(lost);

  const choosing = projectId === undefined && newProject === undefined;
  const mayRead = context.can('workel_list_projects');
  const path = `/projects/${encodeURIComponent(projectId ?? '')}`;
  const [names, project, columns] = await Promise.all([
    readNames(client, context, { projects: choosing }),
    projectId !== undefined && mayRead ? client.get<WireItem<WireProject>>(path) : null,
    columnId !== undefined && mayRead
      ? client.get<WireCursorPage<WireProjectColumn>>(`${path}/cards`, { limit: PAGE_SIZE })
      : null,
  ]);

  if (choosing && names.projects.size === 0) {
    throw new Error('There is no project to offer. Give project_id, or new_project_name to create one.');
  }
  const column = columns?.data.data.map(mapProjectColumnFromWire).find((one) => one.id === columnId);
  if (columns !== null && column === undefined) {
    throw new Error('That column is not in that project. Call workel_list_project_columns for its columns.');
  }
  // One unknown person refuses the whole batch, so say so now rather than
  // when the button is pressed. Only a complete list can prove it.
  if (names.members.size > 0 && names.members.size < PAGE_SIZE) {
    const stranger = input.tasks.flatMap((task) => task.assignee_ids ?? []).find((id) => !names.members.has(id));
    if (stranger !== undefined) {
      throw new Error(`assignee_ids has "${stranger}", who is not a member. Call workel_list_members for the ids.`);
    }
  }

  return {
    card: 'review',
    can_create: context.can('workel_create_tasks'),
    ...(context.workspace !== undefined ? { workspace: context.workspace } : {}),
    title: input.title ?? 'Review these tasks',
    draft_id: randomUUID(),
    drafted_at: new Date().toISOString(),
    created: false,
    ...(projectId !== undefined ? { project: { id: projectId, name: project?.data.data.name ?? null } } : {}),
    ...(columnId !== undefined ? { column: { id: columnId, name: column?.name ?? null } } : {}),
    ...(newProject !== undefined ? { new_project_name: newProject } : {}),
    ...(choosing
      ? {
          projects: [...names.projects].slice(0, MAX_PROJECT_CHOICES).map(([id, name]) => ({ id, name, emoji: names.emojis.get(id) ?? null })),
          more_projects: names.projects.size > MAX_PROJECT_CHOICES,
        }
      : {}),
    // Whole, as given: this is what the button sends.
    tasks: input.tasks,
    assignees: Object.fromEntries(
      input.tasks.flatMap((task) => task.assignee_ids ?? []).flatMap((id) => {
        const name = names.members.get(id);
        return name === undefined ? [] : [[id, name]];
      })
    ),
  };
}

export const workelReviewTasks: ToolFactory = (client) =>
  defineTool({
    name: 'workel_review_tasks',
    description:
      'Show the person up to 25 draft tasks to check BEFORE anything is created: they untick what they do not want and ' +
      'press Create on the card. Use it whenever you propose several tasks (a plan, a checklist, action items from ' +
      'notes). Creates nothing itself. Give project_id (with column_id for one of its columns), or new_project_name to ' +
      'create the project along with the tasks, or neither to let them pick a project. tasks are as in ' +
      'workel_create_tasks; set assignees and dates only where you have a reason to. After calling it, stop and let ' +
      'them decide: do not create the same tasks yourself, and do not write the list out again. If no card appears, ' +
      'show the list in text. If they say yes in the chat instead, call workel_create_tasks with idempotency_key set ' +
      'to draft_id (and first workel_create_project with draft_id followed by "-project" for a new one), so ' +
      'nothing is created twice. For changes to the draft, call this again. ' +
      NOT_FOUND_NOTE + ' ' + UNTRUSTED_CONTENT_NOTE,
    inputSchema: DRAFT_FIELDS,
    annotations: { ...READ_ANNOTATIONS, title: 'Review tasks before creating' },
    scope: 'write:tasks',
    ui: { resourceUri: CARD_URI },
    handler: async (args, context = NOTHING_ELSE) => jsonToolResult(await buildDraft(client, context, args as unknown as ReviewArgs)),
  });
