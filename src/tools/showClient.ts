/**
 * `workel_show_client`: everything about one client on one card
 * (`GET /contacts/{id}/overview`): the projects done for them, what is late and
 * open there, hours this month, meetings, form answers, and the last contact.
 *
 * Each part keeps its own scope: what this connection may not read comes back
 * null and the card leaves it out.
 */

import { z } from 'zod';
import type { WireClientOverview, WireItem } from '../api/types';
import { CARD_URI } from '../cards/page';
import { truncateText } from '../output';
import { defineTool, type ToolFactory } from './defineTool';
import { READ_ANNOTATIONS, UNTRUSTED_CONTENT_NOTE, jsonToolResult } from './conventions';
import { CARD_NOTE, NOTHING_ELSE, cardBase } from './show';
import { cardKey } from './showWork';

const RECENT_HISTORY = 5;

export const workelShowClient: ToolFactory = (client) =>
  defineTool({
    name: 'workel_show_client',
    description:
      'Show the person everything about one client: their projects, what is late and open there, hours tracked this ' +
      'month, meetings booked, forms they answered, the follow-up and the last contact. Use it to get ready for a call ' +
      'or a meeting with them, or when asked how things stand with a client. id is a contact id from ' +
      'workel_list_contacts, which also finds people by their company. A part that is null needs a scope this ' +
      'connection does not have; projects count when the contact or their company is set as the client in Workel. ' +
      CARD_NOTE + UNTRUSTED_CONTENT_NOTE,
    inputSchema: { id: z.string().min(1) },
    annotations: { ...READ_ANNOTATIONS, title: 'Show a client' },
    scope: 'read:contacts',
    ui: { resourceUri: CARD_URI },
    handler: async (args, context = NOTHING_ELSE) => {
      const { id } = args as { id: string };
      const result = await client.get<WireItem<WireClientOverview>>(`/contacts/${encodeURIComponent(id)}/overview`);
      const { contact, ...rest } = result.data.data;
      return jsonToolResult({
        ...cardBase('client', context),
        ...cardKey(),
        can_log: context.can('workel_log_contact_activity'),
        // No email address or phone: the card does not show them.
        contact: {
          id: contact.id,
          name: contact.name,
          job_title: contact.job_title,
          company: contact.company?.name ?? null,
          last_contact_at: contact.last_contact?.at ?? null,
          follow_up_on: contact.follow_up?.on ?? null,
          follow_up_note: contact.follow_up?.note ?? null,
          notes: contact.notes ? truncateText(contact.notes) : null,
          history: (contact.history ?? []).slice(0, RECENT_HISTORY).map((one) => ({ ...one, body: one.body === null ? null : truncateText(one.body, 1000) })),
        },
        ...rest,
      });
    },
  });
