import type { WorkelApiClient } from '../api/client';
import { READ_TOOLS } from '../tools';
import { WRITE_TOOLS } from '../tools/registration';
import { CARD_PAGE, CARD_URI } from './page';

const script = /<script>([\s\S]*)<\/script>/.exec(CARD_PAGE)?.[1] ?? '';

describe('the card page', () => {
  it('is a complete document whose script parses', () => {
    expect(CARD_PAGE.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(script.length).toBeGreaterThan(1000);
    expect(() => new Function(script)).not.toThrow();
  });

  it('loads nothing and calls nothing over the network, so it needs no CSP origins', () => {
    const withoutNamespace = CARD_PAGE.split('http://www.w3.org/2000/svg').join('');
    expect(withoutNamespace).not.toMatch(/\b(src|href)=|@import|url\((?!#)|https?:\/\/[a-z]/i);
    expect(script).not.toMatch(/\bfetch\(|XMLHttpRequest|WebSocket|sendBeacon|\bimport\(/);
  });

  // Titles and names are typed by people, some of them outside the workspace.
  it('never writes workspace text as markup', () => {
    expect(script).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/);
  });

  it('calls the card tools to refresh, and changes data only through the tools its buttons name', () => {
    const tools = [...new Set(script.match(/workel_[a-z_]+/g))].sort();
    expect(tools.filter((tool) => !tool.startsWith('workel_show_'))).toEqual([
      'workel_add_sheet_rows', 'workel_create_automation', 'workel_create_doc', 'workel_create_project', 'workel_create_tasks',
      'workel_draft_mail_reply', 'workel_get_sheet', 'workel_get_task', 'workel_log_contact_activity', 'workel_log_time',
      'workel_post_chat_message', 'workel_send_direct_message', 'workel_undo_changes', 'workel_update_contact', 'workel_update_task',
    ]);
    const known = [...READ_TOOLS, ...WRITE_TOOLS].map((factory) => factory({} as WorkelApiClient).name);
    expect(tools.filter((tool) => !known.includes(tool))).toEqual([]);
  });

  it.each([['claude.ai', 'Claude'], ['ChatGPT', 'ChatGPT'], ['Grok', 'Grok'], ['Something else', 'AI']])('calls the app %s %s', (host, name) => {
    const body = /function appName\(\) \{([\s\S]*?)\n {2}\}/.exec(script)?.[1] ?? '';
    expect(new Function('host', body)(host)).toBe(name);
  });

  it('has an address that follows its content', () => {
    expect(CARD_URI).toMatch(/^ui:\/\/workel\/cards\/[0-9a-f]{12}$/);
  });
});
