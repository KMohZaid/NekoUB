import {
  Long,
  type Chat,
  type DeleteMessageUpdate,
  type Dialog,
  type FileDownloadLocation,
  type InputDocumentId,
  type InputMediaLike,
  type InputPeerLike,
  type InputReaction,
  type InputStickerSet,
  type InputStickerSetItem,
  type InputText,
  type Message,
  type Peer,
  type Sticker,
  type StickerSet,
  type UploadFileLike,
  type User,
  type tl,
} from '@mtcute/core';
import type { TelegramClient } from '@mtcute/core/client.js';
import { thtml } from '@mtcute/html-parser';
import { md } from '@mtcute/markdown-parser';
import type {
  BotCallbackQueryEvent,
  BotInlineQueryEvent,
  ConnectionState,
  EditMessageParams,
  NekoClient,
  ParseMode,
  RestrictedChatInfo,
  SendDocumentParams,
  SendMessageParams,
  SendVoiceParams,
  StickerSetInput,
  TelegramUserProfile,
} from './types';

function randomTlLong(): Long {
  const bytes = new Uint8Array(8);
  if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 8; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  const low = (bytes[0] | (bytes[1] << 8) | (bytes[2] << 16) | (bytes[3] << 24)) | 0;
  const high = (bytes[4] | (bytes[5] << 8) | (bytes[6] << 16) | (bytes[7] << 24)) | 0;
  return new Long(low, high, false);
}

/** Convert user-provided string + ParseMode into mtcute `InputText` (`TextWithEntities | string`). */
export function formatInputText(
  text: string | InputText,
  parseMode: ParseMode = 'html',
): InputText {
  if (typeof text !== 'string') return text;
  if (parseMode === 'disabled') return text;
  if (parseMode === 'html') {
    // Normalize Pyrogram `<blockquote expandable>` to mtcute's `<blockquote collapsible>`
    const normalized = text.replace(/<blockquote\s+expandable\s*>/gi, '<blockquote collapsible>');
    try {
      return thtml(normalized);
    } catch {
      return text;
    }
  }
  if (parseMode === 'markdown' || parseMode === 'default') {
    try {
      return md(text);
    } catch {
      return text;
    }
  }
  return text;
}

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function encodeBytesToBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;

    out += BASE64_CHARS[b0 >> 2];
    out += BASE64_CHARS[((b0 & 0x03) << 4) | (b1 >> 4)];
    out += has1 ? BASE64_CHARS[((b1 & 0x0f) << 2) | (b2 >> 6)] : '=';
    out += has2 ? BASE64_CHARS[b2 & 0x3f] : '=';
  }
  return out;
}

export function mapMtcuteUserToProfile(user: User, dcId: number): TelegramUserProfile {
  return {
    id: user.id,
    firstName: user.firstName ?? '',
    lastName: user.lastName ?? null,
    displayName: user.displayName || user.firstName || user.username || 'Telegram User',
    username: user.username ?? null,
    phoneNumber: user.phoneNumber ?? null,
    isBot: Boolean(user.isBot),
    isPremium: Boolean(user.isPremium),
    isVerified: Boolean(user.isVerified),
    dcId,
    hasPhoto: Boolean(user.photo),
  };
}

export interface FileWriterAdapter {
  writeBytes(destPath: string, bytes: Uint8Array): Promise<string>;
}

const defaultExpoFileWriter: FileWriterAdapter = {
  async writeBytes(destPath: string, bytes: Uint8Array): Promise<string> {
    const { File: ExpoFile } = await import('expo-file-system');
    const uri = destPath.startsWith('file://') ? destPath : `file://${destPath}`;
    const file = new ExpoFile(uri);
    file.write(bytes);
    return destPath;
  },
};

export interface MtcuteClientAdapterOptions {
  isBotClient?: boolean;
  fileWriter?: FileWriterAdapter;
}

/**
 * Platform-agnostic `NekoClient` implementation wrapping `@mtcute/core`'s `TelegramClient`.
 */
export class MtcuteClientAdapter implements NekoClient {
  private cachedProfile: TelegramUserProfile | null = null;
  private currentConnectionState: ConnectionState = 'offline';
  private connectedFlag = false;
  private readonly fileWriter: FileWriterAdapter;
  readonly isBotClient: boolean;

