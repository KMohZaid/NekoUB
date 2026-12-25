/**
 * Frozen shared core contracts for NekoUB.
 *
 * STRICT INVARIANT: ZERO imports from `react`, `react-native`, or `expo-*`.
 * All engine modules, storage stores, and 24 public plugins build strictly against
 * these contracts so future CLI / Web / Desktop hosts can reuse the engine verbatim.
 */
import type {
  Chat,
  DeleteMessageUpdate,
  Dialog,
  FileDownloadLocation,
  InputDocumentId,
  InputMediaLike,
  InputPeerLike,
  InputReaction,
  InputStickerSet,
  InputStickerSetItem,
  InputText,
  Long,
  Message,
  Peer,
  SentCode,
  Sticker,
  StickerSet,
  UploadFileLike,
  User,
  tl,
} from '@mtcute/core';
import type { TelegramClient } from '@mtcute/core/client.js';
import type { INekoNativeBridge } from '../native/types';

// ---------------------------------------------------------------------------
// 1. API Credentials & Authentication Wizard (ChikaTG Pattern)
// ---------------------------------------------------------------------------

export type CredentialPresetId = 'telegram-desktop' | 'telegram-web' | 'custom';

export interface CustomApiConfig {
  apiId: string;
  apiHash: string;
  deviceModel?: string;
  systemVersion?: string;
  appVersion?: string;
  langCode?: string;
  langPack?: string;
  systemLangCode?: string;
}

export interface CredentialPresetOption {
  id: CredentialPresetId;
  label: string;
  description: string;
  note?: string;
  recommended?: boolean;
  apiId?: number;
  apiHash?: string;
  initConnectionOptions?: Partial<Omit<tl.RawInitConnectionRequest, 'apiId' | 'query'>>;
}

export interface ResolvedCredentials {
  apiId: number;
  apiHash: string;
  initConnectionOptions?: Partial<Omit<tl.RawInitConnectionRequest, 'apiId' | 'query'>>;
}

export type AuthStep =
  | 'idle'
  | 'connecting'
  | 'phone'
  | 'qr'
  | 'otp'
  | 'password'
  | 'authorized';

export interface AuthSentCodeInfo {
  phone: string;
  phoneCodeHash: string;
  type: SentCode['type'];
  length: number;
  timeout: number;
  nextType: SentCode['nextType'];
  beginning?: string | null;
}

export interface AuthPasswordInfo {
  hasPassword: boolean;
  /** 2FA cloud password hint fetched from `account.getPassword().hint`. */
  hint: string | null;
  srpId?: Long;
  raw?: tl.account.RawPassword;
}

export interface TelegramUserProfile {
  id: number;
  firstName: string;
  lastName: string | null;
  displayName: string;
  username: string | null;
  phoneNumber: string | null;
  isBot: boolean;
  isPremium: boolean;
  isVerified: boolean;
  dcId: number;
  hasPhoto: boolean;
  /** Cached JPEG data URI (`data:image/jpeg;base64,...`) of the user's Telegram profile photo. */
  photoDataUri?: string | null;
}

export interface RestrictedChatInfo {
  chatId: number;
  title: string;
  username: string | null;
  /** Cached JPEG data URI (`data:image/jpeg;base64,...`) of the chat's profile photo. */
  photoDataUri: string | null;
  chatType: string;
}

export interface INekoAuthClient {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  destroy(): Promise<void>;
  sendCode(
    phone: string,
    abortSignal?: AbortSignal,
  ): Promise<
    | { kind: 'code'; sentCode: AuthSentCodeInfo }
    | { kind: 'authorized'; user: TelegramUserProfile }
  >;
  resendCode(
    phone: string,
    phoneCodeHash: string,
    abortSignal?: AbortSignal,
  ): Promise<AuthSentCodeInfo>;
  signIn(params: {
    phone: string;
    phoneCodeHash: string;
    phoneCode: string;
    abortSignal?: AbortSignal;
  }): Promise<TelegramUserProfile>;
  signInQr(params: {
    onUrlUpdated: (url: string, expires: Date) => void;
    onQrScanned?: () => void;
    abortSignal?: AbortSignal;
  }): Promise<TelegramUserProfile>;
  /** Calls `account.getPassword` to retrieve the 2FA password hint & SRP state. */
  getPasswordInfo(abortSignal?: AbortSignal): Promise<AuthPasswordInfo>;
  /**
   * Verifies 2FA password via `client.checkPassword({ password, passwordObj })`
   * with automatic single retry on `SRP_ID_INVALID`.
   */
  checkPassword(
    password: string,
    passwordInfo?: AuthPasswordInfo | null,
    abortSignal?: AbortSignal,
  ): Promise<TelegramUserProfile>;
  exportSession(): Promise<string>;
  getMe(): Promise<TelegramUserProfile>;
}

// ---------------------------------------------------------------------------
// 2. NekoClient (Portable MTProto Facade over @mtcute/core)
// ---------------------------------------------------------------------------

export type ConnectionState = 'offline' | 'connecting' | 'updating' | 'connected';

