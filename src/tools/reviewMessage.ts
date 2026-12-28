/**
 * `workel_review_message`: a message to a project chat or to one teammate as a
 * card, for the person to edit before anyone sees it. Pressing Send calls
 * `workel_post_chat_message` or `workel_send_direct_message`.
 * The page is `../cards/page.ts`.
 *
 * This call only reads; it sits with the write tools for the reason
 * `workel_review_tasks` does. A message cannot be unsent from here, so sending
 * it twice is prevented the same way: one idempotency key per draft
 * (`draft_id`), and no button once the API may have forgotten it (`drafted_at`).
 */

import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { WorkelApiClient } from '../api/client';
import type { WireChat, WireCursorPage, WireMember } from '../api/types';
import { CARD_URI } from '../cards/page';
import { defineTool, type ToolContext, type ToolFactory } from './defineTool';
import { READ_ANNOTATIONS, UNTRUSTED_CONTENT_NOTE, jsonToolResult } from './conventions';
import { MAX_PAGES, NOTHING_ELSE, PAGE_SIZE, readNames } from './show';
import { MAX_MESSAGE_CHARS } from './workel_chat';

/** The one member this id names. An id from anywhere else must not reach a Send button. */
async function readMember(client: WorkelApiClient, context: ToolContext, id: string): Promise<WireMember> {
  if (!context.can('workel_list_members')) {
    throw new Error('Finding the person needs the "read:members" scope, which this connection does not have.');
  }
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await client.get<WireCursorPage<WireMember>>('/members', { limit: PAGE_SIZE, cursor });
    const found = result.data.data.find((member) => member.id === id);
    if (found !== undefined) return found;
    if (result.data.meta.next_cursor === null) break;
    cursor = result.data.meta.next_cursor;
  }
  throw new Error('That person is not a member of this workspace. Call workel_list_members for the ids.');
}

export const workelReviewMessage: ToolFactory = (client) =>
  defineTool({
    name: 'workel_review_message',
    description:
      'Show the person a message to a project chat, or a direct message to one teammate, to check and edit BEFORE it is sent; they press Send on the card. Use ' +
      'it whenever you write a chat message for them. Sends nothing itself. Give project_id or chat_id, or neither to ' +
      'let them pick the chat; for a direct message give user_id (a member id) instead. Plain text only. After calling it, stop and let them decide: do not post the message ' +
      'yourself, and do not write it out again. If no card appears, show the text and ask. If they say yes in the chat ' +
      'instead, call workel_post_chat_message (or workel_send_direct_message) with idempotency_key set to draft_id, so it is not sent twice. For a ' +
      'different message, call this again. ' +
      UNTRUSTED_CONTENT_NOTE,
    inputSchema: {
      text: z.string().trim().min(1).max(MAX_MESSAGE_CHARS),
      project_id: z.string().min(1).optional(),
      chat_id: z.string().min(1).optional(),
      user_id: z.string().min(1).optional(),
    },
    annotations: { ...READ_ANNOTATIONS, title: 'Review message before sending' },
    // Finding the chat needs read:chat, checked in the handler.
    scope: 'write:chat',
    ui: { resourceUri: CARD_URI },
    handler: async (args, context = NOTHING_ELSE) => {
      const { text, project_id: projectId, chat_id: chatId, user_id: userId } = args as {
        text: string;
        project_id?: string;
        chat_id?: string;
        user_id?: string;
      };
      const draft = (sendTool: string): Record<string, unknown> => ({
        card: 'message',
        can_send: context.can(sendTool),
        ...(context.workspace !== undefined ? { workspace: context.workspace } : {}),
        draft_id: randomUUID(),
        drafted_at: new Date().toISOString(),
        sent: false,
        text,
      });
      if (userId !== undefined) {
        if (projectId !== undefined || chatId !== undefined) {
          throw new Error('Give user_id for a direct message, or project_id or chat_id for a project chat, not both.');
        }
        const person = await readMember(client, context, userId);
        return jsonToolResult({ ...draft('workel_send_direct_message'), person: { id: person.id, name: person.name }, chats: [] });
      }
      if (!context.can('workel_list_chats')) {
        throw new Error('Finding the chat needs the "read:chat" scope, which this connection does not have.');
      }
      const [chats, names] = await Promise.all([
        client.get<WireCursorPage<WireChat>>('/chats', { limit: PAGE_SIZE, project_id: projectId }),
        readNames(client, context, { projects: true }),
      ]);
      const all = chats.data.data;
      if (all.length === 0) {
        throw new Error('There is no project chat to send to' + (projectId === undefined ? '.' : ' in that project, or the person is not in it.'));
      }
      const chosen = chatId === undefined ? (projectId === undefined ? undefined : all[0]) : all.find((chat) => chat.id === chatId);
      if (chatId !== undefined && chosen === undefined) {
        throw new Error('That chat is not one this connection can post to. Call workel_list_chats for the ids.');
      }
      const shape = (chat: WireChat) => ({
        id: chat.id,
        name: chat.name ?? names.projects.get(chat.project_id) ?? 'Project chat',
        emoji: names.emojis.get(chat.project_id) ?? null,
      });
      return jsonToolResult({
        ...draft('workel_post_chat_message'),
        ...(chosen !== undefined ? { chat: shape(chosen) } : {}),
        // Always a choice: the wrong chat is the mistake that cannot be taken back.
        chats: (chatId === undefined && projectId !== undefined ? [] : all).map(shape).sort((a, b) => a.name.localeCompare(b.name)),
      });
    },
  });