  constructor(
    readonly raw: TelegramClient,
    options: MtcuteClientAdapterOptions = {},
  ) {
    this.isBotClient = Boolean(options.isBotClient);
    this.fileWriter = options.fileWriter ?? defaultExpoFileWriter;

    this.raw.onConnectionState.add((state) => {
      this.currentConnectionState = state;
      this.connectedFlag = state === 'connected' || state === 'updating';
    });
  }

  get isConnected(): boolean {
    return this.connectedFlag;
  }

  get connectionState(): ConnectionState {
    return this.currentConnectionState;
  }

  get selfId(): number | null {
    return this.cachedProfile?.id ?? this.raw.storage.self.getCached()?.userId ?? null;
  }

  async connect(): Promise<void> {
    await this.raw.connect();
    this.connectedFlag = true;
    try {
      const [me, dcId] = await Promise.all([
        this.raw.getMe(),
        this.raw.getPrimaryDcId().catch(() => 2),
      ]);
      this.cachedProfile = mapMtcuteUserToProfile(me, dcId);

      // Populate storage.self BEFORE starting updates loop so updateShortMessage
      // immediately has `storage.self.getCached()`, then explicitly start UpdatesManager
      // (which fetches updates.getState + attaches onServerUpdate -> handleUpdate),
      // then notifyLoggedIn (updatesLoopActive is already true so no duplicate loop).
      if (me?.raw && typeof this.raw.storage?.self?.storeFrom === 'function') {
        await this.raw.storage.self.storeFrom(me.raw);
      }
      if (typeof this.raw.startUpdatesLoop === 'function') {
        await this.raw.startUpdatesLoop();
      }
      if (me?.raw && typeof this.raw.notifyLoggedIn === 'function') {
        await this.raw.notifyLoggedIn(me.raw);
      }
    } catch {
      // May not be authorized yet (e.g. during auth flow)
    }
  }

  async disconnect(): Promise<void> {
    this.connectedFlag = false;
    this.currentConnectionState = 'offline';
    await this.raw.disconnect();
  }

  async destroy(): Promise<void> {
    this.connectedFlag = false;
    this.currentConnectionState = 'offline';
    this.cachedProfile = null;
    await this.raw.destroy();
  }

  async logOut(): Promise<void> {
    this.cachedProfile = null;
    await this.raw.logOut();
  }

  async exportSession(): Promise<string> {
    return this.raw.exportSession();
  }

  async getMe(forceRefresh = false): Promise<TelegramUserProfile> {
    if (!forceRefresh && this.cachedProfile) {
      return this.cachedProfile;
    }
    const [me, dcId] = await Promise.all([
      this.raw.getMe(),
      this.raw.getPrimaryDcId().catch(() => 2),
    ]);
    this.cachedProfile = mapMtcuteUserToProfile(me, dcId);
    return this.cachedProfile;
  }

  async getMyProfilePhotoDataUri(): Promise<string | null> {
    try {
      const me = await this.raw.getMe();
      const photoLoc = me.photo?.small ?? me.photo?.big;
      if (!photoLoc) return null;
      const bytes = await this.raw.downloadAsBuffer(photoLoc);
      if (!bytes || bytes.length === 0) return null;
      return `data:image/jpeg;base64,${encodeBytesToBase64(bytes)}`;
    } catch {
      return null;
    }
  }

  async getJoinedRestrictedChats(chatIds: readonly number[]): Promise<RestrictedChatInfo[]> {
    if (!chatIds.length) return [];

    const remaining = new Set<number>(chatIds);
    const matched = new Map<number, Chat>();

    // Pass 1: fast lookup for peers already cached in SQLite peer storage
    for (const chatId of chatIds) {
      try {
        const chat = await this.raw.getChat(chatId);
        if (chat.isMember && !chat.isBanned) {
          matched.set(chatId, chat);
          remaining.delete(chatId);
        } else if (!chat.isMin) {
          remaining.delete(chatId);
        }
      } catch {
        // Peer accessHash not cached yet — fall through to Pass 2 dialog scan
      }
    }

    // Pass 2: scan active + archived dialogs to discover membership & cache access hashes
    if (remaining.size > 0) {
      try {
        for await (const dialog of this.raw.iterDialogs({
          archived: 'keep',
          chunkSize: 100,
          limit: 1500,
        })) {
          const peer = dialog.peer;
          if (peer.type !== 'chat') continue;
          if (!remaining.has(peer.id)) continue;
          if (peer.isMember && !peer.isBanned) {
            matched.set(peer.id, peer);
          }
          remaining.delete(peer.id);
          if (remaining.size === 0) break;
        }
      } catch {
        // Return whatever was resolved in Pass 1
      }
    }

    // Pass 3: enrich matched chats with title, username, and small profile photo data URI
    const results: RestrictedChatInfo[] = [];
    for (const chatId of chatIds) {
      const chat = matched.get(chatId);
      if (!chat) continue;

      let photoDataUri: string | null = null;
      try {
        const photoLoc = chat.photo?.small ?? chat.photo?.big;
        if (photoLoc) {
          const bytes = await this.raw.downloadAsBuffer(photoLoc);
          if (bytes && bytes.length > 0) {
            photoDataUri = `data:image/jpeg;base64,${encodeBytesToBase64(bytes)}`;
          }
        }
      } catch {
        photoDataUri = null;
      }

      const username =
        chat.username ??
        chat.usernames?.find((u) => u.active)?.username ??
        null;

      results.push({
        chatId: chat.id,
        title: chat.title || chat.displayName || String(chat.id),
        username,
        photoDataUri,
        chatType: chat.chatType,
      });
    }

    return results;
  }