export type ParseMode = 'markdown' | 'html' | 'default' | 'disabled';

export interface SendMessageParams {
  replyTo?: number | Message;
  threadId?: number;
  parseMode?: ParseMode;
  disableWebPreview?: boolean;
  silent?: boolean;
  schedule?: Date | number | 'online';
}

export interface EditMessageParams {
  chatId: InputPeerLike;
  message: number | Message;
  text?: string | InputText;
  media?: InputMediaLike;
  parseMode?: ParseMode;
  disableWebPreview?: boolean;
}

export interface SendVoiceParams extends SendMessageParams {
  file: UploadFileLike;
  fileName?: string;
  caption?: string | InputText;
  duration?: number;
  waveform?: Uint8Array;
}

export interface SendDocumentParams extends SendMessageParams {
  file: UploadFileLike;
  fileName?: string;
  fileMime?: string;
  caption?: string | InputText;
}

export interface StickerSetInput {
  owner?: InputPeerLike;
  title: string;
  shortName: string;
  type?: 'sticker' | 'emoji' | 'mask';
  adaptive?: boolean;
  stickers: InputStickerSetItem[];
  thumb?: UploadFileLike;
}

export interface BotInlineQueryEvent {
  queryId: Long;
  userId: number;
  query: string;
  offset: string;
}

export interface BotCallbackQueryEvent {
  queryId: Long;
  userId: number;
  data: string;
  inlineMessageId?: tl.TypeInputBotInlineMessageID;
  chatId?: number;
  messageId?: number;
}

export interface NekoClient {
  /** Underlying @mtcute/core TelegramClient for advanced operations. */
  readonly raw: TelegramClient;
  readonly isConnected: boolean;
  readonly connectionState: ConnectionState;
  readonly selfId: number | null;
  readonly isBotClient: boolean;

  connect(): Promise<void>;
  disconnect(): Promise<void>;
  destroy(): Promise<void>;
  logOut(): Promise<void>;
  exportSession(): Promise<string>;
  getMe(forceRefresh?: boolean): Promise<TelegramUserProfile>;
  getMyProfilePhotoDataUri?(): Promise<string | null>;
  getJoinedRestrictedChats?(chatIds: readonly number[]): Promise<RestrictedChatInfo[]>;
  getPrimaryDcId(): Promise<number>;

  // --- Update & Connection Subscriptions (returns unsubscribe fn) ---
  onNewMessage(listener: (msg: Message) => void): () => void;
  onEditMessage(listener: (msg: Message) => void): () => void;
  onDeleteMessage(listener: (upd: DeleteMessageUpdate) => void): () => void;
  onInlineQuery?(listener: (event: BotInlineQueryEvent) => void): () => void;
  onCallbackQuery?(listener: (event: BotCallbackQueryEvent) => void): () => void;
  onConnectionState(listener: (state: ConnectionState) => void): () => void;
  onError(listener: (err: Error) => void): () => void;

  // --- Messaging ---
  sendText(
    chatId: InputPeerLike,
    text: string | InputText,
    params?: SendMessageParams,
  ): Promise<Message>;
  replyText(
    message: Message,
    text: string | InputText,
    params?: Omit<SendMessageParams, 'replyTo'>,
  ): Promise<Message>;
  editMessage(params: EditMessageParams): Promise<Message>;
  deleteMessages(
    chatId: InputPeerLike,
    messageIds: number[],
    revoke?: boolean,
  ): Promise<void>;
  forwardMessages(
    fromChatId: InputPeerLike,
    toChatId: InputPeerLike,
    messageIds: number[],
  ): Promise<Message[]>;
  copyMessage(
    fromChatId: InputPeerLike,
    toChatId: InputPeerLike,
    message: Message,
    params?: SendMessageParams,
  ): Promise<Message>;
  sendMedia(
    chatId: InputPeerLike,
    media: InputMediaLike | string,
    params?: SendMessageParams & { caption?: string | InputText },
  ): Promise<Message>;
  sendVoice(chatId: InputPeerLike, params: SendVoiceParams): Promise<Message>;
  sendSticker(
    chatId: InputPeerLike,
    sticker: UploadFileLike | InputMediaLike | string,
    params?: SendMessageParams,
  ): Promise<Message>;
  sendDocument(chatId: InputPeerLike, params: SendDocumentParams): Promise<Message>;
  sendChatAction(
    chatId: InputPeerLike,
    action: 'typing' | 'record_voice' | 'upload_document' | 'upload_photo' | 'upload_video' | 'cancel',
  ): Promise<void>;
  sendReaction(
    chatId: InputPeerLike,
    messageId: number,
    emoji: InputReaction | null,
    big?: boolean,
  ): Promise<Message | null>;

