import type { Plugin } from '../../engine/types';
import { escapeHtml } from '../core/helpers';

/**
 * Public reference plugin demonstrating typed commands, options, listeners,
 * and assistant bot callbacks. Disabled by default (`defaultEnabled: false`).
 */
export const demoPlugin: Plugin = {
  id: 'demo',
  displayName: 'Demo Plugin',
  category: 'Examples',
  description: 'Demonstrates typed managed handlers, options, and context helpers.',
  defaultEnabled: false,
  commands: [
    {
      trigger: 'hello',
      aliases: ['hi'],
      description: 'Send a greeting.',
      usage: '{cmd} [--name <name>]',
      examples: [
        { command: '{cmd}', description: 'Greet with the default name.' },
        { command: '{cmd} --name Ada', description: 'Greet a specific name.' },
      ],
      options: [
        {
          name: 'name',
          long: 'name',
          type: 'string',
          default: 'there',
          description: 'Name to greet.',
        },
      ],
      sudo: true,
      share: false,
      grantable: true,
      async handler(ctx) {
        const name = ctx.options.getString('name', 'there') ?? 'there';
        await ctx.respond(`Hello, ${escapeHtml(name)}!`, { parseMode: 'html' });
      },
    },
  ],
  messageListeners: [
    {
      id: 'demo:observe_messages',
      outgoing: true,
      handler() {
        // Demonstrates message observation without replying.
      },
    },
    {
      id: 'demo:observe_edits',
      edited: true,
      outgoing: true,
      handler() {
        // Demonstrates edited-message observation.
      },
    },
  ],
  botCallbacks: [
    {
      id: 'demo:callback',
      prefix: 'demo:',
      async handler(ctx) {
        if (ctx.data === 'demo:hello') {
          await ctx.botClient
            .call({
              _: 'messages.setBotCallbackAnswer',
              queryId: ctx.queryId,
              message: 'Hello from the demo plugin!',
              cacheTime: 0,
            })
            .catch(() => undefined);
        }
      },
    },
  ],
  botInlineQueries: [
    {
      id: 'demo:inline',
      prefix: 'demo:',
      handler() {
        // Example inline entry point; sends no result by default.
      },
    },
  ],
};
