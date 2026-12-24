import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  ShieldCheck,
  Trash2,
} from 'lucide-react-native';
import type { AiProviderConfig, NekoConfig } from '../../engine/types';
import {
  TTS_VOICES,
  WHISPER_MODELS,
  computeStickerPreview,
  validateSettingsDraft,
  type SettingsFieldKey,
  type SettingsSectionId,
} from '../constants/presets';
import { useEngine } from '../context/EngineContext';
import { Button } from './Button';
import { Divider } from './Card';
import { StatusPill } from './Badge';
import { ChipSelector, FieldInput, SwitchRow } from './Input';
import { colors, fontMono, haptic, maskSecret, radii, spacing, typography } from '../theme';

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

export const CONFIGURABLE_PLUGIN_IDS = new Set([
  'sticker',
  'ai',
  'tts',
  'voice_note',
  'translate',
  'web',
  'todoist',
  'sangmata',
  'spam',
  'exec',
  'eval',
  'help',
]);

export function hasInlinePluginConfig(pluginId: string): boolean {
  return CONFIGURABLE_PLUGIN_IDS.has(pluginId);
}

interface PluginConfigPanelProps {
  pluginId: string;
  onOpenSettingsSection?: (section: SettingsSectionId) => void;
}

/**
 * Inline scrollable configuration panel rendered directly inside a plugin's
 * detail modal sheet. Uses explicit Save / Revert with validation (no auto-save).
 */
