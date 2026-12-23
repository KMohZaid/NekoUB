import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Bot,
  Check,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  Globe,
  Info,
  Languages,
  LogOut,
  Mic,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Shield,
  Sliders,
  Sticker,
  Trash2,
  UserCircle,
} from 'lucide-react-native';
import type { AiProviderConfig, LogLevel, NekoConfig, ParseMode } from '../../engine/types';
import {
  LOG_LEVELS,
  PARSE_MODES,
  TTS_VOICES,
  WHISPER_MODELS,
  computeStickerPreview,
  getPresetOption,
  type SettingsSectionId,
} from '../constants/presets';
import { useEngine } from '../context/EngineContext';
import {
  Button,
  Card,
  ChipSelector,
  Divider,
  FieldInput,
  ModalSheet,
  StatusPill,
  SwitchRow,
} from '../components';
import {
  colors,
  fontMono,
  haptic,
  maskSecret,
  radii,
  spacing,
  typography,
} from '../theme';

const QUICK_LANGS = ['en', 'es', 'ja', 'fr', 'de', 'hi', 'id', 'ru', 'zh-cn'] as const;

const AI_QUICK_TEMPLATES: readonly {
  label: string;
  name: string;
  url: string;
  model: string;
}[] = [
  {
    label: 'OpenRouter',
    name: 'OpenRouter',
    url: 'https://openrouter.ai/api/v1',
    model: 'google/gemini-2.5-flash',
  },
  {
    label: 'Groq',
    name: 'Groq',
    url: 'https://api.groq.com/openai/v1',
    model: 'llama-3.3-70b-versatile',
  },
  {
    label: 'OpenAI',
    name: 'OpenAI',
    url: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
  },
];