  // --- History, Search & Entity Resolution ---
  getMessages(chatId: InputPeerLike, messageIds: number[]): Promise<(Message | null)[]>;
  getReplyTo(message: Message): Promise<Message | null>;
  getHistory(
    chatId: InputPeerLike,
    params?: { limit?: number; offsetId?: number },
  ): Promise<Message[]>;
  searchMessages(params: {
    chatId?: InputPeerLike;
    query?: string;
    fromUser?: InputPeerLike;
    limit?: number;
    offset?: number;
  }): Promise<{ messages: Message[]; total: number }>;
  getChat(peer: InputPeerLike): Promise<Chat>;
  getUsers(peers: InputPeerLike[]): Promise<(User | null)[]>;
  getPeer(peer: InputPeerLike): Promise<Peer>;
  resolvePeer(peer: InputPeerLike): Promise<tl.TypeInputPeer>;
  getDialogs(params?: { limit?: number; folderId?: 0 | 1 }): Promise<Dialog[]>;

  // --- Media Transfer ---
  downloadAsBuffer(
    location: FileDownloadLocation,
    params?: { progressCallback?: (downloaded: number, total: number) => void; abortSignal?: AbortSignal },
  ): Promise<Uint8Array>;
  downloadToFile(
    location: FileDownloadLocation,
    destPath: string,
    params?: { progressCallback?: (downloaded: number, total: number) => void; abortSignal?: AbortSignal },
  ): Promise<string>;
  uploadFile(params: {
    file: UploadFileLike;
    fileName?: string;
    fileMime?: string;
    progressCallback?: (uploaded: number, total: number) => void;
    abortSignal?: AbortSignal;
  }): Promise<{ inputFile: tl.TypeInputFile; size: number; mime: string }>;

  // --- Sticker Sets ---
  getStickerSet(setId: InputStickerSet): Promise<StickerSet>;
  createStickerSet(params: StickerSetInput): Promise<StickerSet>;
  addStickerToSet(setId: InputStickerSet, sticker: InputStickerSetItem): Promise<StickerSet>;
  deleteStickerFromSet(sticker: InputDocumentId): Promise<StickerSet>;
  checkStickerShortName(shortName: string): Promise<boolean>;
  getMyStickerSets(offsetId?: Long, limit?: number): Promise<tl.messages.RawMyStickers>;
  getArchivedStickerSets(params?: {
    masks?: boolean;
    emojis?: boolean;
    offsetId?: Long;
    limit?: number;
  }): Promise<tl.messages.RawArchivedStickers>;
  getAllStickerSets(): Promise<tl.messages.TypeAllStickers>;
  getEmojiStickerSets(): Promise<tl.messages.TypeAllStickers>;
  getMaskStickerSets(): Promise<tl.messages.TypeAllStickers>;
  searchStickerSets(query: string): Promise<tl.messages.TypeFoundStickerSets>;
  getCustomEmojis(ids: Long[]): Promise<(Sticker | null)[]>;

  // --- Profile ---
  updateProfile(params: {
    firstName?: string;
    lastName?: string;
    bio?: string;
  }): Promise<User>;

  // --- Inline Bot Queries (for Assistant Bot help & ai) ---
  getInlineBotResults(params: {
    bot: InputPeerLike;
    peer: InputPeerLike;
    query: string;
    offset?: string;
  }): Promise<tl.messages.RawBotResults>;
  sendInlineBotResult(params: {
    peer: InputPeerLike;
    queryId: Long;
    resultId: string;
    replyTo?: number;
  }): Promise<tl.TypeUpdates>;

  // --- Raw TL RPC ---
  call<T extends tl.RpcMethod>(
    request: T,
    params?: { abortSignal?: AbortSignal },
  ): Promise<tl.RpcCallReturn[T['_']]>;
}

// ---------------------------------------------------------------------------
// 3. Complete UI Settings Schema (Zero .env File)
// ---------------------------------------------------------------------------

export interface AiProviderConfig {
  id: string;
  name: string;
  url: string;
  apiKey: string;
  model: string;
}

export type LogLevel = 'DEBUG' | 'INFO' | 'WARNING' | 'ERROR';

export type TranscribeModel =
  | 'whisper-large-v3'
  | 'whisper-large-v3-turbo'
  | 'distil-whisper-large-v3-en'
  | (string & {});

export interface NekoConfig {
  // --- Telegram Account ---
  presetId: CredentialPresetId;
  apiId: number;
  apiHash: string;
  customApi?: CustomApiConfig;
  sessionString: string;
  botToken: string;
  accountProfile: TelegramUserProfile | null;

  // --- Bot Core ---
  cmdPrefix: string;
  delegatedPrefix: string;
  clientName: string;
  parseMode: ParseMode;
  autoStartOnBoot: boolean;
  aggressiveKeepAlive: boolean;
  allowShellExec: boolean;

  // --- Per-Plugin Toggles ---
  enabledPlugins: Record<string, boolean>;
  /** Passphrase-unlocked restricted plugins (e.g. spam). Not imported from JSON backups. */
  unlockedPlugins: Record<string, boolean>;
  /** Passphrase-unlocked override for hardcoded restricted chats. Not imported from JSON backups. */
  restrictedChatsUnlocked: boolean;
  /** Cached metadata of hardcoded restricted chats that the logged-in account is currently a member of. */
  cachedRestrictedChats: RestrictedChatInfo[];