  async getPrimaryDcId(): Promise<number> {
    return this.raw.getPrimaryDcId();
  }

  // --- Event subscriptions ---

  onNewMessage(listener: (msg: Message) => void): () => void {
    this.raw.onNewMessage.add(listener);
    return () => this.raw.onNewMessage.remove(listener);
  }

  onEditMessage(listener: (msg: Message) => void): () => void {
    this.raw.onEditMessage.add(listener);
    return () => this.raw.onEditMessage.remove(listener);
  }

  onDeleteMessage(listener: (upd: DeleteMessageUpdate) => void): () => void {
    this.raw.onDeleteMessage.add(listener);
    return () => this.raw.onDeleteMessage.remove(listener);
  }

  onInlineQuery(listener: (event: BotInlineQueryEvent) => void): () => void {
    const wrapped = (upd: {
      id: Long;
      user: { id: number };
      query: string;
      offset: string;
    }) => {
      listener({
        queryId: upd.id,
        userId: upd.user.id,
        query: upd.query,
        offset: upd.offset,
      });
    };
    this.raw.onInlineQuery.add(wrapped);
    return () => this.raw.onInlineQuery.remove(wrapped);
  }

  onCallbackQuery(listener: (event: BotCallbackQueryEvent) => void): () => void {
    const wrappedChat = (upd: {
      id: Long;
      user: { id: number };
      dataStr: string | null;
      chat: { id: number };
      messageId: number;
    }) => {
      listener({
        queryId: upd.id,
        userId: upd.user.id,
        data: upd.dataStr ?? '',
        chatId: upd.chat.id,
        messageId: upd.messageId,
      });
    };
    const wrappedInline = (upd: {
      id: Long;
      user: { id: number };
      dataStr: string | null;
      inlineMessageId: tl.TypeInputBotInlineMessageID;
    }) => {
      listener({
        queryId: upd.id,
        userId: upd.user.id,
        data: upd.dataStr ?? '',
        inlineMessageId: upd.inlineMessageId,
      });
    };
    this.raw.onCallbackQuery.add(wrappedChat);
    this.raw.onInlineCallbackQuery.add(wrappedInline);
    return () => {
      this.raw.onCallbackQuery.remove(wrappedChat);
      this.raw.onInlineCallbackQuery.remove(wrappedInline);
    };
  }

  onConnectionState(listener: (state: ConnectionState) => void): () => void {
    this.raw.onConnectionState.add(listener);
    return () => this.raw.onConnectionState.remove(listener);
  }

  onError(listener: (err: Error) => void): () => void {
    this.raw.onError.add(listener);
    return () => this.raw.onError.remove(listener);
  }

  // --- Messaging ---

  async sendText(
    chatId: InputPeerLike,
    text: string | InputText,
    params: SendMessageParams = {},
  ): Promise<Message> {
    return this.raw.sendText(chatId, formatInputText(text, params.parseMode), {
      replyTo: params.replyTo,
      threadId: params.threadId,
      disableWebPreview: params.disableWebPreview,
      silent: params.silent,
      schedule: params.schedule,
    });
  }

  async replyText(
    message: Message,
    text: string | InputText,
    params: Omit<SendMessageParams, 'replyTo'> = {},
  ): Promise<Message> {
    return this.sendText(message.chat.id, text, { ...params, replyTo: message });
  }

