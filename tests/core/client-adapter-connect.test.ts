import { describe, expect, it, vi } from 'vitest';
import type { TelegramClient } from '@mtcute/core/client.js';
import { MtcuteClientAdapter } from '../../src/engine/client-adapter';

describe('MtcuteClientAdapter.connect', () => {
  it('populates self storage, starts the updates loop, and calls notifyLoggedIn in exact order', async () => {
    const order: string[] = [];
    const rawUser = {
      _: 'user',
      id: 866874030,
      firstName: 'Zaidu',
      username: 'SaudagarAli',
      bot: false,
      premium: true,
      verified: false,
    };

    const fakeRaw = {
      onConnectionState: { add: vi.fn(), remove: vi.fn() },
      onNewMessage: { add: vi.fn(), remove: vi.fn() },
      onEditMessage: { add: vi.fn(), remove: vi.fn() },
      onDeleteMessage: { add: vi.fn(), remove: vi.fn() },
      onError: { add: vi.fn(), remove: vi.fn() },
      storage: {
        self: {
          getCached: vi.fn(() => null),
          storeFrom: vi.fn(async () => {
            order.push('storage.self.storeFrom');
          }),
        },
      },
      connect: vi.fn(async () => {
        order.push('connect');
      }),
      getMe: vi.fn(async () => {
        order.push('getMe');
        return {
          id: 866874030,
          firstName: 'Zaidu',
          lastName: null,
          displayName: 'Zaidu',
          username: 'SaudagarAli',
          phoneNumber: null,
          isBot: false,
          isPremium: true,
          isVerified: false,
          photo: null,
          raw: rawUser,
        };
      }),
      getPrimaryDcId: vi.fn(async () => 2),
      startUpdatesLoop: vi.fn(async () => {
        order.push('startUpdatesLoop');
      }),
      notifyLoggedIn: vi.fn(async () => {
        order.push('notifyLoggedIn');
        return rawUser;
      }),
    };

    const adapter = new MtcuteClientAdapter(fakeRaw as unknown as TelegramClient);
    await adapter.connect();

    expect(order).toEqual([
      'connect',
      'getMe',
      'storage.self.storeFrom',
      'startUpdatesLoop',
      'notifyLoggedIn',
    ]);
    expect(adapter.isConnected).toBe(true);
    expect(adapter.selfId).toBe(866874030);
    expect(fakeRaw.storage.self.storeFrom).toHaveBeenCalledWith(rawUser);
    expect(fakeRaw.startUpdatesLoop).toHaveBeenCalledTimes(1);
    expect(fakeRaw.notifyLoggedIn).toHaveBeenCalledWith(rawUser);
  });
});