  // --- AI (.ai / .ask) ---
  aiProviders: AiProviderConfig[];
  aiSystemPrompt: string;

  // --- Web Search (.web / .open / .read) ---
  browserApiUrl: string;
  browserApiKey: string;
  browserApiKeyHeader: string;

  // --- Stickers (.kang / .packs) ---
  stickersetBase: string;
  stickersetNameFormat: string;
  stickersetTitleFormat: string;
  themedStickersetShortname: string;
  themedStickersetDisplayName: string;
  kangAlwaysShow: boolean;
  kangIgnoreDuplicates: boolean;

  // --- Access Sharing Tab Gate ---
  /** Passphrase-unlocked gate for Sharing Account Access (Access tab, Sudo & Share plugin, delegated commands). Not imported from JSON backups. */
  accessSharingUnlocked: boolean;
  accessSharingEnabled: boolean;
  /** Whether the user has accepted the one-time risk & usage notice dialog. */
  usageNoticeAccepted: boolean;

  // --- TTS & Voice (.say / .tts / .vn) ---
  ttsDefaultVoice: string;
  ttsEdgeVoice: string;
  kokoroBaseUrl: string;

  // --- Translate (.tr) ---
  translateApiUrl: string;
  translateTarget: string;
  groqApiUrl: string;
  groqApiKeys: string[];
  transcribeModel: TranscribeModel;

  // --- Spam Safety (.spam) ---
  maxSpamCount: number;
  spamDelay: number;

  // --- SangMata (.sg) ---
  sangmataBot: string;

  // --- Todoist (.todo) ---
  todoistApiToken: string;

  // --- Debug Logging ---
  debugChatId: number;
  debugLogLevel: LogLevel;

  // --- App Updates ---
  updateCheckIntervalHours: UpdateCheckIntervalHours;
  lastUpdateCheckAt: number;
  cachedUpdateManifestJson: string;
  downloadedUpdatePath: string;
  downloadedUpdateVersionCode: number;
}

export type UpdateCheckIntervalHours = 1 | 6 | 12 | 24;

export const DEFAULT_NEKO_CONFIG: NekoConfig = {
  presetId: 'telegram-desktop',
  apiId: 2040,
  apiHash: 'b18441a1ff607e10a989891a5462e627',
  sessionString: '',
  botToken: '',
  accountProfile: null,

  cmdPrefix: '.$',
  delegatedPrefix: ',#?',
  clientName: 'NekoUB',
  parseMode: 'html',
  autoStartOnBoot: false,
  aggressiveKeepAlive: true,
  allowShellExec: true,
  accessSharingUnlocked: false,
  accessSharingEnabled: false,
  usageNoticeAccepted: false,

  enabledPlugins: {
    demo: false,
    automessages: false,
    sangmata: false,
    sudo_and_share: false,
    spam: false,
    todoist: false,
    web: false,
  },
  unlockedPlugins: {},
  restrictedChatsUnlocked: false,
  cachedRestrictedChats: [],

  aiProviders: [],
  aiSystemPrompt: 'You are a helpful, concise assistant.',

  browserApiUrl: 'https://ydc-index.io/v1/search',
  browserApiKey: '',
  browserApiKeyHeader: 'X-API-Key',

  stickersetBase: '',
  stickersetNameFormat: '',
  stickersetTitleFormat: '',
  themedStickersetShortname: '',
  themedStickersetDisplayName: '',
  kangAlwaysShow: false,
  kangIgnoreDuplicates: false,

  ttsDefaultVoice: 'adam',
  ttsEdgeVoice: 'en-US-AriaNeural',
  kokoroBaseUrl: 'https://kmohzaid-kokoro-tts.hf.space',

  translateApiUrl: 'https://translate.googleapis.com/translate_a/single',
  translateTarget: 'en',
  groqApiUrl: 'https://api.groq.com/openai/v1/audio/transcriptions',
  groqApiKeys: [],
  transcribeModel: 'whisper-large-v3',

  maxSpamCount: 100,
  spamDelay: 0.5,

  sangmataBot: 'SangMata_BOT',

  todoistApiToken: '',

  debugChatId: 0,
  debugLogLevel: 'INFO',

  updateCheckIntervalHours: 12,
  lastUpdateCheckAt: 0,
  cachedUpdateManifestJson: '',
  downloadedUpdatePath: '',
  downloadedUpdateVersionCode: 0,
};

/** Keys persisted inside Android Keystore-backed SecureStore rather than plaintext storage. */
export const SECRET_CONFIG_KEYS: ReadonlyArray<keyof NekoConfig> = [
  'apiHash',
  'sessionString',
  'botToken',
  'aiProviders',
  'browserApiKey',
  'groqApiKeys',
  'todoistApiToken',
];

// ---------------------------------------------------------------------------
// 4. Plugin Framework, Option Parser & Context
// ---------------------------------------------------------------------------

export type PluginCategory =
  | 'Core'
  | 'AI & Tools'
  | 'Utility'
  | 'Automations'
  | 'Fun / Spam'
  | 'Stickers'
  | 'Productivity'
  | 'Media'
  | 'Examples';

