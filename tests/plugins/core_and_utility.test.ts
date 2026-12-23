import { describe, expect, it, vi } from 'vitest';
import { alivePlugin } from '../../src/plugins/core/alive';
import { pingPlugin } from '../../src/plugins/core/ping';
import { reloadPlugin } from '../../src/plugins/core/reload';
import { demoPlugin } from '../../src/plugins/utility/demo';
import { idPlugin } from '../../src/plugins/utility/id';
import { infoPlugin } from '../../src/plugins/utility/info';
import { jsonPlugin } from '../../src/plugins/utility/json';
import { isValidFirstName, namePlugin } from '../../src/plugins/utility/name';
import { isFinalSangmataText, quotaResetMessage } from '../../src/plugins/utility/sangmata';
import { savePlugin } from '../../src/plugins/utility/save';
import { parseDelay, resolveSpamArgs, spamPlugin, stopAllSpams } from '../../src/plugins/utility/spam';
import { fakeMessage, mockContext, parsedOptions } from './helpers/mock';

describe('core plugins (alive, ping, reload)', () => {
  it('alive renders boxed NekoUB status card via ctx.respond', async () => {
    const m = mockContext({ trigger: 'alive' });
    (m.engine as Record<string, unknown>).getSnapshot = () => ({
      uptimeMs: 90_061_000,
      startedAt: Date.now() - 90_061_000,
      loadedPluginCount: 21,
    });
    await alivePlugin.commands[0].handler(m.ctx);
    expect(m.responses[0]).toContain("Nya~ I'm alive and ready!");
    expect(m.responses[0]).toContain('1d 1h 1m 1s');
    expect(m.responses[0]).toContain('21');
  });

  it('ping edits reply message cleanly for delegated share users', async () => {
    const m = mockContext({ trigger: 'ping', actorIsOwner: false, accessRoute: 'share' });
    await pingPlugin.commands[0].handler(m.ctx);
    expect(m.raw.respond).toHaveBeenCalledWith('🏓 Pong!', { parseMode: 'html' });
    expect(m.client.editMessage).toHaveBeenCalledOnce();
    expect(String(m.client.editMessage.mock.calls[0][0].text)).toContain('Latency:');
  });

  it('reload reloads settings + plugins and reports previous/current counts', async () => {
    const m = mockContext({ trigger: 'reload' });
    const loadSettings = vi.fn(async () => m.raw.config);
    m.engine.stores = { settings: { load: loadSettings } };
    (m.engine as Record<string, unknown>).reloadPlugins = vi.fn(async () => ({
      previous: 20,
      current: 21,
    }));
    await reloadPlugin.commands[0].handler(m.ctx);
    expect(loadSettings).toHaveBeenCalledOnce();
    const editText = String(m.client.editMessage.mock.calls.at(-1)?.[0]?.text);
    expect(editText).toContain('Previous: <code>20</code>');
    expect(editText).toContain('Current: <code>21</code>');
    reloadPlugin.onDisable?.();
  });
});