  async editMessage(params: EditMessageParams): Promise<Message> {
    const common = {
      text: params.text !== undefined ? formatInputText(params.text, params.parseMode) : undefined,
      media: params.media,
      disableWebPreview: params.disableWebPreview,
    };
    if (typeof params.message === 'number') {
      return this.raw.editMessage({
        chatId: params.chatId,
        message: params.message,
        ...common,
      });
    }
    return this.raw.editMessage({
      message: params.message,
      ...common,
    });
  }

  async deleteMessages(
    chatId: InputPeerLike,
    messageIds: number[],
    revoke = true,
  ): Promise<void> {
    if (messageIds.length === 0) return;
    await this.raw.deleteMessagesById(chatId, messageIds, { revoke });
  }

  async forwardMessages(
    fromChatId: InputPeerLike,
    toChatId: InputPeerLike,
    messageIds: number[],
  ): Promise<Message[]> {
    if (messageIds.length === 0) return [];
    return this.raw.forwardMessagesById({
      fromChatId,
      toChatId,
      messages: messageIds,
    });
  }

  async copyMessage(
    fromChatId: InputPeerLike,
    toChatId: InputPeerLike,
    message: Message,
    params: SendMessageParams = {},
  ): Promise<Message> {
    try {
      return await this.raw.sendCopy({
        toChatId,
        fromChatId,
        message,
        replyTo: params.replyTo,
        threadId: params.threadId,
        silent: params.silent,
      });
    } catch {
      // Fallback for restricted/no-forwards chats: re-send text or downloaded media
      if (message.media && 'location' in message.media) {
        const bytes = await this.downloadAsBuffer(message.media as FileDownloadLocation);
        const caption = message.text ? formatInputText(message.text, 'disabled') : undefined;
        if (message.media.type === 'photo') {
          return this.raw.sendMedia(
            toChatId,
            { type: 'photo', file: bytes, caption },
            { replyTo: params.replyTo, silent: params.silent },
          );
        }
        if (message.media.type === 'sticker') {
          return this.raw.sendMedia(
            toChatId,
            { type: 'sticker', file: bytes },
            { replyTo: params.replyTo, silent: params.silent },
          );
        }
        return this.raw.sendMedia(
          toChatId,
          { type: 'document', file: bytes, caption },
          { replyTo: params.replyTo, silent: params.silent },
        );
      }
      return this.sendText(toChatId, message.text || '(empty message)', {
        ...params,
        parseMode: 'disabled',
      });
    }
  }

  async sendMedia(
    chatId: InputPeerLike,
    media: InputMediaLike | string,
    params: SendMessageParams & { caption?: string | InputText } = {},
  ): Promise<Message> {
    return this.raw.sendMedia(chatId, media, {
      replyTo: params.replyTo,
      threadId: params.threadId,
      silent: params.silent,
      schedule: params.schedule,
      caption:
        params.caption !== undefined
          ? formatInputText(params.caption, params.parseMode)
          : undefined,
    });
  }

  async sendVoice(chatId: InputPeerLike, params: SendVoiceParams): Promise<Message> {
    const waveform = params.waveform ? Array.from(params.waveform) : undefined;
    return this.raw.sendMedia(
      chatId,
      {
        type: 'voice',
        file: params.file,
        fileName: params.fileName ?? 'voice.ogg',
        duration: params.duration,
        waveform,
        caption:
          params.caption !== undefined
            ? formatInputText(params.caption, params.parseMode)
            : undefined,
      },
      {
        replyTo: params.replyTo,
        threadId: params.threadId,
        silent: params.silent,
        schedule: params.schedule,
      },
    );
  }

  async sendSticker(
    chatId: InputPeerLike,
    sticker: UploadFileLike | InputMediaLike | string,
    params: SendMessageParams = {},
  ): Promise<Message> {
    const media: InputMediaLike | string =
      typeof sticker === 'object' && sticker !== null && 'type' in sticker && 'file' in sticker
        ? (sticker as InputMediaLike)
        : typeof sticker === 'string' && !sticker.startsWith('file://') && !sticker.startsWith('/')
          ? sticker
          : { type: 'sticker', file: sticker as UploadFileLike };

    return this.raw.sendMedia(chatId, media, {
      replyTo: params.replyTo,
      threadId: params.threadId,
      silent: params.silent,
      schedule: params.schedule,
    });
  }