export type PluginStatus = 'loaded' | 'disabled' | 'skipped' | 'failed';

export type AccessRoute = 'owner' | 'sudo' | 'share' | 'grant';

export type OptionValueType = 'string' | 'int' | 'float' | 'bool';
export type OptionAction = 'store' | 'store_true' | 'store_false';

export interface OptionDef {
  /** Destination key inside `ParsedOptions.values`. */
  name: string;
  /** Single-character short flag without dash (e.g. 'c'). */
  short?: string;
  /** Long flag name without leading dashes (e.g. 'count'). */
  long?: string;
  /** Extra aliases (supports single-dash long aliases like '-count' or 'delay'). */
  aliases?: string[];
  type?: OptionValueType;
  action?: OptionAction;
  default?: unknown;
  required?: boolean;
  /** Allow option to be specified multiple times, accumulating an array. */
  append?: boolean;
  description?: string;
  metavar?: string;
}

export interface ParsedOptions {
  readonly values: Readonly<Record<string, unknown>>;
  readonly positional: readonly string[];
  readonly rawTail: string;
  getString(name: string, fallback?: string): string | undefined;
  getNumber(name: string, fallback?: number): number | undefined;
  getBoolean(name: string, fallback?: boolean): boolean;
  getArray<T = string>(name: string): T[];
}

export interface CommandExample {
  command: string;
  description?: string;
}

export interface CommandAccessPolicy {
  /** Sudoers can invoke via delegated prefix (default: true). */
  sudo?: boolean;
  /** Share users can invoke via delegated prefix (default: false). */
  share?: boolean;
  /** Can be explicitly granted per-user via `.grant` (default: true). */
  grantable?: boolean;
  /** Shorthand forcing sudo=false, share=false, grantable=false. */
  ownerOnly?: boolean;
}

export interface CommandDef extends CommandAccessPolicy {
  /** Canonical lowercase command name without prefix (e.g. 'ping'). */
  trigger: string;
  /** Additional lowercase trigger aliases (e.g. ['ask']). */
  aliases?: string[];
  description: string;
  usage?: string;
  examples?: CommandExample[];
  /**
   * Optional typed flag specification.
   * When omitted, `ctx.options.positional` is `[rawTail]` preserving whitespace/newlines verbatim.
   */
  options?: OptionDef[];
  /** Skip scheduled messages when true (default: false). */
  ignoreScheduled?: boolean;
  handler: (ctx: PluginContext) => Promise<void> | void;
}

export interface MessageListenerDef {
  id: string;
  /** Listen to edited messages instead of new messages (default: false). */
  edited?: boolean;
  /** Restrict to outgoing / owner messages (default: undefined = both). */
  outgoing?: boolean;
  /** Restrict to incoming / non-owner messages (default: undefined = both). */
  incoming?: boolean;
  /** Ignore service messages (default: true). */
  ignoreService?: boolean;
  /** Ignore messages from bots (default: false). */
  ignoreBots?: boolean;
  /** Optional predicate before invoking handler. */
  filter?: (msg: Message, engine: INekoEngine) => boolean;
  handler: (ctx: MessageEventContext) => Promise<void> | void;
}

export interface BotCallbackHandlerDef {
  id: string;
  /** Prefix match on callback data (e.g. 'help:'). */
  prefix?: string;
  /** Allow non-owner users (handler enforces ownership itself). */
  public?: boolean;
  handler: (ctx: {
    botClient: NekoClient;
    userClient: NekoClient;
    engine: INekoEngine;
    queryId: Long;
    userId: number;
    data: string;
    inlineMessageId?: tl.TypeInputBotInlineMessageID;
    chatId?: number;
    messageId?: number;
  }) => Promise<void> | void;
}

export interface BotInlineHandlerDef {
  id: string;
  prefix?: string;
  public?: boolean;
  handler: (ctx: {
    botClient: NekoClient;
    userClient: NekoClient;
    engine: INekoEngine;
    queryId: Long;
    userId: number;
    query: string;
    offset: string;
  }) => Promise<void> | void;
}

export interface PluginHostContext {
  readonly engine: INekoEngine;
  readonly client: NekoClient;
  readonly botClient: NekoClient | null;
  readonly config: NekoConfig;
  readonly native: INekoNativeBridge;
  log(level: LogLevel, message: string, meta?: Record<string, unknown>): void;
}

export interface Plugin {
  /** Unique alphanumeric + underscore identifier (e.g. 'sticker', 'sudo_and_share'). */
  readonly id: string;
  readonly displayName?: string;
  readonly category: PluginCategory;
  readonly description: string;
  /** Whether enabled by default when absent from `config.enabledPlugins` (default: true). */
  readonly defaultEnabled?: boolean;
  /** Whether the plugin is passphrase-locked until unlocked in `config.unlockedPlugins`. */
  readonly locked?: boolean;
  /** Whether the plugin belongs to Sharing Account Access and is hidden/disabled until `config.accessSharingUnlocked` is true. */
  readonly requiresAccessSharing?: boolean;
  readonly commands: readonly CommandDef[];
  readonly messageListeners?: readonly MessageListenerDef[];
  readonly botCallbacks?: readonly BotCallbackHandlerDef[];
  readonly botInlineQueries?: readonly BotInlineHandlerDef[];

