/**
 * Group chats (`write:group_chats`): `GET /group-chats`, `POST /group-chats`
 * and `POST /group-chats/{id}/members`.
 *
 * Names and people only. No route returns what was said in one, so no tool
 * here can, and listing them is under the write scope because it exists to
 * find the group somebody should be added to.
 */

import { z } from 'zod';
import type { WireCursorPage, WireGroupChat, WireItem } from '../api/types';
import { listEnvelope } from '../output';
import { defineTool, type ToolFactory } from './defineTool';
import {
  IDEMPOTENCY_NOTE,
  PAGINATION_NOTE,
  READ_ANNOTATIONS,
  UNTRUSTED_CONTENT_NOTE,
  jsonToolResult,
  limitSchema,
} from './conventions';

const SCOPE = 'write:group_chats';

/** Other people are brought in, in this person's name, and nothing here takes them out again. */
const PEOPLE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false,
};

const LIST_DESCRIPTION =
  'List the group chats the person who owns this connection is in: id, name and members. What is said ' +
  'in them cannot be read. Project chats are in workel_list_chats; direct messages and the team chat ' +
  'are in neither. ' +
  PAGINATION_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

const CREATE_DESCRIPTION =
  'Start a group chat. The person who owns this connection is in it already; user_ids are the others, ' +
  'from workel_list_members. text, if given, is sent as its first message in their name. Show the name, ' +
  'the people and the message, and get a clear yes first. message_sent false means the group exists but ' +
  'the message was not sent: do not create it again. ' +
  IDEMPOTENCY_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

const ADD_DESCRIPTION =
  'Add people to a group chat the person who owns this connection is in. They will be able to read ' +
  'everything said in it before, and nobody can be removed from here, so name the chat and the people ' +
  'and get a clear yes first. Anyone already in it is left as they are. ' +
  UNTRUSTED_CONTENT_NOTE;

const userIds = z.array(z.string().min(1)).min(1).max(50);

export const workelListGroupChats: ToolFactory = (client) =>
  defineTool({
    name: 'workel_list_group_chats',
    description: LIST_DESCRIPTION,
    inputSchema: { limit: limitSchema, cursor: z.string().optional() },
    annotations: { ...READ_ANNOTATIONS, title: 'List group chats' },
    scope: SCOPE,
    handler: async (args) => {
      const { limit, cursor } = args as { limit: number; cursor?: string };
      const result = await client.get<WireCursorPage<WireGroupChat>>('/group-chats', { limit, cursor });
      return jsonToolResult(listEnvelope(result.data.data, result.data.meta.next_cursor));
    },
  });

export const workelCreateGroupChat: ToolFactory = (client) =>
  defineTool({
    name: 'workel_create_group_chat',
    description: CREATE_DESCRIPTION,
    inputSchema: {
      name: z.string().trim().min(1).max(255),
      user_ids: userIds,
      text: z.string().trim().min(1).max(4000).optional(),
      idempotency_key: z.string().optional(),
    },
    annotations: { ...PEOPLE_ANNOTATIONS, title: 'Start group chat' },
    scope: SCOPE,
    handler: async (args) => {
      const { idempotency_key, ...chat } = args as { idempotency_key?: string };
      const result = await client.post<WireItem<WireGroupChat> & { meta?: { message_sent?: boolean } }>(
        '/group-chats',
        chat,
        { idempotencyKey: idempotency_key }
      );
      return jsonToolResult({ ...result.data.data, ...result.data.meta, replayed: result.replayed ?? false });
    },
  });

export const workelAddGroupChatMembers: ToolFactory = (client) =>
  defineTool({
    name: 'workel_add_group_chat_members',
    description: ADD_DESCRIPTION,
    inputSchema: { id: z.string().min(1), user_ids: userIds },
    annotations: { ...PEOPLE_ANNOTATIONS, title: 'Add people to group chat' },
    scope: SCOPE,
    handler: async (args) => {
      const { id, user_ids } = args as { id: string; user_ids: string[] };
      const result = await client.post<WireItem<WireGroupChat>>(`/group-chats/${encodeURIComponent(id)}/members`, {
        user_ids,
      });
      return jsonToolResult(result.data.data);
    },
  });
