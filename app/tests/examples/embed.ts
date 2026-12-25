// The example in docs/embedding.md. It is type-checked with the app (`gjsify foreach -A check`) so the
// guide cannot drift from the signatures; it is not run. Keep the two in step.
import type Adw from '@girs/adw-1';

import type { McpServer } from '@lotsman/core';
import { EmbeddedChat } from '@lotsman/widget';

export function embedChat(window: Adw.ApplicationWindow, dir: string): EmbeddedChat {
  const mcpServers: McpServer[] = [
    { name: 'my-tools', command: '/usr/bin/my-mcp-server', args: [], env: [] },
  ];

  const chat = new EmbeddedChat({
    // A folder of your app's own, only for this: conversations, a downloaded agent, the last choice.
    dir,
    // All an agent can use. The person is asked about each call, except of the tools named here.
    mcpServers,
    limits: { unasked: [{ kind: 'read' }] },
    // May only narrow: 'decline' refuses without asking, 'ask' asks the person.
    gate: (question) => (question.view.kind === 'delete' ? 'decline' : 'ask'),
    onNotice: (message) => console.log(`agent: ${message}`),
  });
  window.set_content(chat);

  // Hold the window until the agent's process is gone, then close for real.
  window.connect('close-request', () => {
    void chat.shutdown().finally(() => window.destroy());
    return true;
  });
  return chat;
}