describe('utility plugins (id, info, json, name, sangmata, save, spam, demo)', () => {
  it('id shows chat, user, media, and message IDs', async () => {
    const reply = fakeMessage({
      id: 55,
      senderId: 42,
      senderFirstName: 'Ada',
      senderUsername: 'ada',
      media: { type: 'photo', fileId: 'F123', uniqueFileId: 'U999' },
    });
    const m = mockContext({ trigger: 'id', reply });
    await idPlugin.commands[0].handler(m.ctx);
    expect(m.responses[0]).toContain('Chat ID:</b> <code>-1001234567890</code>');
    expect(m.responses[0]).toContain('User ID:</b> <code>42</code>');
    expect(m.responses[0]).toContain('Photo:</b>');
    expect(m.responses[0]).toContain('F123');
    expect(m.responses[0]).toContain('Message ID:</b> <code>55</code>');
  });

  it('info formats replied user without phone numbers', async () => {
    const reply = fakeMessage({ id: 77, senderId: 42, senderFirstName: 'Ada' });
    const m = mockContext({ trigger: 'info', reply });
    m.client.getUsers.mockResolvedValue([
      {
        type: 'user',
        id: 42,
        firstName: 'Ada',
        lastName: 'Lovelace',
        username: 'ada',
        isBot: false,
        isVerified: true,
        isPremium: true,
        dcId: 2,
        phoneNumber: '+15551234567',
      } as never,
    ]);
    await infoPlugin.commands[0].handler(m.ctx);
    expect(m.responses[0]).toContain('Ada Lovelace');
    expect(m.responses[0]).toContain('Verified:</b> ✅');
    expect(m.responses[0]).toContain('Premium:</b> ⭐');
    expect(m.responses[0]).not.toContain('5551234567');
  });

  it('json uploads a UTF-8 JSON document for the replied message', async () => {
    const reply = fakeMessage({ id: 88, text: 'hello json' });
    const m = mockContext({ trigger: 'json', reply });
    (m.client as Record<string, unknown>).sendDocument = vi.fn(async () => reply);
    await jsonPlugin.commands[0].handler(m.ctx);
    const call = ((m.client as Record<string, unknown>).sendDocument as ReturnType<typeof vi.fn>)
      .mock.calls[0];
    expect(call[1].fileName).toBe('message_-1001234567890_88.json');
    expect(new TextDecoder().decode(call[1].file)).toContain('hello json');
  });

  it('name validates Unicode names and backs up/restores/clears permanent profile name', async () => {
    expect(isValidFirstName('Zaidu 🛸')).toBe(true);
    expect(isValidFirstName('Line1\nLine2')).toBe(false);
    expect(isValidFirstName('   ')).toBe(false);
    expect(isValidFirstName('a'.repeat(65))).toBe(false);

    let saved: { userId: number; firstName: string; lastName: string | null } | null = null;
    const accessStore = {
      getSavedProfileName: vi.fn(async () => saved),
      saveProfileNameIfAbsent: vi.fn(async (userId: number, firstName: string, lastName: string | null) => {
        if (saved) return false;
        saved = { userId, firstName, lastName };
        return true;
      }),
      deleteSavedProfileName: vi.fn(async () => {
        const had = saved !== null;
        saved = null;
        return had;
      }),
    };

    const tempCtx = mockContext({ trigger: 'name', argsText: 'TempNeko' });
    tempCtx.engine.stores = { access: accessStore };
    await namePlugin.commands[0].handler(tempCtx.ctx);
    expect(saved?.firstName).toBe('Owner');
    expect(tempCtx.client.updateProfile).toHaveBeenCalledWith({ firstName: 'TempNeko' });
    expect(tempCtx.raw.react).toHaveBeenCalledWith('👍');

    const restoreCtx = mockContext({ trigger: 'name', argsText: '' });
    restoreCtx.engine.stores = { access: accessStore };
    await namePlugin.commands[0].handler(restoreCtx.ctx);
    expect(restoreCtx.client.updateProfile).toHaveBeenCalledWith({ firstName: 'Owner', lastName: '' });
    expect(restoreCtx.responses[0]).toContain('Restored name: <code>Owner</code>');
    expect(saved).not.toBeNull();

    const permCtx = mockContext({ trigger: 'name', argsText: '-p PermNeko' });
    permCtx.engine.stores = { access: accessStore };
    await namePlugin.commands[0].handler(permCtx.ctx);
    expect(saved).toBeNull();
  });

  it('sangmata helpers recognize final markers and quota exhaustion', () => {
    expect(isFinalSangmataText('Name History:\n1. Alice')).toBe(true);
    expect(isFinalSangmataText('Processing...')).toBe(false);
    const msg = quotaResetMessage('You have used up your quota for today');
    expect(msg).toContain('<tg-time unix=');
  });

  it('save falls back to copyMessage when forwardMessages fails', async () => {
    const reply = fakeMessage({ id: 99, text: 'secret' });
    const m = mockContext({ trigger: 'save', reply });
    m.client.forwardMessages.mockRejectedValue(new Error('CHAT_FORWARDS_RESTRICTED'));
    await savePlugin.commands[0].handler(m.ctx);
    expect(m.client.copyMessage).toHaveBeenCalledOnce();
    expect(m.responses[0]).toContain('(copied)');
    savePlugin.onDisable?.();
  });

  it('spam parses delays/options and cleans up on onDisable', () => {
    expect(parseDelay('10s')).toBe(10);
    expect(parseDelay('2m')).toBe(120);
    expect(parseDelay('1.5h')).toBe(5400);
    expect(parseDelay('bad')).toBeNull();

    const opts = parsedOptions('3 hi there', { delay: '2s', delete: true });
    (opts as { positional: string[] }).positional = ['3', 'hi', 'there'];
    const resolved = resolveSpamArgs(opts, 0.5);
    expect(resolved).toEqual({
      count: 3,
      delaySeconds: 2,
      deleteAfterMs: 2500,
      replyMode: false,
      ignoreLimit: false,
      messageText: 'hi there',
    });
    expect(stopAllSpams()).toBe(0);
    expect(spamPlugin.onDisable).toBeTypeOf('function');
  });

  it('demo plugin is disabled by default and greets with --name', async () => {
    expect(demoPlugin.defaultEnabled).toBe(false);
    const m = mockContext({
      trigger: 'hello',
      options: parsedOptions('--name Ada', { name: 'Ada' }),
    });
    await demoPlugin.commands[0].handler(m.ctx);
    expect(m.responses[0]).toBe('Hello, Ada!');
  });
});