  async sendDocument(chatId: InputPeerLike, params: SendDocumentParams): Promise<Message> {
    return this.raw.sendMedia(
      chatId,
      {
        type: 'document',
        file: params.file,
        fileName: params.fileName,
        fileMime: params.fileMime,
        caption:
          params.caption !== undefined
            ? formatInputText(params.caption, params.parseMode)
            : undefined,
      },
      {
        replyTo: params.replyTo,
        threadId: params.threadId,
        silent: params.silent,
        schedule: params.schedule,
      },
    );
  }

  async sendChatAction(
    chatId: InputPeerLike,
    action: 'typing' | 'record_voice' | 'upload_document' | 'upload_photo' | 'upload_video' | 'cancel',
  ): Promise<void> {
    await this.raw.sendTyping(chatId, action);
  }

  async sendReaction(
    chatId: InputPeerLike,
    messageId: number,
    emoji: InputReaction | null,
    big = false,
  ): Promise<Message | null> {
    return this.raw.sendReaction({
      chatId,
      message: messageId,
      emoji,
      big,
    });
  }

  // --- History, Search & Entity Resolution ---

  async getMessages(chatId: InputPeerLike, messageIds: number[]): Promise<(Message | null)[]> {
    return this.raw.getMessages(chatId, messageIds);
  }

  async getReplyTo(message: Message): Promise<Message | null> {
    return this.raw.getReplyTo(message);
  }

  async getHistory(
    chatId: InputPeerLike,
    params: { limit?: number; offsetId?: number } = {},
  ): Promise<Message[]> {
    const res = await this.raw.getHistory(chatId, {
      limit: params.limit ?? 100,
      offset: params.offsetId ? { id: params.offsetId, date: 0 } : undefined,
    });
    return [...res];
  }

  async searchMessages(params: {
    chatId?: InputPeerLike;
    query?: string;
    fromUser?: InputPeerLike;
    limit?: number;
    offset?: number;
  }): Promise<{ messages: Message[]; total: number }> {
    const res = await this.raw.searchMessages({
      chatId: params.chatId,
      query: params.query,
      fromUser: params.fromUser,
      limit: params.limit,
      offset: params.offset,
    });
    return {
      messages: [...res],
      total: res.total,
    };
  }

  async getChat(peer: InputPeerLike): Promise<Chat> {
    return this.raw.getChat(peer);
  }

  async getUsers(peers: InputPeerLike[]): Promise<(User | null)[]> {
    return this.raw.getUsers(peers);
  }

  async getPeer(peer: InputPeerLike): Promise<Peer> {
    return this.raw.getPeer(peer);
  }

  async resolvePeer(peer: InputPeerLike): Promise<tl.TypeInputPeer> {
    return this.raw.resolvePeer(peer);
  }

  async getDialogs(params: { limit?: number; folderId?: 0 | 1 } = {}): Promise<Dialog[]> {
    const out: Dialog[] = [];
    const limit = params.limit ?? 100;
    for await (const dialog of this.raw.iterDialogs({
      limit,
      archived: params.folderId === 1 ? 'only' : params.folderId === 0 ? 'exclude' : 'keep',
    })) {
      out.push(dialog);
    }
    return out;
  }

  // --- Media Transfer ---

  async downloadAsBuffer(
    location: FileDownloadLocation,
    params?: { progressCallback?: (downloaded: number, total: number) => void; abortSignal?: AbortSignal },
  ): Promise<Uint8Array> {
    return this.raw.downloadAsBuffer(location, params);
  }

  async downloadToFile(
    location: FileDownloadLocation,
    destPath: string,
    params?: { progressCallback?: (downloaded: number, total: number) => void; abortSignal?: AbortSignal },
  ): Promise<string> {
    const chunks: Uint8Array[] = [];
    let totalLen = 0;
    for await (const chunk of this.raw.downloadAsIterable(location, params)) {
      chunks.push(chunk);
      totalLen += chunk.byteLength;
    }
    const merged = new Uint8Array(totalLen);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return this.fileWriter.writeBytes(destPath, merged);
  }

  async uploadFile(params: {
    file: UploadFileLike;
    fileName?: string;
    fileMime?: string;
    progressCallback?: (uploaded: number, total: number) => void;
    abortSignal?: AbortSignal;
  }): Promise<{ inputFile: tl.TypeInputFile; size: number; mime: string }> {
    return this.raw.uploadFile(params);
  }

  // --- Sticker Sets ---

  async getStickerSet(setId: InputStickerSet): Promise<StickerSet> {
    return this.raw.getStickerSet(setId);
  }

