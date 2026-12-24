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

  it('changes data only through the update tool and the two the Create button needs', () => {
    const tools = new Set(script.match(/workel_[a-z_]+/g));
    expect([...tools].sort()).toEqual(['workel_create_project', 'workel_create_tasks', 'workel_show_board', 'workel_show_day', 'workel_show_tasks', 'workel_update_task']);
  });

  it('has an address that follows its content', () => {
    expect(CARD_URI).toMatch(/^ui:\/\/workel\/cards\/[0-9a-f]{12}$/);
  });
});