export function PluginConfigPanel({
  pluginId,
  onOpenSettingsSection,
}: PluginConfigPanelProps): React.JSX.Element | null {
  const { config, snapshot, updateConfig, resetStickerDefaults } = useEngine();

  const [draft, setDraft] = useState<NekoConfig>(config);
  const [maxSpamText, setMaxSpamText] = useState(String(config.maxSpamCount));
  const [spamDelayText, setSpamDelayText] = useState(String(config.spamDelay));
  const [sampleTheme, setSampleTheme] = useState('anime');
  const [saving, setSaving] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<SettingsFieldKey, string>>>({});
  const [banner, setBanner] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);

  // Groq new key input
  const [newGroqKey, setNewGroqKey] = useState('');
  const [groqKeyError, setGroqKeyError] = useState<string | null>(null);

  // Voice search filter
  const [voiceSearch, setVoiceSearch] = useState('');

  // Inline AI Provider add/edit form (avoids nested Modals on Android)
  const [providerFormOpen, setProviderFormOpen] = useState(false);
  const [editingProviderId, setEditingProviderId] = useState<string | null>(null);
  const [provName, setProvName] = useState('');
  const [provUrl, setProvUrl] = useState('');
  const [provKey, setProvKey] = useState('');
  const [provModel, setProvModel] = useState('');
  const [provError, setProvError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(config);
    setMaxSpamText(String(config.maxSpamCount));
    setSpamDelayText(String(config.spamDelay));
    setFieldErrors({});
    setBanner(null);
    setProviderFormOpen(false);
  }, [pluginId, config]);

  const profile = snapshot.account ?? config.accountProfile;
  const stickerPreview = useMemo(
    () => computeStickerPreview(draft, profile, sampleTheme),
    [draft, profile, sampleTheme],
  );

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

  if (!hasInlinePluginConfig(pluginId)) {
    return null;
  }

  const updateField = <K extends keyof NekoConfig>(field: K, value: NekoConfig[K]) => {
    setDraft((prev) => ({ ...prev, [field]: value }));
    setBanner(null);
    setFieldErrors((prev) => {
      if (!prev[field as SettingsFieldKey]) return prev;
      const next = { ...prev };
      delete next[field as SettingsFieldKey];
      return next;
    });
  };

  const handleRevert = () => {
    haptic.light();
    setDraft(config);
    setMaxSpamText(String(config.maxSpamCount));
    setSpamDelayText(String(config.spamDelay));
    setFieldErrors({});
    setBanner(null);
  };

  const handleSave = async () => {
    const validation = validateSettingsDraft(draft, {
      maxSpamText,
      spamDelayText,
      debugChatText: config.debugChatId ? String(config.debugChatId) : '',
    });

    const relevantFieldsByPlugin: Record<string, SettingsFieldKey[]> = {
      sticker: [
        'stickersetBase',
        'stickersetNameFormat',
        'stickersetTitleFormat',
        'themedStickersetShortname',
        'themedStickersetDisplayName',
      ],
      tts: ['kokoroBaseUrl'],
      voice_note: ['kokoroBaseUrl'],
      translate: ['translateTarget', 'translateApiUrl', 'groqApiUrl'],
      web: ['browserApiUrl'],
      sangmata: ['sangmataBot'],
      spam: ['maxSpamCount', 'spamDelay'],
      help: ['botToken'],
    };

    const relevant = relevantFieldsByPlugin[pluginId] ?? [];
    const relevantErrors = validation.errors.filter((e) => relevant.includes(e.field));
    const nextErrs: Partial<Record<SettingsFieldKey, string>> = {};
    for (const e of relevantErrors) nextErrs[e.field] = e.message;

    if (pluginId === 'web' && !draft.browserApiKey.trim()) {
      nextErrs.browserApiKey = 'Search API Key is required for Web Search.';
    }
    if (pluginId === 'todoist' && !draft.todoistApiToken.trim()) {
      nextErrs.todoistApiToken = 'Todoist API Token is required for Todoist.';
    }

    const errMessages = Object.values(nextErrs).filter((m): m is string => Boolean(m));
    if (errMessages.length > 0) {
      setFieldErrors(nextErrs);
      setBanner({ tone: 'error', text: errMessages.join(' ') });
      haptic.error();
      return;
    }

    setSaving(true);
    try {
      let patch: Partial<NekoConfig> = {};
      if (pluginId === 'sticker') {
        patch = {
          stickersetBase: draft.stickersetBase.trim(),
          stickersetNameFormat: draft.stickersetNameFormat.trim(),
          stickersetTitleFormat: draft.stickersetTitleFormat.trim(),
          themedStickersetShortname: draft.themedStickersetShortname.trim(),
          themedStickersetDisplayName: draft.themedStickersetDisplayName.trim(),
          kangAlwaysShow: draft.kangAlwaysShow,
          kangIgnoreDuplicates: draft.kangIgnoreDuplicates,
        };
      } else if (pluginId === 'ai') {
        patch = { aiSystemPrompt: draft.aiSystemPrompt };
      } else if (pluginId === 'tts' || pluginId === 'voice_note') {
        patch = {
          ttsDefaultVoice: draft.ttsDefaultVoice,
          ttsEdgeVoice: draft.ttsEdgeVoice.trim() || 'en-US-AriaNeural',
          kokoroBaseUrl: draft.kokoroBaseUrl.trim() || 'https://kmohzaid-kokoro-tts.hf.space',
        };
      } else if (pluginId === 'translate') {
        patch = {
          translateTarget: draft.translateTarget.trim() || 'en',
          translateApiUrl:
            draft.translateApiUrl.trim() ||
            'https://translate.googleapis.com/translate_a/single',
          groqApiUrl:
            draft.groqApiUrl.trim() ||
            'https://api.groq.com/openai/v1/audio/transcriptions',
          transcribeModel: draft.transcribeModel.trim() || 'whisper-large-v3',
        };
      } else if (pluginId === 'web') {
        patch = {
          browserApiUrl: draft.browserApiUrl.trim() || 'https://ydc-index.io/v1/search',
          browserApiKeyHeader: draft.browserApiKeyHeader.trim() || 'X-API-Key',
          browserApiKey: draft.browserApiKey.trim(),
        };
      } else if (pluginId === 'todoist') {
        patch = { todoistApiToken: draft.todoistApiToken.trim() };
      } else if (pluginId === 'sangmata') {
        patch = { sangmataBot: draft.sangmataBot.trim().replace(/^@/, '') };
      } else if (pluginId === 'spam') {
        patch = {
          maxSpamCount: validation.parsed.maxSpamCount,
          spamDelay: validation.parsed.spamDelay,
        };
      } else if (pluginId === 'exec') {
        patch = { allowShellExec: draft.allowShellExec };
      } else if (pluginId === 'help') {
        patch = { botToken: draft.botToken.trim() };
      }

      const saved = await updateConfig(patch);
      setDraft(saved);
      setMaxSpamText(String(saved.maxSpamCount));
      setSpamDelayText(String(saved.spamDelay));
      setFieldErrors({});
      haptic.success();
      setBanner({ tone: 'success', text: 'Plugin configuration saved.' });
    } catch (err) {
      haptic.error();
      setBanner({
        tone: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSaving(false);
    }
  };

  // AI provider helpers
  const openAddProvider = () => {
    setEditingProviderId(null);
    setProvName('');
    setProvUrl('');
    setProvKey('');
    setProvModel('');
    setProvError(null);
    setProviderFormOpen(true);
  };

  const openEditProvider = (provider: AiProviderConfig) => {
    setEditingProviderId(provider.id);
    setProvName(provider.name);
    setProvUrl(provider.url);
    setProvKey(provider.apiKey);
    setProvModel(provider.model);
    setProvError(null);
    setProviderFormOpen(true);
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

    const nextList = [...config.aiProviders];
    if (editingProviderId) {
      const idx = nextList.findIndex((p) => p.id === editingProviderId);
      if (idx >= 0) {
        nextList[idx] = { id: editingProviderId, name, url, apiKey: provKey.trim(), model };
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
    await updateConfig({ aiProviders: nextList });
    haptic.success();
    setProviderFormOpen(false);
    setBanner({
      tone: 'success',
      text: editingProviderId ? `Updated ${name}.` : `Added ${name}.`,
    });
  };

  const moveProvider = async (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= config.aiProviders.length) return;
    const next = [...config.aiProviders];
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item);
    haptic.selection();
    await updateConfig({ aiProviders: next });
  };

  const deleteProvider = (provider: AiProviderConfig) => {
    Alert.alert('Remove AI Provider', `Delete "${provider.name}" from failover list?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: async () => {
          const next = config.aiProviders.filter((p) => p.id !== provider.id);
          haptic.medium();
          await updateConfig({ aiProviders: next });
        },
      },
    ]);
  };

  // Groq key helpers
  const addGroqKey = async () => {
    const k = newGroqKey.trim();
    if (!k) {
      setGroqKeyError('Enter a Groq API key (e.g. gsk_...) first.');
      haptic.warning();
      return;
    }
    setGroqKeyError(null);
    if (config.groqApiKeys.includes(k)) {
      setNewGroqKey('');
      return;
    }
    const next = [...config.groqApiKeys, k];
    setNewGroqKey('');
    haptic.success();
    await updateConfig({ groqApiKeys: next });
    setBanner({ tone: 'success', text: `Added Groq key (${next.length} total).` });
  };

  const removeGroqKey = async (idx: number) => {
    const next = config.groqApiKeys.filter((_, i) => i !== idx);
    haptic.light();
    await updateConfig({ groqApiKeys: next });
  };

  const showSaveRow = pluginId !== 'eval';

  return (
    <View style={styles.container}>
      <View style={styles.headerRow}>
        <Text style={styles.heading}>Configuration</Text>
        {pluginId === 'sticker' ? (
          <Button
            label="Reset Defaults"
            variant="outline"
            compact
            icon={<RotateCcw size={12} color={colors.textSecondary} />}
            onPress={async () => {
              haptic.medium();
              const reset = await resetStickerDefaults();
              setDraft((prev) => ({
                ...prev,
                stickersetBase: reset.stickersetBase,
                stickersetNameFormat: reset.stickersetNameFormat,
                stickersetTitleFormat: reset.stickersetTitleFormat,
                themedStickersetShortname: reset.themedStickersetShortname,
                themedStickersetDisplayName: reset.themedStickersetDisplayName,
              }));
              setBanner({ tone: 'success', text: 'Sticker defaults reset from Telegram profile.' });
            }}
          />
        ) : null}
      </View>

      {banner ? (
        <View
          style={[
            styles.banner,
            banner.tone === 'error' ? styles.bannerError : styles.bannerSuccess,
          ]}
        >
          {banner.tone === 'error' ? (
            <AlertCircle size={15} color={colors.coral} />
          ) : (
            <CheckCircle2 size={15} color={colors.mint} />
          )}
          <Text
            style={[
              styles.bannerText,
              { color: banner.tone === 'error' ? colors.coral : colors.mint },
            ]}
          >
            {banner.text}
          </Text>
        </View>
      ) : null}

      <View style={styles.card}>
        {/* STICKER (.kang) */}
        {pluginId === 'sticker' ? (
          <>
            <SwitchRow
              title="Always send after kang (-s)"
              description="Automatically send the newly kanged sticker as a reply without typing -s."
              value={draft.kangAlwaysShow}
              onValueChange={(v) => updateField('kangAlwaysShow', v)}
            />
            <Divider />
            <SwitchRow
              title="Ignore duplicate check by default"
              description="Skip scanning existing packs for duplicate stickers on .kang (same as -d)."
              value={draft.kangIgnoreDuplicates}
              onValueChange={(v) => updateField('kangIgnoreDuplicates', v)}
            />
            <Divider />

            <FieldInput
              label="Pack Base Name"
              value={draft.stickersetBase}
              onChangeText={(v) => updateField('stickersetBase', v)}
              placeholder={stickerPreview.effectiveBase}
              hint="Auto-populated from your Telegram @username or name when blank."
            />
            <FieldInput
              label="Regular Pack Short Name Format"
              value={draft.stickersetNameFormat}
              onChangeText={(v) => updateField('stickersetNameFormat', v)}
              error={fieldErrors.stickersetNameFormat}
              placeholder="{user_id}_vol{index}"
              hint="Must include {index} when customized."
              mono
              autoCapitalize="none"
              autoCorrect={false}
            />
            <FieldInput
              label="Regular Pack Title Format"
              value={draft.stickersetTitleFormat}
              onChangeText={(v) => updateField('stickersetTitleFormat', v)}
              error={fieldErrors.stickersetTitleFormat}
              placeholder="{base}'s Pack Vol. {index}"
              hint="Must include {index} when customized."
            />
            <FieldInput
              label="Themed Pack Short Name Format"
              value={draft.themedStickersetShortname}
              onChangeText={(v) => updateField('themedStickersetShortname', v)}
              error={fieldErrors.themedStickersetShortname}
              placeholder="{user_id}_{suffix}_vol{index}"
              hint="Must include both {suffix} and {index}."
              mono
              autoCapitalize="none"
              autoCorrect={false}
            />
            <FieldInput
              label="Themed Pack Title Format"
              value={draft.themedStickersetDisplayName}
              onChangeText={(v) => updateField('themedStickersetDisplayName', v)}
              error={fieldErrors.themedStickersetDisplayName}
              placeholder="{base}'s {suffix} Pack Vol. {index}"
              hint="Placeholders: {user_id}, {first_name}, {username}, {base}, {suffix}, {index}"
            />

            <View style={styles.previewBox}>
              <View style={styles.previewHeader}>
                <Text style={styles.previewTitle}>Live Pack Preview</Text>
                <StatusPill label="Real-time" tone="sky" compact />
              </View>
              <Text style={styles.previewLabel}>Regular (.kang)</Text>
              <Text style={styles.previewPackTitle}>{stickerPreview.regularTitle}</Text>
              <Text style={styles.previewUrl}>{stickerPreview.regularUrl}</Text>
              <Divider style={{ marginVertical: spacing.sm }} />
              <View style={styles.themeRow}>
                <Text style={styles.previewLabel}>Themed (-t {sampleTheme})</Text>
                <View style={styles.chipRow}>
                  {['anime', 'memes', 'cats'].map((t) => (
                    <Pressable
                      key={t}
                      onPress={() => {
                        haptic.selection();
                        setSampleTheme(t);
                      }}
                      style={[styles.miniChip, sampleTheme === t && styles.miniChipActive]}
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
              {stickerPreview.warnings.length > 0 ? (
                <View style={styles.warnBox}>
                  <AlertTriangle size={13} color={colors.amber} />
                  <Text style={styles.warnText}>{stickerPreview.warnings.join(' ')}</Text>
                </View>
              ) : null}
            </View>
          </>
        ) : null}

        {/* AI (.ai) */}
        {pluginId === 'ai' ? (
          <>
            <View style={styles.subHeader}>
              <Text style={styles.subTitle}>Failover Providers ({config.aiProviders.length})</Text>
              <Button
                label={providerFormOpen ? 'Cancel' : 'Add Provider'}
                variant="secondary"
                compact
                icon={<Plus size={12} color={colors.lavender} />}
                onPress={() => (providerFormOpen ? setProviderFormOpen(false) : openAddProvider())}
              />
            </View>

            {providerFormOpen ? (
              <View style={styles.inlineForm}>
                {!editingProviderId ? (
                  <View style={styles.chipRowWrap}>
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
                <Button
                  label={editingProviderId ? 'Update Provider' : 'Save Provider'}
                  onPress={saveProvider}
                  compact
                  fullWidth
                />
              </View>
            ) : null}

            {config.aiProviders.length === 0 ? (
              <Text style={styles.emptyCaption}>
                No AI providers configured yet. Add OpenRouter, Groq, OpenAI, or any OpenAI-compatible endpoint.
              </Text>
            ) : (
              <View style={styles.listGap}>
                {config.aiProviders.map((prov, index) => (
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
                          <ArrowUp size={13} color={colors.textSecondary} />
                        </Pressable>
                        <Pressable
                          onPress={() => void moveProvider(index, 1)}
                          disabled={index === config.aiProviders.length - 1}
                          style={[
                            styles.iconBtn,
                            index === config.aiProviders.length - 1 && styles.iconBtnDisabled,
                          ]}
                        >
                          <ArrowDown size={13} color={colors.textSecondary} />
                        </Pressable>
                        <Pressable onPress={() => openEditProvider(prov)} style={styles.iconBtn}>
                          <Pencil size={13} color={colors.lavender} />
                        </Pressable>
                        <Pressable
                          onPress={() => deleteProvider(prov)}
                          style={[styles.iconBtn, { backgroundColor: colors.coralSoft }]}
                        >
                          <Trash2 size={13} color={colors.coral} />
                        </Pressable>
                      </View>
                    </View>
                    <Text style={styles.providerName}>{prov.name}</Text>
                    <Text style={styles.providerMono} numberOfLines={1}>
                      {prov.model} • {prov.url}
                    </Text>
                    <Text style={styles.providerKey}>
                      Key: {prov.apiKey ? maskSecret(prov.apiKey) : 'None'}
                    </Text>
                  </View>
                ))}
              </View>
            )}

            <Divider />

            <FieldInput
              label="Default System Prompt"
              value={draft.aiSystemPrompt}
              onChangeText={(v) => updateField('aiSystemPrompt', v)}
              placeholder="You are a helpful, concise assistant."
              multiline
              containerStyle={{ marginBottom: 0 }}
            />
          </>
        ) : null}

        {/* TTS & VOICE (.say, .vn) */}
        {pluginId === 'tts' || pluginId === 'voice_note' ? (
          <>
            <FieldInput
              label="Filter Default Voice (28 Kokoro + Edge)"
              value={voiceSearch}
              onChangeText={setVoiceSearch}
              placeholder="Search voice name (e.g. adam, heart, edge)..."
              autoCapitalize="none"
              autoCorrect={false}
            />
            <View style={styles.chipRowWrap}>
              {filteredVoices.map((voice) => {
                const selected = draft.ttsDefaultVoice === voice.id;
                return (
                  <Pressable
                    key={voice.id}
                    onPress={() => {
                      haptic.selection();
                      updateField('ttsDefaultVoice', voice.id);
                    }}
                    style={[styles.miniChip, selected && styles.miniChipActive]}
                  >
                    <Text
                      style={[
                        styles.miniChipText,
                        selected && styles.miniChipTextActive,
                      ]}
                    >
                      {voice.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <Divider />

            <FieldInput
              label="Edge TTS Voice"
              value={draft.ttsEdgeVoice}
              onChangeText={(v) => updateField('ttsEdgeVoice', v)}
              placeholder="en-US-AriaNeural"
              mono
              autoCapitalize="none"
              autoCorrect={false}
            />
            <FieldInput
              label="Kokoro Space URL"
              value={draft.kokoroBaseUrl}
              onChangeText={(v) => updateField('kokoroBaseUrl', v)}
              error={fieldErrors.kokoroBaseUrl}
              placeholder="https://kmohzaid-kokoro-tts.hf.space"
              mono
              autoCapitalize="none"
              autoCorrect={false}
              containerStyle={{ marginBottom: 0 }}
            />
          </>
        ) : null}

        {/* TRANSLATE (.tr) */}
        {pluginId === 'translate' ? (
          <>
            <FieldInput
              label="Default Target Language"
              value={draft.translateTarget}
              onChangeText={(v) => updateField('translateTarget', v)}
              error={fieldErrors.translateTarget}
              placeholder="en"
              mono
              autoCapitalize="none"
              autoCorrect={false}
            />
            <View style={styles.chipRowWrap}>
              {QUICK_LANGS.map((lang) => (
                <Pressable
                  key={lang}
                  onPress={() => {
                    haptic.selection();
                    updateField('translateTarget', lang);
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
              onChangeText={(v) => updateField('translateApiUrl', v)}
              error={fieldErrors.translateApiUrl}
              mono
              autoCapitalize="none"
              autoCorrect={false}
            />

            <Divider />

            <FieldInput
              label="Groq Whisper API URL"
              value={draft.groqApiUrl}
              onChangeText={(v) => updateField('groqApiUrl', v)}
              error={fieldErrors.groqApiUrl}
              mono
              autoCapitalize="none"
              autoCorrect={false}
            />
            <ChipSelector<string>
              label="Whisper Transcription Model"
              options={WHISPER_MODELS}
              value={draft.transcribeModel}
              onChange={(m) => updateField('transcribeModel', m)}
            />

            <Text style={styles.subTitle}>
              Groq API Keys ({config.groqApiKeys.length} configured)
            </Text>
            <Text style={[styles.emptyCaption, { marginBottom: spacing.xs }]}>
              Optional for text translation (uses Google Translate). Required if you want .tr to transcribe replied voice notes.
            </Text>
            {config.groqApiKeys.length > 0 ? (
              <View style={styles.listGap}>
                {config.groqApiKeys.map((key, idx) => (
                  <View key={`${idx}-${key.slice(-4)}`} style={styles.keyRow}>
                    <Text style={styles.keyMask}>
                      #{idx + 1} {maskSecret(key)}
                    </Text>
                    <Pressable onPress={() => void removeGroqKey(idx)} hitSlop={8}>
                      <Trash2 size={14} color={colors.coral} />
                    </Pressable>
                  </View>
                ))}
              </View>
            ) : null}
            <View style={styles.addKeyRow}>
              <FieldInput
                value={newGroqKey}
                onChangeText={(v) => {
                  setNewGroqKey(v);
                  if (groqKeyError) setGroqKeyError(null);
                }}
                placeholder="gsk_..."
                error={groqKeyError}
                secret
                mono
                autoCapitalize="none"
                autoCorrect={false}
                containerStyle={{ flex: 1, marginBottom: 0 }}
              />
              <Button label="Add" variant="secondary" compact onPress={addGroqKey} />
            </View>
          </>
        ) : null}

        {/* WEB (.web) */}
        {pluginId === 'web' ? (
          <>
            <FieldInput
              label="Search API URL"
              value={draft.browserApiUrl}
              onChangeText={(v) => updateField('browserApiUrl', v)}
              error={fieldErrors.browserApiUrl}
              mono
              autoCapitalize="none"
              autoCorrect={false}
            />
            <FieldInput
              label="API Key Header"
              value={draft.browserApiKeyHeader}
              onChangeText={(v) => updateField('browserApiKeyHeader', v)}
              placeholder="X-API-Key"
              mono
              autoCapitalize="none"
            />
            <FieldInput
              label="Search API Key (Required)"
              value={draft.browserApiKey}
              onChangeText={(v) => updateField('browserApiKey', v)}
              error={fieldErrors.browserApiKey}
              placeholder="Required API key"
              secret
              mono
              autoCapitalize="none"
              containerStyle={{ marginBottom: 0 }}
            />
          </>
        ) : null}

        {/* TODOIST (.todo) */}
        {pluginId === 'todoist' ? (
          <FieldInput
            label="Todoist API Token (Required)"
            value={draft.todoistApiToken}
            onChangeText={(v) => updateField('todoistApiToken', v)}
            error={fieldErrors.todoistApiToken}
            placeholder="Paste Todoist personal API token"
            secret
            mono
            autoCapitalize="none"
            autoCorrect={false}
            containerStyle={{ marginBottom: 0 }}
          />
        ) : null}

        {/* SANGMATA (.sg) */}
        {pluginId === 'sangmata' ? (
          <FieldInput
            label="SangMata Bot Username"
            value={draft.sangmataBot}
            onChangeText={(v) => updateField('sangmataBot', v)}
            error={fieldErrors.sangmataBot}
            placeholder="SangMata_BOT"
            mono
            autoCapitalize="none"
            autoCorrect={false}
            containerStyle={{ marginBottom: 0 }}
          />
        ) : null}

        {/* SPAM (.spam) */}
        {pluginId === 'spam' ? (
          <View style={styles.rowTwoCol}>
            <FieldInput
              label="Max Spam Count"
              value={maxSpamText}
              onChangeText={(v) => setMaxSpamText(v)}
              error={fieldErrors.maxSpamCount}
              keyboardType="number-pad"
              mono
              containerStyle={{ flex: 1, marginBottom: 0 }}
            />
            <FieldInput
              label="Spam Delay (sec)"
              value={spamDelayText}
              onChangeText={(v) => setSpamDelayText(v)}
              error={fieldErrors.spamDelay}
              keyboardType="decimal-pad"
              mono
              containerStyle={{ flex: 1, marginBottom: 0 }}
            />
          </View>
        ) : null}

        {/* EXEC (.exec) */}
        {pluginId === 'exec' ? (
          <>
            <SwitchRow
              title="Allow Shell .exec Commands"
              description="Permit owner & sudoers to execute Android shell commands via .exec."
              value={draft.allowShellExec}
              onValueChange={(v) => updateField('allowShellExec', v)}
            />
            {onOpenSettingsSection ? (
              <Button
                label="Manage All Files Access Permission"
                variant="outline"
                compact
                icon={<ShieldCheck size={13} color={colors.mint} />}
                onPress={() => onOpenSettingsSection('permissions')}
                fullWidth
                style={{ marginTop: spacing.md }}
              />
            ) : null}
          </>
        ) : null}

        {/* EVAL (.eval) */}
        {pluginId === 'eval' ? (
          <>
            <Text style={styles.emptyCaption}>
              Powered by embedded CPython 3.12 (Chaquopy). Grant All Files Access if your Python scripts read or write files under /storage/emulated/0.
            </Text>
            {onOpenSettingsSection ? (
              <Button
                label="Manage All Files Access Permission"
                variant="secondary"
                compact
                icon={<ShieldCheck size={13} color={colors.mint} />}
                onPress={() => onOpenSettingsSection('permissions')}
                fullWidth
                style={{ marginTop: spacing.sm }}
              />
            ) : null}
          </>
        ) : null}

        {/* HELP (.help) */}
        {pluginId === 'help' ? (
          <FieldInput
            label="Optional Assistant Bot Token"
            value={draft.botToken}
            onChangeText={(v) => updateField('botToken', v)}
            error={fieldErrors.botToken}
            placeholder="123456:ABC-DEF... (leave empty if unused)"
            hint="Enables interactive inline .help button menus via @BotFather."
            mono
            secret
            autoCapitalize="none"
            autoCorrect={false}
            containerStyle={{ marginBottom: 0 }}
          />
        ) : null}

        {showSaveRow ? (
          <View style={styles.actionRow}>
            <Button
              label="Revert"
              variant="outline"
              compact
              icon={<RotateCcw size={13} color={colors.textSecondary} />}
              onPress={handleRevert}
              style={{ flex: 1 }}
            />
            <Button
              label="Save Config"
              variant="primary"
              compact
              loading={saving}
              icon={<Save size={13} color={colors.textInverse} />}
              onPress={handleSave}
              style={{ flex: 1.5 }}
            />
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    marginTop: spacing.lg,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.sm,
  },
  heading: {
    ...typography.label,
    color: colors.sakura,
  },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: radii.md,
    borderWidth: 1,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    marginBottom: spacing.sm,
  },
  bannerError: {
    backgroundColor: colors.coralSoft,
    borderColor: colors.coralBorder,
  },
  bannerSuccess: {
    backgroundColor: colors.mintSoft,
    borderColor: colors.mintBorder,
  },
  bannerText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '600',
  },
  card: {
    backgroundColor: colors.input,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
  },
  subHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.sm,
  },
  subTitle: {
    fontSize: 12.5,
    fontWeight: '700',
    color: colors.lavender,
    marginBottom: spacing.xs,
  },
  emptyCaption: {
    ...typography.caption,
    lineHeight: 18,
  },
  inlineForm: {
    backgroundColor: colors.canvas,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.sakuraBorder,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  listGap: {
    gap: spacing.sm,
    marginBottom: spacing.sm,
  },
  providerCard: {
    backgroundColor: colors.canvas,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.sm + 2,
    gap: 3,
  },
  providerTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 2,
  },
  providerActions: {
    flexDirection: 'row',
    gap: 5,
  },
  iconBtn: {
    width: 26,
    height: 26,
    borderRadius: radii.sm,
    backgroundColor: colors.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconBtnDisabled: {
    opacity: 0.3,
  },
  providerName: {
    fontSize: 13.5,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  providerMono: {
    fontFamily: fontMono,
    fontSize: 11,
    color: colors.lavender,
  },
  providerKey: {
    fontFamily: fontMono,
    fontSize: 11,
    color: colors.textMuted,
  },
  keyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.canvas,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: 7,
  },
  keyMask: {
    fontFamily: fontMono,
    fontSize: 11.5,
    color: colors.textPrimary,
  },
  addKeyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  rowTwoCol: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  previewBox: {
    backgroundColor: colors.canvas,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.skyBorder,
    padding: spacing.sm + 2,
    marginTop: spacing.xs,
  },
  previewHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 6,
  },
  previewTitle: {
    fontSize: 11.5,
    fontWeight: '700',
    color: colors.sky,
    textTransform: 'uppercase',
  },
  previewLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: colors.textMuted,
  },
  previewPackTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  previewUrl: {
    fontFamily: fontMono,
    fontSize: 11.5,
    color: colors.sakura,
  },
  themeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 2,
  },
  chipRow: {
    flexDirection: 'row',
    gap: 5,
  },
  chipRowWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginBottom: spacing.sm,
  },
  miniChip: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radii.pill,
    backgroundColor: colors.card,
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
  warnBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
    backgroundColor: colors.amberSoft,
    borderRadius: radii.sm,
    padding: spacing.xs + 2,
    marginTop: spacing.xs,
  },
  warnText: {
    flex: 1,
    fontSize: 11,
    color: colors.amber,
  },
  actionRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.md,
  },
});
