/**
 * Project chat: `GET /chats`, `GET /chats/{id}/messages` (`read:chat`) and
 * `POST /chats/{id}/messages` (`write:chat`).
 *
 * The API offers a visible project's own chat, and only when the person the
 * connection acts as is in it. Direct messages, private groups and the
 * workspace's team chat are never returned: they are conversations between
 * people. That is said in the descriptions so a model does not go looking
 * for a DM and conclude the tool is broken.
 *
 * A posted message is a real message FROM that person: everyone in the chat
 * is notified and sees their name on it. The post tool's description makes
 * the model show the words and get a yes first, and the tool is annotated
 * so a client that honours annotations asks too. Plain text only: the API
 * takes no mentions, files, replies or threads.
 */

import { z } from 'zod';
import type { WireChat, WireChatMessage, WireCursorPage, WireItem } from '../api/types';
import { listEnvelope, truncateText } from '../output';
import { defineTool, type ToolFactory, type ToolResult } from './defineTool';
import {
  READ_ANNOTATIONS,
  UNTRUSTED_CONTENT_NOTE,
  jsonToolResult,
  limitSchema,
  PAGINATION_NOTE,
  IDEMPOTENCY_NOTE,
  isoDateOrDateTimeSchema,
} from './conventions';

/** The API's own limit on one message. */
export const MAX_MESSAGE_CHARS = 4000;

const CHATS_NOTE =
  'Only project chats that the person this connection acts as is in: direct messages, private ' +
  'groups and the team chat are never available here.';

const LIST_CHATS_DESCRIPTION =
  'List project chats. Each has an id, the project_id it belongs to and a name (usually the ' +
  'project\'s). Narrow by project_id to find one project\'s chat. ' +
  CHATS_NOTE + ' ' +
  PAGINATION_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

const LIST_MESSAGES_DESCRIPTION =
  'Read a project chat, NEWEST FIRST: each message has its author (id and name), text (a ' +
  'mention reads as @Name), the names of attached files, and created_at. Narrow with since ' +
  '(at or after) and until (before); each is a date (midnight UTC) or a date-time. To catch up ' +
  'on a day, pass since and page with next_cursor until it is null. Deleted messages and ' +
  'replies that stayed inside a thread are not included. ' +
  CHATS_NOTE + ' ' +
  PAGINATION_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

const POST_DESCRIPTION =
  'Post a message to a project chat. It is sent AS the person this connection acts as: ' +
  'everyone in the chat is notified and sees their name on it, and it cannot be unsent from ' +
  'here. Show the person the exact text and get a clear yes before calling this, unless they ' +
  'dictated the message themselves. Plain text only, at most 4000 characters: an @name in the ' +
  'text is just text and notifies nobody, and there are no files, replies or threads. ' +
  CHATS_NOTE + ' ' +
  IDEMPOTENCY_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

function shapeMessage(message: WireChatMessage): WireChatMessage {
  return { ...message, text: truncateText(message.text) };
}

function rejection(text: string): ToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

export const workelListChats: ToolFactory = (client) =>
  defineTool({
    name: 'workel_list_chats',
    description: LIST_CHATS_DESCRIPTION,
    inputSchema: {
      limit: limitSchema,
      cursor: z.string().optional(),
      project_id: z.string().optional(),
    },
    annotations: { ...READ_ANNOTATIONS, title: 'List project chats' },
    scope: 'read:chat',
    handler: async (args) => {
      const { limit, cursor, project_id } = args as { limit: number; cursor?: string; project_id?: string };
      const result = await client.get<WireCursorPage<WireChat>>('/chats', { limit, cursor, project_id });
      return jsonToolResult(listEnvelope(result.data.data, result.data.meta.next_cursor));
    },
  });

export const workelListChatMessages: ToolFactory = (client) =>
  defineTool({
    name: 'workel_list_chat_messages',
    description: LIST_MESSAGES_DESCRIPTION,
    inputSchema: {
      chat_id: z.string().min(1),
      limit: limitSchema,
      cursor: z.string().optional(),
      since: isoDateOrDateTimeSchema.optional(),
      until: isoDateOrDateTimeSchema.optional(),
    },
    annotations: { ...READ_ANNOTATIONS, title: 'Read project chat' },
    scope: 'read:chat',
    handler: async (args) => {
      const { chat_id, limit, cursor, since, until } = args as {
        chat_id: string;
        limit: number;
        cursor?: string;
        since?: string;
        until?: string;
      };
      const result = await client.get<WireCursorPage<WireChatMessage>>(
        `/chats/${encodeURIComponent(chat_id)}/messages`,
        { limit, cursor, since, until }
      );
      return jsonToolResult(listEnvelope(result.data.data.map(shapeMessage), result.data.meta.next_cursor));
    },
  });

export const workelPostChatMessage: ToolFactory = (client) =>
  defineTool({
    name: 'workel_post_chat_message',
    description: POST_DESCRIPTION,
    inputSchema: {
      chat_id: z.string().min(1),
      text: z.string().min(1).max(MAX_MESSAGE_CHARS),
      idempotency_key: z.string().optional(),
    },
    annotations: {
      title: 'Post chat message',
      readOnlyHint: false,
      // Not destructive in the data sense, but it speaks to other people in
      // someone's name and cannot be taken back from here: a client that
      // honours annotations should ask first.
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
    scope: 'write:chat',
    handler: async (args) => {
      const { chat_id, text, idempotency_key } = args as { chat_id: string; text: string; idempotency_key?: string };
      if (text.trim() === '') {
        return rejection('text is empty. Give the words to post.');
      }

      const result = await client.post<WireItem<WireChatMessage>>(
        `/chats/${encodeURIComponent(chat_id)}/messages`,
        { text },
        { idempotencyKey: idempotency_key }
      );
      return jsonToolResult({ ...shapeMessage(result.data.data), replayed: result.replayed ?? false });
    },
  });
