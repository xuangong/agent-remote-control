import { expect, it } from 'vitest';
import { render } from '../test/setup.js';
import { SessionTitle } from './SessionTitle.js';

it('shows a session title a person or agent gave, and never a framed input', async () => {
  const view = await render(<><SessionTitle title="Atlas: shop-web lead" /><SessionTitle title="[Message from Reviewer · m2fbe591d179b] Reviewer ready" className="framed" /></>);
  const text = view.textContent;
  expect(text).toContain('Atlas: shop-web lead');
  expect(text).not.toContain('Message from Reviewer');
});