  /** Synchronous readiness check; non-null string marks plugin as 'skipped' with that note. */
  disabledReason?(config: NekoConfig): string | null;
  /** Called when the plugin is activated (startup, enable toggle, or .reload). */
  onEnable?(host: PluginHostContext): Promise<void> | void;
  /** Called when the plugin is deactivated (shutdown, disable toggle, or .reload). */
  onDisable?(): Promise<void> | void;
}

export interface PluginRuntimeInfo {
  id: string;
  displayName: string;
  category: PluginCategory;
  description: string;
  enabled: boolean;
  locked?: boolean;
  hidden?: boolean;
  status: PluginStatus;
  note: string | null;
  commandCount: number;
  triggers: string[];
}

export interface SendOptions extends SendMessageParams {
  /** Split messages exceeding Telegram's 4096 UTF-16 code-unit limit (default: true). */
  split?: boolean;
}

export interface MessageEventContext {
  readonly client: NekoClient;
  readonly botClient: NekoClient | null;
  readonly engine: INekoEngine;
  readonly message: Message;
  readonly chatId: number;
  readonly senderId: number | null;
  readonly isOwner: boolean;
  readonly config: NekoConfig;
  readonly native: INekoNativeBridge;
  send(text: string, opts?: SendOptions): Promise<Message[]>;
  getReply(): Promise<Message | null>;
  log(level: LogLevel, message: string, meta?: Record<string, unknown>): void;
}

export interface PluginContext {
  readonly client: NekoClient;
  readonly botClient: NekoClient | null;
  readonly engine: INekoEngine;
  readonly message: Message;
  readonly chatId: number;
  readonly senderId: number | null;
  readonly trigger: string;
  readonly matchedPrefix: string;
  readonly rawText: string;
  readonly argsText: string;
  readonly options: ParsedOptions;
  readonly actorIsOwner: boolean;
  readonly accessRoute: AccessRoute;
  /** True when the current chat is in the hardcoded restricted list and restrictions are locked. */
  readonly isRestrictedChat?: boolean;
  readonly config: NekoConfig;
  readonly native: INekoNativeBridge;

  getConfig<K extends keyof NekoConfig>(key: K): NekoConfig[K];

  /** Send one or more messages (auto-splits >4096 UTF-16 units with tag-safe HTML splitting). */
  send(text: string, opts?: SendOptions): Promise<Message[]>;

  /** Edit the triggering command message (or a specific message). */
  edit(text: string, opts?: SendOptions & { message?: Message | number }): Promise<Message>;

  /**
   * Owner-safe / delegated-safe response helper:
   *  - If `actorIsOwner` and text fits in 1 message: edits the triggering command message.
   *  - If `actorIsOwner` and text splits into N messages: edits first chunk, sends remainder.
   *  - If delegated user (sudo/share/grant): replies with new message(s) (never fails MESSAGE_AUTHOR_REQUIRED).
   */
  respond(text: string, opts?: SendOptions): Promise<Message[]>;

  /** Delete the triggering command message (if owner) or explicit message ID(s). */
  delete(message?: Message | number | number[]): Promise<void>;

  /** Try setting a reaction emoji; returns true on success, false if unsupported/failed. */
  react(emoji: string | null, message?: Message | number): Promise<boolean>;

  /** Try reacting to the command message; if reaction fails, send `fallbackText`. */
  reactOrSend(emoji: string, fallbackText: string, opts?: SendOptions): Promise<void>;

  /** Try reacting to the command message; if reaction fails, edit (or reply for delegated) `fallbackText`. */
  reactOrEdit(emoji: string, fallbackText: string, opts?: SendOptions): Promise<void>;

  /** Fetch the full replied-to Message (or null if none / deleted). */
  getReply(): Promise<Message | null>;

  log(level: LogLevel, message: string, meta?: Record<string, unknown>): void;
}

// ---------------------------------------------------------------------------
// 5. Persistent Stores (SQLite + Encrypted KV)
// ---------------------------------------------------------------------------

export interface SudoerRecord {
  userId: number;
  firstName: string | null;
  lastName: string | null;
}

export interface ShareUserRecord {
  userId: number;
  firstName: string | null;
  lastName: string | null;
}

export interface IgnoredChatRecord {
  chatId: number;
  title: string | null;
}

export interface SavedProfileNameRecord {
  userId: number;
  firstName: string;
  lastName: string | null;
}

export interface AllowedCmdRecord {
  userId: number;
  command: string;
}

export interface UserGrantSummary {
  userId: number;
  firstName: string | null;
  lastName: string | null;
  commands: string[];
}