export function SettingsScreen(): React.JSX.Element {
  const {
    config,
    snapshot,
    updateConfig,
    resetStickerDefaults,
    signOut,
    settingsTargetSection,
    jumpToSettingsSection,
  } = useEngine();

  const scrollRef = useRef<ScrollView | null>(null);
  const sectionOffsets = useRef<Partial<Record<SettingsSectionId, number>>>({});
  const [highlightedSection, setHighlightedSection] = useState<SettingsSectionId | null>(null);

  // Local text draft for smooth zero-lag typing
  const [draft, setDraft] = useState<NekoConfig>(config);
  const [maxSpamText, setMaxSpamText] = useState(String(config.maxSpamCount));
  const [spamDelayText, setSpamDelayText] = useState(String(config.spamDelay));
  const [debugChatText, setDebugChatText] = useState(String(config.debugChatId || ''));
  const [sampleTheme, setSampleTheme] = useState('anime');
  const [savedToast, setSavedToast] = useState(false);

  // Groq multi-key input
  const [newGroqKey, setNewGroqKey] = useState('');

  // AI Provider Modal
  const [providerModalOpen, setProviderModalOpen] = useState(false);
  const [editingProviderId, setEditingProviderId] = useState<string | null>(null);
  const [provName, setProvName] = useState('');
  const [provUrl, setProvUrl] = useState('');
  const [provKey, setProvKey] = useState('');
  const [provModel, setProvModel] = useState('');
  const [provError, setProvError] = useState<string | null>(null);

  // Voice Picker Modal
  const [voiceModalOpen, setVoiceModalOpen] = useState(false);
  const [voiceSearch, setVoiceSearch] = useState('');

  // Account Session reveal/copy
  const [sessionRevealed, setSessionRevealed] = useState(false);
  const [sessionCopied, setSessionCopied] = useState(false);

  // Sync draft when external config updates (e.g. reload or resetStickerDefaults)
  useEffect(() => {
    setDraft(config);
    setMaxSpamText(String(config.maxSpamCount));
    setSpamDelayText(String(config.spamDelay));
    setDebugChatText(config.debugChatId ? String(config.debugChatId) : '');
  }, [config]);

  // Smooth jump to requested section from PluginsScreen "Configure Plugin"
  useEffect(() => {
    if (!settingsTargetSection) return;
    const target = settingsTargetSection;
    setHighlightedSection(target);
    const y = sectionOffsets.current[target];
    if (typeof y === 'number') {
      scrollRef.current?.scrollTo({ y: Math.max(0, y - 12), animated: true });
    }
    jumpToSettingsSection(null);
    const timer = setTimeout(() => setHighlightedSection(null), 2200);
    return () => clearTimeout(timer);
  }, [settingsTargetSection, jumpToSettingsSection]);

  const flashSaved = useCallback(() => {
    setSavedToast(true);
    setTimeout(() => setSavedToast(false), 1600);
  }, []);

  const persistPatch = useCallback(
    async (patch: Partial<NekoConfig>) => {
      setDraft((prev) => ({ ...prev, ...patch }));
      await updateConfig(patch);
      flashSaved();
    },
    [updateConfig, flashSaved],
  );

  const handleSaveAllFields = async () => {
    const parsedMaxSpam = Math.max(1, Number.parseInt(maxSpamText.trim(), 10) || 100);
    const parsedSpamDelay = Math.max(0, Number.parseFloat(spamDelayText.trim()) || 0.5);
    const parsedDebugChat = Number.parseInt(debugChatText.trim(), 10) || 0;

    await persistPatch({
      cmdPrefix: draft.cmdPrefix.trim() || '.$',
      delegatedPrefix: draft.delegatedPrefix.trim() || ',#?',
      clientName: draft.clientName.trim() || 'NekoUB',
      botToken: draft.botToken.trim(),
      stickersetBase: draft.stickersetBase.trim(),
      stickersetNameFormat: draft.stickersetNameFormat.trim(),
      stickersetTitleFormat: draft.stickersetTitleFormat.trim(),
      themedStickersetShortname: draft.themedStickersetShortname.trim(),
      themedStickersetDisplayName: draft.themedStickersetDisplayName.trim(),
      aiSystemPrompt: draft.aiSystemPrompt,
      ttsEdgeVoice: draft.ttsEdgeVoice.trim() || 'en-US-AriaNeural',
      kokoroBaseUrl: draft.kokoroBaseUrl.trim() || 'https://kmohzaid-kokoro-tts.hf.space',
      translateApiUrl:
        draft.translateApiUrl.trim() ||
        'https://translate.googleapis.com/translate_a/single',
      translateTarget: draft.translateTarget.trim() || 'en',
      groqApiUrl:
        draft.groqApiUrl.trim() ||
        'https://api.groq.com/openai/v1/audio/transcriptions',
      transcribeModel: draft.transcribeModel.trim() || 'whisper-large-v3',
      browserApiUrl: draft.browserApiUrl.trim() || 'https://ydc-index.io/v1/search',
      browserApiKey: draft.browserApiKey.trim(),
      browserApiKeyHeader: draft.browserApiKeyHeader.trim() || 'X-API-Key',
      todoistApiToken: draft.todoistApiToken.trim(),
      sangmataBot: draft.sangmataBot.trim().replace(/^@/, '') || 'SangMata_BOT',
      maxSpamCount: parsedMaxSpam,
      spamDelay: parsedSpamDelay,
      debugChatId: parsedDebugChat,
    });
    haptic.success();
  };

  // Sticker Live Preview
  const profile = snapshot.account ?? config.accountProfile;
  const stickerPreview = useMemo(
    () => computeStickerPreview(draft, profile, sampleTheme),
    [draft, profile, sampleTheme],
  );

  // AI Provider CRUD + Reorder
  const openAddProvider = () => {
    setEditingProviderId(null);
    setProvName('');
    setProvUrl('');
    setProvKey('');
    setProvModel('');
    setProvError(null);
    setProviderModalOpen(true);
  };

  const openEditProvider = (provider: AiProviderConfig) => {
    setEditingProviderId(provider.id);
    setProvName(provider.name);
    setProvUrl(provider.url);
    setProvKey(provider.apiKey);
    setProvModel(provider.model);
    setProvError(null);
    setProviderModalOpen(true);
  };

  const saveProvider = async () => {
    const name = provName.trim();
    const url = provUrl.trim().replace(/\/+$/, '');
    const model = provModel.trim();
    if (!name) {
      setProvError('Enter a provider display name.');
      return;
    }
    if (!/^https?:\/\//i.test(url)) {
      setProvError('Enter a valid http(s) OpenAI-compatible Base URL.');
      return;
    }
    if (!model) {
      setProvError('Enter a model identifier (e.g. gpt-4o-mini).');
      return;
    }

    const nextList = [...draft.aiProviders];
    if (editingProviderId) {
      const idx = nextList.findIndex((p) => p.id === editingProviderId);
      if (idx >= 0) {
        nextList[idx] = {
          id: editingProviderId,
          name,
          url,
          apiKey: provKey.trim(),
          model,
        };
      }
    } else {
      nextList.push({
        id: `ai_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        name,
        url,
        apiKey: provKey.trim(),
        model,
      });
    }

    await persistPatch({ aiProviders: nextList });
    haptic.success();
    setProviderModalOpen(false);
  };

  const moveProvider = async (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= draft.aiProviders.length) return;
    const next = [...draft.aiProviders];
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item);
    haptic.selection();
    await persistPatch({ aiProviders: next });
  };

  const deleteProvider = (provider: AiProviderConfig) => {
    Alert.alert('Remove AI Provider', `Delete "${provider.name}" from failover list?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: async () => {
          const next = draft.aiProviders.filter((p) => p.id !== provider.id);
          haptic.medium();
          await persistPatch({ aiProviders: next });
        },
      },
    ]);
  };

  // Groq multi-key list
  const addGroqKey = async () => {
    const k = newGroqKey.trim();
    if (!k) return;
    if (draft.groqApiKeys.includes(k)) {
      setNewGroqKey('');
      return;
    }
    const next = [...draft.groqApiKeys, k];
    setNewGroqKey('');
    haptic.success();
    await persistPatch({ groqApiKeys: next });
  };

  const removeGroqKey = async (idx: number) => {
    const next = draft.groqApiKeys.filter((_, i) => i !== idx);
    haptic.light();
    await persistPatch({ groqApiKeys: next });
  };

  // Voice picker search
  const filteredVoices = useMemo(() => {
    const q = voiceSearch.trim().toLowerCase();
    if (!q) return TTS_VOICES;
    return TTS_VOICES.filter(
      (v) =>
        v.id.toLowerCase().includes(q) ||
        v.label.toLowerCase().includes(q) ||
        v.group.toLowerCase().includes(q),
    );
  }, [voiceSearch]);

  const activeVoiceObj =
    TTS_VOICES.find((v) => v.id === draft.ttsDefaultVoice) ?? TTS_VOICES[0];

  const activePreset = getPresetOption(config.presetId);

  const handleCopySession = async () => {
    if (!config.sessionString) return;
    await Clipboard.setStringAsync(config.sessionString);
    haptic.success();
    setSessionCopied(true);
    setTimeout(() => setSessionCopied(false), 1800);
  };

  const confirmSignOut = () => {
    Alert.alert(
      'Sign Out of Telegram?',
      'This stops the userbot, clears your saved Telegram session from this device, and returns to the login wizard. Your plugin settings stay intact.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Sign Out',
          style: 'destructive',
          onPress: async () => {
            haptic.warning();
            await signOut();
          },
        },
      ],
    );
  };

  const registerSection = (id: SettingsSectionId) => (e: { nativeEvent: { layout: { y: number } } }) => {
    sectionOffsets.current[id] = e.nativeEvent.layout.y;
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      {/* Top Bar */}
      <View style={styles.header}>
        <View>
          <Text style={styles.title}>Settings</Text>
          <Text style={styles.subtitle}>All preferences stored encrypted on device</Text>
        </View>
        <Button
          label={savedToast ? 'Saved' : 'Save'}
          variant={savedToast ? 'secondary' : 'primary'}
          compact
          icon={
            savedToast ? (
              <Check size={14} color={colors.mint} />
            ) : (
              <Save size={14} color={colors.textInverse} />
            )
          }
          onPress={handleSaveAllFields}
        />
      </View>

      <ScrollView
        ref={scrollRef}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* 1. BOT CORE */}
        <View onLayout={registerSection('core')}>
          <GroupTitle icon={<Sliders size={16} color={colors.sakura} />} title="Bot Core" />
          <Card accent={highlightedSection === 'core' ? 'sakura' : 'none'} style={styles.card}>
            <View style={styles.rowTwoCol}>
              <FieldInput
                label="Owner Prefixes"
                value={draft.cmdPrefix}
                onChangeText={(v) => setDraft((p) => ({ ...p, cmdPrefix: v }))}
                onEndEditing={() => void persistPatch({ cmdPrefix: draft.cmdPrefix.trim() || '.$' })}
                placeholder=".$"
                mono
                autoCapitalize="none"
                autoCorrect={false}
                hint="Each char triggers owner commands"
                containerStyle={styles.colHalf}
              />
              <FieldInput
                label="Delegated Prefixes"
                value={draft.delegatedPrefix}
                onChangeText={(v) => setDraft((p) => ({ ...p, delegatedPrefix: v }))}
                onEndEditing={() =>
                  void persistPatch({ delegatedPrefix: draft.delegatedPrefix.trim() || ',#?' })
                }
                placeholder=",#?"
                mono
                autoCapitalize="none"
                autoCorrect={false}
                hint="Used by sudo, share & grants"
                containerStyle={styles.colHalf}
              />
            </View>

            <ChipSelector<ParseMode>
              label="Default Parse Mode"
              options={PARSE_MODES}
              value={draft.parseMode}
              onChange={(parseMode) => void persistPatch({ parseMode })}
            />

            <FieldInput
              label="Client Display Name"
              value={draft.clientName}
              onChangeText={(v) => setDraft((p) => ({ ...p, clientName: v }))}
              onEndEditing={() => void persistPatch({ clientName: draft.clientName.trim() || 'NekoUB' })}
              placeholder="NekoUB"
            />

            <Divider />

            <SwitchRow
              title="Auto-Start on Device Boot"
              description="Automatically launch the Foreground Service & reconnect after Android restarts."
              value={draft.autoStartOnBoot}
              onValueChange={(autoStartOnBoot) => void persistPatch({ autoStartOnBoot })}
            />

            <Divider />

            <SwitchRow
              title="Aggressive Keep-Alive WakeLock"
              description="Hold a partial CPU & Wi-Fi WakeLock for instant response during deep Doze (uses more battery)."
              value={draft.aggressiveKeepAlive}
              onValueChange={(aggressiveKeepAlive) => void persistPatch({ aggressiveKeepAlive })}
            />

            <Divider />

            <SwitchRow
              title="Allow Shell .exec Commands"
              description="Permit owner & sudoers to execute sandboxed Android shell commands via .exec."
              value={draft.allowShellExec}
              onValueChange={(allowShellExec) => void persistPatch({ allowShellExec })}
            />

            <Divider />

            <FieldInput
              label="Optional Assistant Bot Token"
              value={draft.botToken}
              onChangeText={(v) => setDraft((p) => ({ ...p, botToken: v }))}
              onEndEditing={() => void persistPatch({ botToken: draft.botToken.trim() })}
              placeholder="123456:ABC-DEF... (leave empty if unused)"
              hint="Enables interactive inline .help menus & .ai streaming guest chat via @BotFather."
              mono
              secret
              autoCapitalize="none"
              autoCorrect={false}
              containerStyle={{ marginBottom: 0 }}
            />
          </Card>
        </View>

        {/* 2. STICKERS (.kang) */}
        <View onLayout={registerSection('stickers')}>
          <GroupTitle
            icon={<Sticker size={16} color={colors.sky} />}
            title="Stickers (.kang)"
            right={
              <Button
                label="Reset to Telegram Profile"
                variant="outline"
                compact
                icon={<RotateCcw size={12} color={colors.textSecondary} />}
                onPress={async () => {
                  haptic.medium();
                  await resetStickerDefaults();
                  flashSaved();
                }}
              />
            }
          />
          <Card accent={highlightedSection === 'stickers' ? 'sakura' : 'none'} style={styles.card}>
            <FieldInput
              label="Pack Base Name"
              value={draft.stickersetBase}
              onChangeText={(v) => setDraft((p) => ({ ...p, stickersetBase: v }))}
              onEndEditing={() => void persistPatch({ stickersetBase: draft.stickersetBase.trim() })}
              placeholder={stickerPreview.effectiveBase}
              hint="Auto-populated from your Telegram @username or profile name when blank."
            />

            <FieldInput
              label="Regular Pack Short Name Format"
              value={draft.stickersetNameFormat}
              onChangeText={(v) => setDraft((p) => ({ ...p, stickersetNameFormat: v }))}
              onEndEditing={() =>
                void persistPatch({ stickersetNameFormat: draft.stickersetNameFormat.trim() })
              }
              placeholder="{user_id}_vol{index}"
              mono
              autoCapitalize="none"
              autoCorrect={false}
            />

            <FieldInput
              label="Regular Pack Title Format"
              value={draft.stickersetTitleFormat}
              onChangeText={(v) => setDraft((p) => ({ ...p, stickersetTitleFormat: v }))}
              onEndEditing={() =>
                void persistPatch({ stickersetTitleFormat: draft.stickersetTitleFormat.trim() })
              }
              placeholder="{base}'s Pack Vol. {index}"
            />

            <FieldInput
              label="Themed Pack Short Name Format"
              value={draft.themedStickersetShortname}
              onChangeText={(v) => setDraft((p) => ({ ...p, themedStickersetShortname: v }))}
              onEndEditing={() =>
                void persistPatch({
                  themedStickersetShortname: draft.themedStickersetShortname.trim(),
                })
              }
              placeholder="{user_id}_{suffix}_vol{index}"
              mono
              autoCapitalize="none"
              autoCorrect={false}
            />

            <FieldInput
              label="Themed Pack Title Format"
              value={draft.themedStickersetDisplayName}
              onChangeText={(v) => setDraft((p) => ({ ...p, themedStickersetDisplayName: v }))}
              onEndEditing={() =>
                void persistPatch({
                  themedStickersetDisplayName: draft.themedStickersetDisplayName.trim(),
                })
              }
              placeholder="{base}'s {suffix} Pack Vol. {index}"
              hint="Placeholders: {user_id}, {first_name}, {username}, {base}, {suffix}, {index}"
            />

            {/* LIVE REAL-TIME STICKER PREVIEW CARD */}
            <View style={styles.previewBox}>
              <View style={styles.previewHeader}>
                <Text style={styles.previewTitle}>Live Pack Preview</Text>
                <StatusPill label="Real-time" tone="sky" compact />
              </View>

              <View style={styles.previewRow}>
                <Text style={styles.previewLabel}>Regular (.kang)</Text>
                <Text style={styles.previewPackTitle}>{stickerPreview.regularTitle}</Text>
                <Text style={styles.previewUrl}>{stickerPreview.regularUrl}</Text>
              </View>

              <Divider style={{ marginVertical: spacing.sm }} />

              <View style={styles.previewRow}>
                <View style={styles.themePreviewHeader}>
                  <Text style={styles.previewLabel}>Themed (.kang -t {sampleTheme || 'anime'})</Text>
                  <View style={styles.themePills}>
                    {['anime', 'memes', 'cats'].map((t) => (
                      <Pressable
                        key={t}
                        onPress={() => {
                          haptic.selection();
                          setSampleTheme(t);
                        }}
                        style={[
                          styles.miniChip,
                          sampleTheme === t && styles.miniChipActive,
                        ]}
                      >
                        <Text
                          style={[
                            styles.miniChipText,
                            sampleTheme === t && styles.miniChipTextActive,
                          ]}
                        >
                          {t}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </View>
                <Text style={styles.previewPackTitle}>{stickerPreview.themedTitle}</Text>
                <Text style={styles.previewUrl}>{stickerPreview.themedUrl}</Text>
              </View>

              {stickerPreview.warnings.length > 0 ? (
                <View style={styles.previewWarnBox}>
                  <AlertTriangle size={14} color={colors.amber} />
                  <Text style={styles.previewWarnText}>
                    {stickerPreview.warnings.join(' ')}
                  </Text>
                </View>
              ) : null}
            </View>
          </Card>
        </View>

        {/* 3. AI PROVIDERS (.ai) */}
        <View onLayout={registerSection('ai')}>
          <GroupTitle
            icon={<Bot size={16} color={colors.lavender} />}
            title="AI Providers (.ai)"
            right={
              <Button
                label="Add Provider"
                variant="secondary"
                compact
                icon={<Plus size={13} color={colors.lavender} />}
                onPress={openAddProvider}
              />
            }
          />
          <Card accent={highlightedSection === 'ai' ? 'sakura' : 'none'} style={styles.card}>
            <Text style={styles.helperIntro}>
              Requests automatically fail over from top to bottom when a provider times out or returns an error.
            </Text>

            {draft.aiProviders.length === 0 ? (
              <View style={styles.emptyInline}>
                <Text style={styles.emptyInlineText}>
                  No AI providers configured yet. Tap "Add Provider" to connect OpenRouter, Groq, OpenAI, or any OpenAI-compatible API.
                </Text>
              </View>
            ) : (
              <View style={styles.providerList}>
                {draft.aiProviders.map((prov, index) => (
                  <View key={prov.id} style={styles.providerCard}>
                    <View style={styles.providerTop}>
                      <StatusPill
                        label={index === 0 ? '#1 Primary' : `#${index + 1} Fallback`}
                        tone={index === 0 ? 'sakura' : 'lavender'}
                        compact
                      />
                      <View style={styles.providerActions}>
                        <Pressable
                          onPress={() => void moveProvider(index, -1)}
                          disabled={index === 0}
                          style={[styles.iconBtn, index === 0 && styles.iconBtnDisabled]}
                        >
                          <ArrowUp size={14} color={colors.textSecondary} />
                        </Pressable>
                        <Pressable
                          onPress={() => void moveProvider(index, 1)}
                          disabled={index === draft.aiProviders.length - 1}
                          style={[
                            styles.iconBtn,
                            index === draft.aiProviders.length - 1 && styles.iconBtnDisabled,
                          ]}
                        >
                          <ArrowDown size={14} color={colors.textSecondary} />
                        </Pressable>
                        <Pressable
                          onPress={() => openEditProvider(prov)}
                          style={styles.iconBtn}
                        >
                          <Pencil size={14} color={colors.lavender} />
                        </Pressable>
                        <Pressable
                          onPress={() => deleteProvider(prov)}
                          style={[styles.iconBtn, { backgroundColor: colors.coralSoft }]}
                        >
                          <Trash2 size={14} color={colors.coral} />
                        </Pressable>
                      </View>
                    </View>
                    <Text style={styles.providerName}>{prov.name}</Text>
                    <Text style={styles.providerMono} numberOfLines={1}>
                      {prov.model}  •  {prov.url}
                    </Text>
                    <Text style={styles.providerKey}>
                      API Key: {prov.apiKey ? maskSecret(prov.apiKey) : 'None (public endpoint)'}
                    </Text>
                  </View>
                ))}
              </View>
            )}

            <Divider />

            <FieldInput
              label="Default System Prompt"
              value={draft.aiSystemPrompt}
              onChangeText={(v) => setDraft((p) => ({ ...p, aiSystemPrompt: v }))}
              onEndEditing={() => void persistPatch({ aiSystemPrompt: draft.aiSystemPrompt })}
              placeholder="You are a helpful, concise assistant."
              multiline
              containerStyle={{ marginBottom: 0 }}
            />
          </Card>
        </View>

        {/* 4. TTS & VOICE (.say, .vn) */}
        <View onLayout={registerSection('tts')}>
          <GroupTitle icon={<Mic size={16} color={colors.mint} />} title="TTS & Voice (.say, .vn)" />
          <Card accent={highlightedSection === 'tts' ? 'sakura' : 'none'} style={styles.card}>
            <Text style={styles.fieldLabelStandalone}>Default Voice (28 Kokoro + Edge)</Text>
            <Pressable
              onPress={() => {
                haptic.light();
                setVoiceSearch('');
                setVoiceModalOpen(true);
              }}
              style={styles.selectorButton}
            >
              <View>
                <Text style={styles.selectorValue}>{activeVoiceObj.label}</Text>
                <Text style={styles.selectorSub}>
                  {activeVoiceObj.group} • id: {activeVoiceObj.id}
                </Text>
              </View>
              <ChevronRight size={18} color={colors.textSecondary} />
            </Pressable>

            <FieldInput
              label="Edge TTS Voice"
              value={draft.ttsEdgeVoice}
              onChangeText={(v) => setDraft((p) => ({ ...p, ttsEdgeVoice: v }))}
              onEndEditing={() =>
                void persistPatch({ ttsEdgeVoice: draft.ttsEdgeVoice.trim() || 'en-US-AriaNeural' })
              }
              placeholder="en-US-AriaNeural"
              mono
              autoCapitalize="none"
              autoCorrect={false}
            />

            <FieldInput
              label="Kokoro Space URL"
              value={draft.kokoroBaseUrl}
              onChangeText={(v) => setDraft((p) => ({ ...p, kokoroBaseUrl: v }))}
              onEndEditing={() =>
                void persistPatch({
                  kokoroBaseUrl: draft.kokoroBaseUrl.trim() || 'https://kmohzaid-kokoro-tts.hf.space',
                })
              }
              placeholder="https://kmohzaid-kokoro-tts.hf.space"
              mono
              autoCapitalize="none"
              autoCorrect={false}
              containerStyle={{ marginBottom: 0 }}
            />
          </Card>
        </View>

        {/* 5. TRANSLATE & TRANSCRIPTION (.tr) */}
        <View onLayout={registerSection('translate')}>
          <GroupTitle
            icon={<Languages size={16} color={colors.sky} />}
            title="Translate & Transcription (.tr)"
          />
          <Card
            accent={highlightedSection === 'translate' ? 'sakura' : 'none'}
            style={styles.card}
          >
            <FieldInput
              label="Default Target Language"
              value={draft.translateTarget}
              onChangeText={(v) => setDraft((p) => ({ ...p, translateTarget: v }))}
              onEndEditing={() =>
                void persistPatch({ translateTarget: draft.translateTarget.trim() || 'en' })
              }
              placeholder="en"
              mono
              autoCapitalize="none"
              autoCorrect={false}
            />
            <View style={styles.quickLangRow}>
              {QUICK_LANGS.map((lang) => (
                <Pressable
                  key={lang}
                  onPress={() => {
                    haptic.selection();
                    void persistPatch({ translateTarget: lang });
                  }}
                  style={[
                    styles.miniChip,
                    draft.translateTarget === lang && styles.miniChipActive,
                  ]}
                >
                  <Text
                    style={[
                      styles.miniChipText,
                      draft.translateTarget === lang && styles.miniChipTextActive,
                    ]}
                  >
                    {lang}
                  </Text>
                </Pressable>
              ))}
            </View>

            <FieldInput
              label="Translate API URL"
              value={draft.translateApiUrl}
              onChangeText={(v) => setDraft((p) => ({ ...p, translateApiUrl: v }))}
              onEndEditing={() =>
                void persistPatch({
                  translateApiUrl:
                    draft.translateApiUrl.trim() ||
                    'https://translate.googleapis.com/translate_a/single',
                })
              }
              mono
              autoCapitalize="none"
              autoCorrect={false}
            />

            <Divider />

            <FieldInput
              label="Groq Whisper API URL"
              value={draft.groqApiUrl}
              onChangeText={(v) => setDraft((p) => ({ ...p, groqApiUrl: v }))}
              onEndEditing={() =>
                void persistPatch({
                  groqApiUrl:
                    draft.groqApiUrl.trim() ||
                    'https://api.groq.com/openai/v1/audio/transcriptions',
                })
              }
              mono
              autoCapitalize="none"
              autoCorrect={false}
            />

            <ChipSelector<string>
              label="Whisper Transcription Model"
              options={WHISPER_MODELS}
              value={draft.transcribeModel}
              onChange={(transcribeModel) => void persistPatch({ transcribeModel })}
            />

            <Text style={styles.fieldLabelStandalone}>
              Groq API Keys ({draft.groqApiKeys.length} configured for rotation)
            </Text>
            {draft.groqApiKeys.length > 0 ? (
              <View style={styles.keyChipsWrap}>
                {draft.groqApiKeys.map((key, idx) => (
                  <View key={`${idx}-${key.slice(-4)}`} style={styles.keyRow}>
                    <Text style={styles.keyMask}>
                      #{idx + 1}  {maskSecret(key)}
                    </Text>
                    <Pressable
                      onPress={() => void removeGroqKey(idx)}
                      hitSlop={8}
                      style={styles.keyDeleteBtn}
                    >
                      <Trash2 size={14} color={colors.coral} />
                    </Pressable>
                  </View>
                ))}
              </View>
            ) : (
              <Text style={[typography.caption, { marginBottom: spacing.sm }]}>
                Add one or more Groq keys to transcribe replied voice notes with .tr.
              </Text>
            )}

            <View style={styles.addKeyRow}>
              <FieldInput
                value={newGroqKey}
                onChangeText={setNewGroqKey}
                placeholder="gsk_..."
                secret
                mono
                autoCapitalize="none"
                autoCorrect={false}
                containerStyle={{ flex: 1, marginBottom: 0 }}
              />
              <Button
                label="Add"
                variant="secondary"
                compact
                onPress={addGroqKey}
                style={{ height: 46 }}
              />
            </View>
          </Card>
        </View>

        {/* 6. INTEGRATIONS & SAFETY */}
        <View onLayout={registerSection('integrations')}>
          <GroupTitle
            icon={<Globe size={16} color={colors.amber} />}
            title="Integrations & Safety"
          />
          <Card
            accent={highlightedSection === 'integrations' ? 'sakura' : 'none'}
            style={styles.card}
          >
            <Text style={styles.subGroupHeading}>Web Search (.web, .open, .read)</Text>
            <FieldInput
              label="Search API URL"
              value={draft.browserApiUrl}
              onChangeText={(v) => setDraft((p) => ({ ...p, browserApiUrl: v }))}
              onEndEditing={() =>
                void persistPatch({
                  browserApiUrl: draft.browserApiUrl.trim() || 'https://ydc-index.io/v1/search',
                })
              }
              mono
              autoCapitalize="none"
              autoCorrect={false}
            />
            <View style={styles.rowTwoCol}>
              <FieldInput
                label="API Key Header"
                value={draft.browserApiKeyHeader}
                onChangeText={(v) => setDraft((p) => ({ ...p, browserApiKeyHeader: v }))}
                onEndEditing={() =>
                  void persistPatch({
                    browserApiKeyHeader: draft.browserApiKeyHeader.trim() || 'X-API-Key',
                  })
                }
                placeholder="X-API-Key"
                mono
                autoCapitalize="none"
                containerStyle={styles.colHalf}
              />
              <FieldInput
                label="Search API Key"
                value={draft.browserApiKey}
                onChangeText={(v) => setDraft((p) => ({ ...p, browserApiKey: v }))}
                onEndEditing={() =>
                  void persistPatch({ browserApiKey: draft.browserApiKey.trim() })
                }
                placeholder="Secret key"
                secret
                mono
                autoCapitalize="none"
                containerStyle={styles.colHalf}
              />
            </View>

            <Divider />

            <Text style={styles.subGroupHeading}>Todoist (.todo)</Text>
            <FieldInput
              label="Todoist API Token"
              value={draft.todoistApiToken}
              onChangeText={(v) => setDraft((p) => ({ ...p, todoistApiToken: v }))}
              onEndEditing={() =>
                void persistPatch({ todoistApiToken: draft.todoistApiToken.trim() })
              }
              placeholder="Paste Todoist personal API token"
              secret
              mono
              autoCapitalize="none"
              autoCorrect={false}
            />

            <Divider />

            <Text style={styles.subGroupHeading}>SangMata (.sg) & Spam Safety (.spam)</Text>
            <FieldInput
              label="SangMata Bot Username"
              value={draft.sangmataBot}
              onChangeText={(v) => setDraft((p) => ({ ...p, sangmataBot: v }))}
              onEndEditing={() =>
                void persistPatch({
                  sangmataBot: draft.sangmataBot.trim().replace(/^@/, '') || 'SangMata_BOT',
                })
              }
              placeholder="SangMata_BOT"
              mono
              autoCapitalize="none"
              autoCorrect={false}
            />

            <View style={styles.rowTwoCol}>
              <FieldInput
                label="Max Spam Count"
                value={maxSpamText}
                onChangeText={setMaxSpamText}
                onEndEditing={() =>
                  void persistPatch({
                    maxSpamCount: Math.max(1, Number.parseInt(maxSpamText.trim(), 10) || 100),
                  })
                }
                keyboardType="number-pad"
                mono
                containerStyle={styles.colHalf}
              />
              <FieldInput
                label="Spam Delay (sec)"
                value={spamDelayText}
                onChangeText={setSpamDelayText}
                onEndEditing={() =>
                  void persistPatch({
                    spamDelay: Math.max(0, Number.parseFloat(spamDelayText.trim()) || 0.5),
                  })
                }
                keyboardType="decimal-pad"
                mono
                containerStyle={styles.colHalf}
              />
            </View>

            <Divider />

            <Text style={styles.subGroupHeading}>Telegram Debug Log Forwarding</Text>
            <FieldInput
              label="Debug Chat ID (0 = disabled)"
              value={debugChatText}
              onChangeText={setDebugChatText}
              onEndEditing={() =>
                void persistPatch({
                  debugChatId: Number.parseInt(debugChatText.trim(), 10) || 0,
                })
              }
              placeholder="0 or -1001234567890"
              keyboardType="numbers-and-punctuation"
              mono
              hint="Forwards buffered runtime logs and online notices to a private Telegram group."
            />
            <ChipSelector<LogLevel>
              label="Debug Log Level"
              options={LOG_LEVELS}
              value={draft.debugLogLevel}
              onChange={(debugLogLevel) => void persistPatch({ debugLogLevel })}
              containerStyle={{ marginBottom: 0 }}
            />
          </Card>
        </View>

        {/* 7. ACCOUNT & ABOUT */}
        <View onLayout={registerSection('account')}>
          <GroupTitle
            icon={<UserCircle size={16} color={colors.sakura} />}
            title="Account & About"
          />
          <Card accent={highlightedSection === 'account' ? 'sakura' : 'none'} style={styles.card}>
            <View style={styles.accountSummaryRow}>
              <Shield size={18} color={colors.lavender} />
              <View style={{ flex: 1 }}>
                <Text style={styles.accountLabel}>{activePreset.label}</Text>
                <Text style={styles.accountMono}>
                  API ID {config.apiId}
                  {profile?.id ? `  •  User ID ${profile.id}` : ''}
                </Text>
              </View>
              <StatusPill label={config.presetId} tone="lavender" compact />
            </View>

            <Divider />

            {/* Session String Export */}
            <Text style={styles.fieldLabelStandalone}>Export Session String</Text>
            <View style={styles.sessionBox}>
              <Text style={styles.sessionText} numberOfLines={sessionRevealed ? 6 : 2} selectable={sessionRevealed}>
                {config.sessionString
                  ? sessionRevealed
                    ? config.sessionString
                    : '••••••••••••••••••••••••••••••••••••••••••••••••'
                  : 'No active session stored'}
              </Text>
              <View style={styles.sessionBtns}>
                <Button
                  label={sessionRevealed ? 'Hide' : 'Reveal'}
                  variant="outline"
                  compact
                  icon={
                    sessionRevealed ? (
                      <EyeOff size={13} color={colors.textSecondary} />
                    ) : (
                      <Eye size={13} color={colors.textSecondary} />
                    )
                  }
                  onPress={() => {
                    haptic.selection();
                    setSessionRevealed((v) => !v);
                  }}
                />
                <Button
                  label={sessionCopied ? 'Copied' : 'Copy Session'}
                  variant="secondary"
                  compact
                  disabled={!config.sessionString}
                  icon={
                    sessionCopied ? (
                      <Check size={13} color={colors.mint} />
                    ) : (
                      <Copy size={13} color={colors.lavender} />
                    )
                  }
                  onPress={handleCopySession}
                />
              </View>
            </View>

            <Button
              label="Sign Out"
              variant="danger"
              icon={<LogOut size={15} color={colors.coral} />}
              onPress={confirmSignOut}
              fullWidth
              style={{ marginTop: spacing.md }}
            />

            <Divider />

            {/* About NekoUB */}
            <View style={styles.aboutRow}>
              <Image
                source={require('../../../assets/splash-icon.png')}
                style={styles.aboutIcon}
                resizeMode="contain"
              />
              <View style={{ flex: 1 }}>
                <View style={styles.aboutTitleRow}>
                  <Text style={styles.aboutTitle}>NekoUB</Text>
                  <StatusPill label="v2.0.0" tone="sakura" compact />
                </View>
                <Text style={styles.aboutTagline}>
                  A cute and powerful Telegram Userbot with a modular plugin system.
                </Text>
              </View>
            </View>
            <View style={styles.creditsBox}>
              <Info size={14} color={colors.textMuted} style={{ marginTop: 2 }} />
              <Text style={styles.creditsText}>
                MIT License • Built with 100% TypeScript & MTProto on Android. Inspired by Ultroid, Catuserbot, UniBorg, Userge, UsergeX, and UltroidX. Nya~
              </Text>
            </View>
          </Card>
        </View>
      </ScrollView>

      {/* AI Provider Add/Edit Modal */}
      <ModalSheet
        visible={providerModalOpen}
        title={editingProviderId ? 'Edit AI Provider' : 'Add AI Provider'}
        subtitle="Any OpenAI-compatible /chat/completions endpoint"
        onClose={() => setProviderModalOpen(false)}
        footer={<Button label="Save Provider" onPress={saveProvider} fullWidth />}
      >
        {!editingProviderId ? (
          <View style={styles.templateRow}>
            {AI_QUICK_TEMPLATES.map((tpl) => (
              <Pressable
                key={tpl.label}
                onPress={() => {
                  haptic.selection();
                  setProvName(tpl.name);
                  setProvUrl(tpl.url);
                  setProvModel(tpl.model);
                }}
                style={styles.miniChip}
              >
                <Text style={styles.miniChipText}>+ {tpl.label}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}

        <FieldInput
          label="Provider Name"
          value={provName}
          onChangeText={setProvName}
          placeholder="OpenRouter"
          error={provError}
        />
        <FieldInput
          label="Base URL"
          value={provUrl}
          onChangeText={setProvUrl}
          placeholder="https://openrouter.ai/api/v1"
          mono
          autoCapitalize="none"
          autoCorrect={false}
        />
        <FieldInput
          label="Model Name"
          value={provModel}
          onChangeText={setProvModel}
          placeholder="google/gemini-2.5-flash"
          mono
          autoCapitalize="none"
          autoCorrect={false}
        />
        <FieldInput
          label="API Key"
          value={provKey}
          onChangeText={setProvKey}
          placeholder="sk-..."
          secret
          mono
          autoCapitalize="none"
          autoCorrect={false}
        />
      </ModalSheet>

      {/* Voice Selector Modal (All 28 Kokoro Voices + Edge) */}
      <ModalSheet
        visible={voiceModalOpen}
        title="Select Default Voice"
        subtitle="28 Kokoro 82M voices + Microsoft Edge TTS"
        onClose={() => setVoiceModalOpen(false)}
      >
        <FieldInput
          value={voiceSearch}
          onChangeText={setVoiceSearch}
          placeholder="Search voice name or accent..."
          autoCapitalize="none"
          autoCorrect={false}
        />

        {(['US English', 'UK English', 'Edge TTS'] as const).map((group) => {
          const items = filteredVoices.filter((v) => v.group === group);
          if (items.length === 0) return null;
          return (
            <View key={group} style={styles.voiceGroup}>
              <Text style={styles.voiceGroupLabel}>{group}</Text>
              <View style={styles.voiceGrid}>
                {items.map((voice) => {
                  const selected = draft.ttsDefaultVoice === voice.id;
                  return (
                    <Pressable
                      key={voice.id}
                      onPress={() => {
                        haptic.selection();
                        void persistPatch({ ttsDefaultVoice: voice.id });
                        setVoiceModalOpen(false);
                      }}
                      style={[
                        styles.voiceChip,
                        selected && styles.voiceChipSelected,
                      ]}
                    >
                      <Text
                        style={[
                          styles.voiceChipText,
                          selected && styles.voiceChipTextSelected,
                        ]}
                      >
                        {voice.label}
                      </Text>
                      {voice.gender ? (
                        <Text style={styles.voiceGender}>{voice.gender}</Text>
                      ) : null}
                    </Pressable>
                  );
                })}
              </View>
            </View>
          );
        })}
      </ModalSheet>
    </SafeAreaView>
  );
}

function GroupTitle({
  icon,
  title,
  right,
}: {
  icon: React.ReactNode;
  title: string;
  right?: React.ReactNode;
}): React.JSX.Element {
  return (
    <View style={styles.groupHeader}>
      <View style={styles.groupHeaderLeft}>
        {icon}
        <Text style={styles.groupHeaderText}>{title}</Text>
      </View>
      {right}
    </View>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.canvas,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.md,
  },
  title: {
    ...typography.h1,
    fontSize: 24,
  },
  subtitle: {
    ...typography.caption,
    marginTop: 2,
  },
  scrollContent: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.xxxl + 16,
  },
  groupHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.sm,
    marginTop: spacing.sm,
    gap: spacing.sm,
  },
  groupHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  groupHeaderText: {
    ...typography.label,
    color: colors.textPrimary,
    fontSize: 12.5,
  },
  card: {
    marginBottom: spacing.lg,
  },
  rowTwoCol: {
    flexDirection: 'row',
    gap: spacing.md,
  },
  colHalf: {
    flex: 1,
  },
  fieldLabelStandalone: {
    fontSize: 12.5,
    fontWeight: '600',
    color: colors.textSecondary,
    marginBottom: 6,
  },
  helperIntro: {
    ...typography.caption,
    marginBottom: spacing.md,
  },
  previewBox: {
    backgroundColor: colors.canvas,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.skyBorder,
    padding: spacing.md,
    marginTop: spacing.xs,
  },
  previewHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.sm,
  },
  previewTitle: {
    fontSize: 12.5,
    fontWeight: '700',
    color: colors.sky,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  previewRow: {
    gap: 3,
  },
  previewLabel: {
    fontSize: 11.5,
    fontWeight: '600',
    color: colors.textMuted,
  },
  previewPackTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  previewUrl: {
    fontFamily: fontMono,
    fontSize: 12,
    color: colors.sakura,
  },
  themePreviewHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    marginBottom: 2,
  },
  themePills: {
    flexDirection: 'row',
    gap: 5,
  },
  miniChip: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: radii.pill,
    backgroundColor: colors.input,
    borderWidth: 1,
    borderColor: colors.border,
  },
  miniChipActive: {
    backgroundColor: colors.sakuraSoft,
    borderColor: colors.sakura,
  },
  miniChipText: {
    fontFamily: fontMono,
    fontSize: 11,
    color: colors.textSecondary,
    fontWeight: '600',
  },
  miniChipTextActive: {
    color: colors.sakura,
  },
  previewWarnBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
    backgroundColor: colors.amberSoft,
    borderRadius: radii.sm,
    padding: spacing.sm,
    marginTop: spacing.sm,
  },
  previewWarnText: {
    flex: 1,
    fontSize: 11.5,
    color: colors.amber,
  },
  emptyInline: {
    backgroundColor: colors.input,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    padding: spacing.md,
  },
  emptyInlineText: {
    ...typography.caption,
    lineHeight: 18,
  },
  providerList: {
    gap: spacing.sm + 2,
  },
  providerCard: {
    backgroundColor: colors.input,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    gap: 4,
  },
  providerTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  providerActions: {
    flexDirection: 'row',
    gap: 6,
  },
  iconBtn: {
    width: 28,
    height: 28,
    borderRadius: radii.sm,
    backgroundColor: colors.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconBtnDisabled: {
    opacity: 0.3,
  },
  providerName: {
    fontSize: 14.5,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  providerMono: {
    fontFamily: fontMono,
    fontSize: 11.5,
    color: colors.lavender,
  },
  providerKey: {
    fontFamily: fontMono,
    fontSize: 11,
    color: colors.textMuted,
  },
  selectorButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.input,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: spacing.md,
    paddingVertical: 12,
    marginBottom: spacing.md,
  },
  selectorValue: {
    fontSize: 14.5,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  selectorSub: {
    fontFamily: fontMono,
    fontSize: 11.5,
    color: colors.textMuted,
    marginTop: 2,
  },
  quickLangRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: -4,
    marginBottom: spacing.md,
  },
  keyChipsWrap: {
    gap: 6,
    marginBottom: spacing.sm + 2,
  },
  keyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.input,
    borderRadius: radii.sm + 2,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    paddingHorizontal: spacing.md,
    paddingVertical: 8,
  },
  keyMask: {
    fontFamily: fontMono,
    fontSize: 12,
    color: colors.textPrimary,
  },
  keyDeleteBtn: {
    padding: 4,
  },
  addKeyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  subGroupHeading: {
    fontSize: 13,
    fontWeight: '700',
    color: colors.lavender,
    marginBottom: spacing.sm + 2,
  },
  accountSummaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  accountLabel: {
    fontSize: 14.5,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  accountMono: {
    fontFamily: fontMono,
    fontSize: 12,
    color: colors.textMuted,
    marginTop: 2,
  },
  sessionBox: {
    backgroundColor: colors.canvas,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    gap: spacing.sm + 2,
  },
  sessionText: {
    fontFamily: fontMono,
    fontSize: 11.5,
    color: colors.textSecondary,
    lineHeight: 17,
  },
  sessionBtns: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  aboutRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginBottom: spacing.md,
  },
  aboutIcon: {
    width: 48,
    height: 48,
    borderRadius: 14,
  },
  aboutTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  aboutTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  aboutTagline: {
    ...typography.caption,
    marginTop: 3,
  },
  creditsBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    backgroundColor: colors.input,
    borderRadius: radii.md,
    padding: spacing.sm + 2,
  },
  creditsText: {
    flex: 1,
    fontSize: 11.5,
    lineHeight: 16.5,
    color: colors.textMuted,
  },
  templateRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginBottom: spacing.md,
  },
  voiceGroup: {
    marginBottom: spacing.md,
  },
  voiceGroupLabel: {
    ...typography.label,
    color: colors.lavender,
    marginBottom: spacing.sm,
  },
  voiceGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  voiceChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: radii.md,
    backgroundColor: colors.input,
    borderWidth: 1,
    borderColor: colors.border,
  },
  voiceChipSelected: {
    backgroundColor: colors.sakuraSoft,
    borderColor: colors.sakura,
  },
  voiceChipText: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.textSecondary,
  },
  voiceChipTextSelected: {
    color: colors.sakura,
  },
  voiceGender: {
    fontFamily: fontMono,
    fontSize: 10,
    color: colors.textMuted,
  },
});