  async createStickerSet(params: StickerSetInput): Promise<StickerSet> {
    return this.raw.createStickerSet({
      owner: params.owner ?? 'self',
      title: params.title,
      shortName: params.shortName,
      type: params.type,
      adaptive: params.adaptive,
      stickers: params.stickers,
      thumb: params.thumb,
    });
  }

  async addStickerToSet(
    setId: InputStickerSet,
    sticker: InputStickerSetItem,
  ): Promise<StickerSet> {
    return this.raw.addStickerToSet(setId, sticker);
  }

  async deleteStickerFromSet(sticker: InputDocumentId): Promise<StickerSet> {
    return this.raw.deleteStickerFromSet(sticker);
  }

  async checkStickerShortName(shortName: string): Promise<boolean> {
    return this.raw.call({
      _: 'stickers.checkShortName',
      shortName,
    });
  }

  async getMyStickerSets(
    offsetId: Long = Long.ZERO,
    limit = 100,
  ): Promise<tl.messages.RawMyStickers> {
    return this.raw.call({
      _: 'messages.getMyStickers',
      offsetId,
      limit,
    });
  }

  async getArchivedStickerSets(
    params: { masks?: boolean; emojis?: boolean; offsetId?: Long; limit?: number } = {},
  ): Promise<tl.messages.RawArchivedStickers> {
    return this.raw.call({
      _: 'messages.getArchivedStickers',
      masks: params.masks,
      emojis: params.emojis,
      offsetId: params.offsetId ?? Long.ZERO,
      limit: params.limit ?? 100,
    });
  }

  async getAllStickerSets(): Promise<tl.messages.TypeAllStickers> {
    return this.raw.call({
      _: 'messages.getAllStickers',
      hash: Long.ZERO,
    });
  }

  async getEmojiStickerSets(): Promise<tl.messages.TypeAllStickers> {
    return this.raw.call({
      _: 'messages.getEmojiStickers',
      hash: Long.ZERO,
    });
  }

  async getMaskStickerSets(): Promise<tl.messages.TypeAllStickers> {
    return this.raw.call({
      _: 'messages.getMaskStickers',
      hash: Long.ZERO,
    });
  }

  async searchStickerSets(query: string): Promise<tl.messages.TypeFoundStickerSets> {
    return this.raw.call({
      _: 'messages.searchStickerSets',
      q: query,
      hash: Long.ZERO,
    });
  }

  async getCustomEmojis(ids: Long[]): Promise<(Sticker | null)[]> {
    return this.raw.getCustomEmojis(ids);
  }

  // --- Profile ---

  async updateProfile(params: {
    firstName?: string;
    lastName?: string;
    bio?: string;
  }): Promise<User> {
    const user = await this.raw.updateProfile(params);
    if (this.cachedProfile) {
      this.cachedProfile = mapMtcuteUserToProfile(user, this.cachedProfile.dcId);
    }
    return user;
  }

  // --- Inline Bot Queries ---

  async getInlineBotResults(params: {
    bot: InputPeerLike;
    peer: InputPeerLike;
    query: string;
    offset?: string;
  }): Promise<tl.messages.RawBotResults> {
    const [botPeer, chatPeer] = await Promise.all([
      this.raw.resolveUser(params.bot),
      this.raw.resolvePeer(params.peer),
    ]);
    return this.raw.call({
      _: 'messages.getInlineBotResults',
      bot: botPeer,
      peer: chatPeer,
      query: params.query,
      offset: params.offset ?? '',
    });
  }

  async sendInlineBotResult(params: {
    peer: InputPeerLike;
    queryId: Long;
    resultId: string;
    replyTo?: number;
  }): Promise<tl.TypeUpdates> {
    const chatPeer = await this.raw.resolvePeer(params.peer);
    return this.raw.call({
      _: 'messages.sendInlineBotResult',
      peer: chatPeer,
      randomId: randomTlLong(),
      queryId: params.queryId,
      id: params.resultId,
      replyTo: params.replyTo
        ? { _: 'inputReplyToMessage', replyToMsgId: params.replyTo }
        : undefined,
    });
  }

  // --- Raw TL RPC ---

  async call<T extends tl.RpcMethod>(
    request: T,
    params?: { abortSignal?: AbortSignal },
  ): Promise<tl.RpcCallReturn[T['_']]> {
    return this.raw.call(request, params);
  }
}