export interface AccessStore {
  // Sudoers
  isSudoer(userId: number): Promise<boolean>;
  addSudoer(userId: number, firstName?: string | null, lastName?: string | null): Promise<boolean>;
  removeSudoer(userId: number): Promise<boolean>;
  listSudoers(): Promise<SudoerRecord[]>;

  // Share users
  isShareUser(userId: number): Promise<boolean>;
  addShareUser(userId: number, firstName?: string | null, lastName?: string | null): Promise<boolean>;
  removeShareUser(userId: number): Promise<boolean>;
  listShareUsers(): Promise<ShareUserRecord[]>;

  // Explicit command grants
  hasGrant(userId: number, command: string): Promise<boolean>;
  grantCommand(userId: number, command: string): Promise<boolean>;
  revokeCommand(userId: number, command: string): Promise<boolean>;
  resetGrants(userId: number): Promise<number>;
  listGrantsForUser(userId: number): Promise<string[]>;
  listAllGrants(): Promise<UserGrantSummary[]>;

  // Ignored chats
  isIgnoredChat(chatId: number): Promise<boolean>;
  ignoreChat(chatId: number, title?: string | null): Promise<boolean>;
  unignoreChat(chatId: number): Promise<boolean>;
  listIgnoredChats(): Promise<IgnoredChatRecord[]>;

  // Saved original profile names (.name)
  getSavedProfileName(userId: number): Promise<SavedProfileNameRecord | null>;
  saveProfileNameIfAbsent(
    userId: number,
    firstName: string,
    lastName?: string | null,
  ): Promise<boolean>;
  deleteSavedProfileName(userId: number): Promise<boolean>;
}

export interface SettingsStore {
  load(): Promise<NekoConfig>;
  get(): NekoConfig;
  update(patch: Partial<NekoConfig>): Promise<NekoConfig>;
  setPluginEnabled(pluginId: string, enabled: boolean): Promise<NekoConfig>;
  /**
   * Auto-populate empty sticker pack base/defaults from logged-in Telegram profile
   * without overwriting any user-customized fields.
   */
  applyAccountDefaults(profile: TelegramUserProfile): Promise<NekoConfig>;
  reset(): Promise<NekoConfig>;
  subscribe(listener: (config: NekoConfig) => void): () => void;
}

export type AutomationKind = 'keyword' | 'reply' | 'tag' | 'every' | 'at' | 'in';

export interface AutomationRule {
  chatId: number;
  id: number;
  kind: AutomationKind;
  matchText: string;
  output: string;
  flagTag: boolean;
  flagReply: boolean;
  flagExact: boolean;
  enabled: boolean;
  intervalS: number | null;
  delayS: number | null;
  atHhmm: string | null;
  nextRun: number | null;
  lastFired: number | null;
  createdAt: number;
}

export interface NewAutomationRule {
  chatId: number;
  kind: AutomationKind;
  matchText: string;
  output: string;
  flagTag: boolean;
  flagReply: boolean;
  flagExact: boolean;
  enabled?: boolean;
  intervalS?: number | null;
  delayS?: number | null;
  atHhmm?: string | null;
  nextRun?: number | null;
}

export interface AutomationsStore {
  add(rule: NewAutomationRule): Promise<AutomationRule>;
  listForChat(chatId: number): Promise<AutomationRule[]>;
  /** Fast cached lookup for active incoming-message triggers in a chat. */
  listActiveMessageRules(chatId: number): Promise<AutomationRule[]>;
  listDueScheduled(nowUnixSeconds: number): Promise<AutomationRule[]>;
  setEnabled(chatId: number, id: number, enabled: boolean): Promise<boolean>;
  updateSchedule(
    chatId: number,
    id: number,
    nextRun: number | null,
    lastFired: number,
  ): Promise<void>;
  remove(chatId: number, id: number): Promise<boolean>;
  clearChat(chatId: number): Promise<number>;
}

export interface AiChatSettings {
  chatId: number;
  model: string | null;
  systemPrompt: string | null;
  updatedAt: number;
}

export interface AiHistoryMessage {
  id?: number;
  chatId: number;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
}

export interface AiStore {
  getChatSettings(chatId: number): Promise<AiChatSettings | null>;
  setChatModel(chatId: number, model: string | null): Promise<void>;
  setChatSystemPrompt(chatId: number, systemPrompt: string | null): Promise<void>;
  getHistory(chatId: number, limit?: number): Promise<AiHistoryMessage[]>;
  appendHistory(
    chatId: number,
    role: 'user' | 'assistant',
    content: string,
    maxMessages?: number,
  ): Promise<void>;
  clearHistory(chatId: number): Promise<void>;
}

export type StickerFingerprintKind = 'phash64' | 'sha256';

export interface StickerPackRecord {
  packId: string;
  shortName: string;
  isEmoji: boolean;
  isArchived: boolean;
  updatedAt: number;
}

export interface StickerItemRecord {
  packId: string;
  documentId: string;
  fileUniqueId: string | null;
  mimeType: string | null;
  size: number | null;
  isVideo: boolean;
  fingerprintKind: StickerFingerprintKind | null;
  fingerprint: string | null;
  verified: boolean;
}

export interface StickerDuplicateMatch {
  packId: string;
  shortName: string;
  documentId: string;
  matchKind: 'unique_id' | 'sha256' | 'phash64';
  distance?: number;
}

export interface StickerIndexStore {
  getMetadata(key: string): Promise<string | null>;
  setMetadata(key: string, value: string): Promise<void>;
  getKv<T = unknown>(key: string): Promise<T | null>;
  setKv(key: string, value: unknown): Promise<void>;

  getPack(packId: string): Promise<StickerPackRecord | null>;
  getPackByShortName(shortName: string): Promise<StickerPackRecord | null>;
  listPacks(): Promise<StickerPackRecord[]>;
  upsertPack(pack: StickerPackRecord): Promise<void>;
  deletePack(packId: string): Promise<void>;

  getPackItems(packId: string): Promise<StickerItemRecord[]>;
  replacePackItems(packId: string, items: StickerItemRecord[]): Promise<void>;
  upsertStickerItem(item: StickerItemRecord): Promise<void>;

  findDuplicateByUniqueId(
    packIds: string[],
    fileUniqueId: string,
  ): Promise<StickerDuplicateMatch | null>;
  findDuplicateBySha256(
    packIds: string[],
    sha256Hex: string,
  ): Promise<StickerDuplicateMatch | null>;
  findDuplicateByPhash64(
    packIds: string[],
    phashHex: string,
    maxHammingDistance?: number,
  ): Promise<StickerDuplicateMatch | null>;
  clearAll(): Promise<void>;
}

// ---------------------------------------------------------------------------
// 6. Telemetry, Logs, Task Registry & Engine Facade
// ---------------------------------------------------------------------------

export interface LogEntry {
  id: number;
  timestamp: number;
  level: LogLevel;
  logger: string;
  message: string;
  meta?: Record<string, unknown>;
}

export type RunningTaskType = 'EVAL' | 'EXEC' | 'SPAM' | 'OTHER';

export interface RunningTaskEntry {
  key: string;
  chatId: number;
  messageId: number;
  type: RunningTaskType;
  label: string;
  startedAt: number;
  cancel: () => Promise<void> | void;
}

export type EngineState =
  | 'stopped'
  | 'starting'
  | 'running'
  | 'reconnecting'
  | 'stopping'
  | 'error';

export interface EngineSnapshot {
  state: EngineState;
  connectionState: ConnectionState;
  startedAt: number | null;
  uptimeMs: number;
  account: TelegramUserProfile | null;
  loadedPluginCount: number;
  totalPluginCount: number;
  commandCount: number;
  commandsExecuted: number;
  runningTaskCount: number;
  lastError: string | null;
  plugins: PluginRuntimeInfo[];
  restrictedChats: RestrictedChatInfo[];
}

export interface TelemetryStore {
  loadRecentLogs(limit?: number): Promise<LogEntry[]>;
  appendLog(entry: Omit<LogEntry, 'id'>): Promise<void>;
  clearLogs(): Promise<void>;
  getCommandsExecuted(): Promise<number>;
  setCommandsExecuted(count: number): Promise<void>;
}

export interface INekoStores {
  access: AccessStore;
  settings: SettingsStore;
  automations: AutomationsStore;
  ai: AiStore;
  stickerIndex: StickerIndexStore;
  telemetry?: TelemetryStore;
}

export interface INekoEngine {
  readonly state: EngineState;
  readonly client: NekoClient | null;
  readonly botClient: NekoClient | null;
  readonly stores: INekoStores;
  readonly native: INekoNativeBridge;

  getSnapshot(): EngineSnapshot;
  subscribe(listener: (snapshot: EngineSnapshot) => void): () => void;

  start(reason?: 'started' | 'restarted' | 'device rebooted'): Promise<void>;
  stop(): Promise<void>;
  reconnect(): Promise<void>;
  reloadPlugins(): Promise<{ previous: number; current: number }>;
  setPluginEnabled(pluginId: string, enabled: boolean): Promise<void>;

  // Command & Plugin Introspection (used by .help, .plugins, .grant, and UI)
  getPlugins(): PluginRuntimeInfo[];
  getAllCommands(): ReadonlyArray<{ plugin: Plugin; command: CommandDef }>;
  resolveCanonicalCommand(rawName: string): { plugin: Plugin; command: CommandDef } | null;

  // Running tasks registry (.eval, .exec, .kill)
  registerTask(entry: RunningTaskEntry): void;
  unregisterTask(key: string): void;
  listRunningTasks(): RunningTaskEntry[];
  killAllTasks(): Promise<RunningTaskEntry[]>;

  // Logs & Restricted Chats
  hydrateTelemetry?(): Promise<void>;
  refreshRestrictedChats?(): Promise<RestrictedChatInfo[]>;
  log(level: LogLevel, logger: string, message: string, meta?: Record<string, unknown>): void;
  getRecentLogs(limit?: number): LogEntry[];
  clearLogs(): void;
  subscribeLogs(listener: (entries: LogEntry[]) => void): () => void;
}
