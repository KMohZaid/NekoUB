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
import Constants from 'expo-constants';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  BatteryCharging,
  Bell,
  Bot,
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  Globe,
  Image as ImageIcon,
  Info,
  Languages,
  LogOut,
  Mic,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Shield,
  ShieldCheck,
  Sliders,
  Sticker,
  Trash2,
  Upload,
  UserCircle,
  X,
} from 'lucide-react-native';
import type { AiProviderConfig, LogLevel, NekoConfig, ParseMode } from '../../engine/types';
import {
  LOG_LEVELS,
  PARSE_MODES,
  TTS_VOICES,
  WHISPER_MODELS,
  computeDirtySettingsKeys,
  computeStickerPreview,
  exportSettingsToJson,
  getPresetOption,
  parseImportedSettingsJson,
  validateSettingsDraft,
  type SettingsFieldKey,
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

interface FloatingAlertState {
  tone: 'error' | 'success';
  title: string;
  messages: string[];
  targetSection?: SettingsSectionId;
}

export function SettingsScreen(): React.JSX.Element {
  const {
    config,
    snapshot,
    permissions,
    updateConfig,
    resetStickerDefaults,
    signOut,
    requestAllFilesAccess,
    requestMediaPermissions,
    requestNotificationsPermission,
    requestBatteryExemption,
    openAppSettings,
    settingsTargetSection,
    jumpToSettingsSection,
  } = useEngine();

  const scrollRef = useRef<ScrollView | null>(null);
  const sectionOffsets = useRef<Partial<Record<SettingsSectionId, number>>>({});
  const alertTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevConfigRef = useRef<NekoConfig>(config);

  const [highlightedSection, setHighlightedSection] = useState<SettingsSectionId | null>(null);

  // Local draft state — NO auto-save on typing/blur; explicit Save or per-field Revert only
  const [draft, setDraft] = useState<NekoConfig>(config);
  const [maxSpamText, setMaxSpamText] = useState(String(config.maxSpamCount));
  const [spamDelayText, setSpamDelayText] = useState(String(config.spamDelay));
  const [debugChatText, setDebugChatText] = useState(config.debugChatId ? String(config.debugChatId) : '');
  const [sampleTheme, setSampleTheme] = useState('anime');
  const [saving, setSaving] = useState(false);

  // Validation errors & floating popup alert
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<SettingsFieldKey, string>>>({});
  const [floatingAlert, setFloatingAlert] = useState<FloatingAlertState | null>(null);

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

  // Account Session reveal/copy & Settings JSON Backup
  const [sessionRevealed, setSessionRevealed] = useState(false);
  const [sessionCopied, setSessionCopied] = useState(false);
  const [settingsCopied, setSettingsCopied] = useState(false);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [importJsonText, setImportJsonText] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    return () => {
      if (alertTimerRef.current) clearTimeout(alertTimerRef.current);
    };
  }, []);

  // Merge external config changes into draft WITHOUT clobbering unrelated unsaved edits
  useEffect(() => {
    const prev = prevConfigRef.current;
    prevConfigRef.current = config;

    setDraft((currentDraft) => {
      const merged: NekoConfig = { ...currentDraft };
      // Always sync list/account metadata fields managed outside inline text inputs
      merged.aiProviders = config.aiProviders;
      merged.groqApiKeys = config.groqApiKeys;
      merged.accountProfile = config.accountProfile;
      merged.sessionString = config.sessionString;
      merged.enabledPlugins = config.enabledPlugins;

      const syncKeys = [
        'cmdPrefix',
        'delegatedPrefix',
        'parseMode',
        'clientName',
        'autoStartOnBoot',
        'aggressiveKeepAlive',
        'allowShellExec',
        'botToken',
        'stickersetBase',
        'stickersetNameFormat',
        'stickersetTitleFormat',
        'themedStickersetShortname',
        'themedStickersetDisplayName',
        'aiSystemPrompt',
        'ttsDefaultVoice',
        'ttsEdgeVoice',
        'kokoroBaseUrl',
        'translateTarget',
        'translateApiUrl',
        'groqApiUrl',
        'transcribeModel',
        'browserApiUrl',
        'browserApiKeyHeader',
        'browserApiKey',
        'todoistApiToken',
        'sangmataBot',
        'debugLogLevel',
      ] as const;

      for (const key of syncKeys) {
        if (currentDraft[key] === prev[key]) {
          (merged as unknown as Record<string, unknown>)[key] = config[key];
        }
      }
      return merged;
    });

    setMaxSpamText((cur) =>
      cur.trim() === String(prev.maxSpamCount) ? String(config.maxSpamCount) : cur,
    );
    setSpamDelayText((cur) =>
      cur.trim() === String(prev.spamDelay) ? String(config.spamDelay) : cur,
    );
    setDebugChatText((cur) => {
      const prevStr = prev.debugChatId ? String(prev.debugChatId) : '';
      return cur.trim() === prevStr ? (config.debugChatId ? String(config.debugChatId) : '') : cur;
    });
  }, [config]);

  const scrollToSection = useCallback((target: SettingsSectionId) => {
    setHighlightedSection(target);
    const y = sectionOffsets.current[target];
    if (typeof y === 'number') {
      scrollRef.current?.scrollTo({ y: Math.max(0, y - 16), animated: true });
    }
    setTimeout(() => setHighlightedSection((cur) => (cur === target ? null : cur)), 2400);
  }, []);

  // Smooth jump to requested section from PluginsScreen "Configure Plugin"
  useEffect(() => {
    if (!settingsTargetSection) return;
    const target = settingsTargetSection;
    scrollToSection(target);
    jumpToSettingsSection(null);
  }, [settingsTargetSection, jumpToSettingsSection, scrollToSection]);

  const dismissFloatingAlert = useCallback(() => {
    if (alertTimerRef.current) {
      clearTimeout(alertTimerRef.current);
      alertTimerRef.current = null;
    }
    setFloatingAlert(null);
  }, []);

  const showFloatingAlert = useCallback(
    (next: FloatingAlertState, autoHideMs?: number) => {
      if (alertTimerRef.current) {
        clearTimeout(alertTimerRef.current);
        alertTimerRef.current = null;
      }
      setFloatingAlert(next);
      if (autoHideMs && autoHideMs > 0) {
        alertTimerRef.current = setTimeout(() => {
          alertTimerRef.current = null;
          setFloatingAlert(null);
        }, autoHideMs);
      }
    },
    [],
  );

  const numericDraft = useMemo(
    () => ({ maxSpamText, spamDelayText, debugChatText }),
    [maxSpamText, spamDelayText, debugChatText],
  );

  const dirtyKeys = useMemo(
    () => computeDirtySettingsKeys(draft, config, numericDraft),
    [draft, config, numericDraft],
  );
  const dirtyCount = dirtyKeys.size;

  const clearFieldError = useCallback((field: SettingsFieldKey) => {
    setFieldErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  }, []);

  const updateField = useCallback(
    <K extends keyof NekoConfig>(field: K, value: NekoConfig[K]) => {
      setDraft((prev) => ({ ...prev, [field]: value }));
      clearFieldError(field as SettingsFieldKey);
    },
    [clearFieldError],
  );

  const revertField = useCallback(
    (field: SettingsFieldKey) => {
      clearFieldError(field);
      if (field === 'maxSpamCount') {
        setMaxSpamText(String(config.maxSpamCount));
        return;
      }
      if (field === 'spamDelay') {
        setSpamDelayText(String(config.spamDelay));
        return;
      }
      if (field === 'debugChatId') {
        setDebugChatText(config.debugChatId ? String(config.debugChatId) : '');
        return;
      }
      setDraft((prev) => ({
        ...prev,
        [field]: config[field],
      }));
    },
    [config, clearFieldError],
  );

  const handleDiscardAll = useCallback(() => {
    haptic.medium();
    setDraft(config);
    setMaxSpamText(String(config.maxSpamCount));
    setSpamDelayText(String(config.spamDelay));
    setDebugChatText(config.debugChatId ? String(config.debugChatId) : '');
    setFieldErrors({});
    dismissFloatingAlert();
  }, [config, dismissFloatingAlert]);

  const handleSaveAllFields = async () => {
    const validation = validateSettingsDraft(draft, numericDraft);
    if (!validation.valid) {
      setFieldErrors(validation.fieldErrors);
      haptic.error();
      const firstSection = validation.errors[0]?.section;
      showFloatingAlert({
        tone: 'error',
        title:
          validation.errors.length === 1
            ? 'Cannot save — invalid setting'
            : `Cannot save — ${validation.errors.length} invalid settings`,
        messages: validation.errors.map((e) => e.message),
        targetSection: firstSection,
      });
      if (firstSection) {
        scrollToSection(firstSection);
      }
      return;
    }

    setFieldErrors({});
    setSaving(true);
    try {
      const nextPatch: Partial<NekoConfig> = {
        cmdPrefix: draft.cmdPrefix.trim(),
        delegatedPrefix: draft.delegatedPrefix.trim(),
        parseMode: draft.parseMode,
        clientName: draft.clientName.trim(),
        autoStartOnBoot: draft.autoStartOnBoot,
        aggressiveKeepAlive: draft.aggressiveKeepAlive,
        allowShellExec: draft.allowShellExec,
        botToken: draft.botToken.trim(),
        stickersetBase: draft.stickersetBase.trim(),
        stickersetNameFormat: draft.stickersetNameFormat.trim(),
        stickersetTitleFormat: draft.stickersetTitleFormat.trim(),
        themedStickersetShortname: draft.themedStickersetShortname.trim(),
        themedStickersetDisplayName: draft.themedStickersetDisplayName.trim(),
        aiSystemPrompt: draft.aiSystemPrompt,
        ttsDefaultVoice: draft.ttsDefaultVoice,
        ttsEdgeVoice: draft.ttsEdgeVoice.trim() || 'en-US-AriaNeural',
        kokoroBaseUrl: draft.kokoroBaseUrl.trim() || 'https://kmohzaid-kokoro-tts.hf.space',
        translateApiUrl:
          draft.translateApiUrl.trim() ||
          'https://translate.googleapis.com/translate_a/single',
        translateTarget: draft.translateTarget.trim(),
        groqApiUrl:
          draft.groqApiUrl.trim() ||
          'https://api.groq.com/openai/v1/audio/transcriptions',
        transcribeModel: draft.transcribeModel.trim() || 'whisper-large-v3',
        browserApiUrl: draft.browserApiUrl.trim() || 'https://ydc-index.io/v1/search',
        browserApiKey: draft.browserApiKey.trim(),
        browserApiKeyHeader: draft.browserApiKeyHeader.trim() || 'X-API-Key',
        todoistApiToken: draft.todoistApiToken.trim(),
        sangmataBot: draft.sangmataBot.trim().replace(/^@/, ''),
        maxSpamCount: validation.parsed.maxSpamCount,
        spamDelay: validation.parsed.spamDelay,
        debugChatId: validation.parsed.debugChatId,
        debugLogLevel: draft.debugLogLevel,
      };

      const saved = await updateConfig(nextPatch);
      setDraft(saved);
      setMaxSpamText(String(saved.maxSpamCount));
      setSpamDelayText(String(saved.spamDelay));
      setDebugChatText(saved.debugChatId ? String(saved.debugChatId) : '');
      haptic.success();
      showFloatingAlert(
        {
          tone: 'success',
          title: 'Settings saved',
          messages: ['Your updated configuration is now active.'],
        },
        2400,
      );
    } catch (err) {
      haptic.error();
      showFloatingAlert({
        tone: 'error',
        title: 'Failed to save settings',
        messages: [err instanceof Error ? err.message : String(err)],
      });
    } finally {
      setSaving(false);
    }
  };

  // Sticker Live Preview
  const profile = snapshot.account ?? config.accountProfile;
  const stickerPreview = useMemo(
    () => computeStickerPreview(draft, profile, sampleTheme),
    [draft, profile, sampleTheme],
  );

  // AI Provider CRUD + Reorder (explicit modal / action buttons)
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

    const nextList = [...config.aiProviders];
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

    await updateConfig({ aiProviders: nextList });
    haptic.success();
    setProviderModalOpen(false);
    showFloatingAlert(
      {
        tone: 'success',
        title: editingProviderId ? 'AI provider updated' : 'AI provider added',
        messages: [`${name} (${model})`],
      },
      2200,
    );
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

  // Groq multi-key list
  const addGroqKey = async () => {
    const k = newGroqKey.trim();
    if (!k) return;
    if (config.groqApiKeys.includes(k)) {
      setNewGroqKey('');
      return;
    }
    const next = [...config.groqApiKeys, k];
    setNewGroqKey('');
    haptic.success();
    await updateConfig({ groqApiKeys: next });
    showFloatingAlert(
      {
        tone: 'success',
        title: 'Groq API key added',
        messages: [`${next.length} key(s) configured for transcription rotation.`],
      },
      2000,
    );
  };

  const removeGroqKey = async (idx: number) => {
    const next = config.groqApiKeys.filter((_, i) => i !== idx);
    haptic.light();
    await updateConfig({ groqApiKeys: next });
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
  const appVersion = Constants.expoConfig?.version ?? '2.0.7';

  const handleExportSettings = async () => {
    const json = exportSettingsToJson(config);
    await Clipboard.setStringAsync(json);
    haptic.success();
    setSettingsCopied(true);
    setTimeout(() => setSettingsCopied(false), 2000);
    showFloatingAlert(
      {
        tone: 'success',
        title: 'Settings copied to clipboard',
        messages: ['Exported as JSON (your Telegram session string is excluded).'],
      },
      2600,
    );
  };

  const handlePasteImportClipboard = async () => {
    const clip = await Clipboard.getStringAsync();
    if (clip) {
      haptic.selection();
      setImportJsonText(clip);
      setImportError(null);
    }
  };

  const handleConfirmImportSettings = async () => {
    const parsed = parseImportedSettingsJson(importJsonText);
    if (!parsed.ok) {
      haptic.error();
      setImportError(parsed.error);
      return;
    }
    setImporting(true);
    setImportError(null);
    try {
      const saved = await updateConfig(parsed.patch);
      setDraft(saved);
      setMaxSpamText(String(saved.maxSpamCount));
      setSpamDelayText(String(saved.spamDelay));
      setDebugChatText(saved.debugChatId ? String(saved.debugChatId) : '');
      setFieldErrors({});
      setImportModalOpen(false);
      setImportJsonText('');
      haptic.success();
      showFloatingAlert(
        {
          tone: 'success',
          title: 'Settings imported',
          messages: [`Restored ${parsed.fieldCount} setting(s). Your active Telegram session was kept intact.`],
        },
        2800,
      );
    } catch (err) {
      haptic.error();
      setImportError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  };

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

  const registerSection =
    (id: SettingsSectionId) => (e: { nativeEvent: { layout: { y: number } } }) => {
      sectionOffsets.current[id] = e.nativeEvent.layout.y;
    };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      {/* Top Bar */}
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>Settings</Text>
          <Text style={styles.subtitle}>
            {dirtyCount > 0
              ? `${dirtyCount} unsaved change${dirtyCount > 1 ? 's' : ''} — tap Save or Revert`
              : 'Manual save • all preferences encrypted on device'}
          </Text>
        </View>
        <Button
          label={dirtyCount > 0 ? `Save (${dirtyCount})` : 'Save'}
          variant={dirtyCount > 0 ? 'primary' : 'secondary'}
          compact
          loading={saving}
          disabled={dirtyCount === 0 && Object.keys(fieldErrors).length === 0}
          icon={
            <Save
              size={14}
              color={dirtyCount > 0 ? colors.textInverse : colors.lavender}
            />
          }
          onPress={handleSaveAllFields}
        />
      </View>

      {/* Floating Top Validation Error / Success Popup Alert */}
      {floatingAlert ? (
        <View style={styles.floatingAlertHost} pointerEvents="box-none">
          <Pressable
            onPress={() => {
              if (floatingAlert.targetSection) {
                scrollToSection(floatingAlert.targetSection);
              }
            }}
            style={[
              styles.floatingAlertCard,
              floatingAlert.tone === 'error'
                ? styles.floatingAlertError
                : styles.floatingAlertSuccess,
            ]}
          >
            <View style={styles.floatingAlertIconWrap}>
              {floatingAlert.tone === 'error' ? (
                <AlertCircle size={20} color={colors.coral} />
              ) : (
                <CheckCircle2 size={20} color={colors.mint} />
              )}
            </View>
            <View style={styles.floatingAlertBody}>
              <Text
                style={[
                  styles.floatingAlertTitle,
                  floatingAlert.tone === 'error'
                    ? { color: colors.coral }
                    : { color: colors.mint },
                ]}
              >
                {floatingAlert.title}
              </Text>
              {floatingAlert.messages.slice(0, 4).map((msg, idx) => (
                <Text key={idx} style={styles.floatingAlertLine}>
                  {floatingAlert.messages.length > 1 ? `• ${msg}` : msg}
                </Text>
              ))}
              {floatingAlert.messages.length > 4 ? (
                <Text style={styles.floatingAlertMore}>
                  +{floatingAlert.messages.length - 4} more issue(s) highlighted below
                </Text>
              ) : null}
            </View>
            <Pressable
              onPress={dismissFloatingAlert}
              hitSlop={10}
              style={styles.floatingAlertClose}
              accessibilityLabel="Dismiss alert"
            >
              <X size={16} color={colors.textSecondary} />
            </Pressable>
          </Pressable>
        </View>
      ) : null}

      <ScrollView
        ref={scrollRef}
        contentContainerStyle={[
          styles.scrollContent,
          dirtyCount > 0 && { paddingBottom: spacing.xxxl + 84 },
        ]}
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
                onChangeText={(v) => updateField('cmdPrefix', v)}
                modified={dirtyKeys.has('cmdPrefix')}
                onRevert={() => revertField('cmdPrefix')}
                error={fieldErrors.cmdPrefix}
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
                onChangeText={(v) => updateField('delegatedPrefix', v)}
                modified={dirtyKeys.has('delegatedPrefix')}
                onRevert={() => revertField('delegatedPrefix')}
                error={fieldErrors.delegatedPrefix}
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
              onChange={(parseMode) => updateField('parseMode', parseMode)}
              modified={dirtyKeys.has('parseMode')}
              onRevert={() => revertField('parseMode')}
            />

            <FieldInput
              label="Client Display Name"
              value={draft.clientName}
              onChangeText={(v) => updateField('clientName', v)}
              modified={dirtyKeys.has('clientName')}
              onRevert={() => revertField('clientName')}
              error={fieldErrors.clientName}
              placeholder="NekoUB"
            />

            <Divider />

            <SwitchRow
              title="Auto-Start on Device Boot"
              description="Automatically launch the Foreground Service & reconnect after Android restarts."
              value={draft.autoStartOnBoot}
              onValueChange={(v) => updateField('autoStartOnBoot', v)}
              modified={dirtyKeys.has('autoStartOnBoot')}
              onRevert={() => revertField('autoStartOnBoot')}
            />

            <Divider />

            <SwitchRow
              title="Keep-Alive WakeLock (Recommended)"
              description="Hold a partial CPU & Wi-Fi WakeLock while running (like Termux) so commands work instantly in the background and under Battery Saver."
              value={draft.aggressiveKeepAlive}
              onValueChange={(v) => updateField('aggressiveKeepAlive', v)}
              modified={dirtyKeys.has('aggressiveKeepAlive')}
              onRevert={() => revertField('aggressiveKeepAlive')}
            />

            <Divider />

            <SwitchRow
              title="Allow Shell .exec Commands"
              description="Permit owner & sudoers to execute sandboxed Android shell commands via .exec."
              value={draft.allowShellExec}
              onValueChange={(v) => updateField('allowShellExec', v)}
              modified={dirtyKeys.has('allowShellExec')}
              onRevert={() => revertField('allowShellExec')}
            />

            <Divider />

            <FieldInput
              label="Optional Assistant Bot Token"
              value={draft.botToken}
              onChangeText={(v) => updateField('botToken', v)}
              modified={dirtyKeys.has('botToken')}
              onRevert={() => revertField('botToken')}
              error={fieldErrors.botToken}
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

        {/* 2. OPTIONAL PERMISSIONS */}
        <View onLayout={registerSection('permissions')}>
          <GroupTitle
            icon={<ShieldCheck size={16} color={colors.mint} />}
            title="Optional Permissions"
            right={
              <StatusPill
                label={
                  permissions.allFilesAccess &&
                  permissions.notifications &&
                  permissions.batteryUnrestricted
                    ? 'Ready'
                    : 'Optional'
                }
                tone={
                  permissions.allFilesAccess &&
                  permissions.notifications &&
                  permissions.batteryUnrestricted
                    ? 'mint'
                    : 'amber'
                }
                compact
              />
            }
          />
          <Card
            accent={highlightedSection === 'permissions' ? 'sakura' : 'none'}
            style={styles.card}
          >
            <Text style={styles.helperIntro}>
              Grant optional Android permissions so .exec, embedded Python .eval, and media plugins can access shared storage without Permission denied.
            </Text>

            {/* All Files Access */}
            <View style={styles.permRow}>
              <View
                style={[
                  styles.permIconBox,
                  !permissions.allFilesAccess && styles.permIconBoxWarn,
                ]}
              >
                <FolderOpen
                  size={17}
                  color={permissions.allFilesAccess ? colors.mint : colors.amber}
                />
              </View>
              <View style={styles.permBody}>
                <View style={styles.permTitleLine}>
                  <Text style={styles.permTitle}>All Files Access</Text>
                  <StatusPill
                    label={permissions.allFilesAccess ? 'Granted' : 'Off'}
                    tone={permissions.allFilesAccess ? 'mint' : 'amber'}
                    compact
                  />
                </View>
                <Text style={styles.permDesc}>
                  Lets .exec & .eval read/write files under /storage/emulated/0 without Permission denied.
                </Text>
                {!permissions.allFilesAccess ? (
                  <Button
                    label="Allow All Files Access"
                    variant="secondary"
                    compact
                    onPress={() => {
                      haptic.light();
                      void requestAllFilesAccess();
                    }}
                    style={styles.permActionBtn}
                  />
                ) : null}
              </View>
            </View>

            <Divider />

            {/* Photos, Videos & Audio */}
            <View style={styles.permRow}>
              <View style={styles.permIconBox}>
                <ImageIcon
                  size={17}
                  color={permissions.mediaAccess ? colors.mint : colors.lavender}
                />
              </View>
              <View style={styles.permBody}>
                <View style={styles.permTitleLine}>
                  <Text style={styles.permTitle}>Photos, Videos & Audio</Text>
                  <StatusPill
                    label={permissions.mediaAccess ? 'Granted' : 'Optional'}
                    tone={permissions.mediaAccess ? 'mint' : 'muted'}
                    compact
                  />
                </View>
                <Text style={styles.permDesc}>
                  Scoped Android media permission for sticker, video & audio plugins.
                </Text>
                {!permissions.mediaAccess ? (
                  <Button
                    label="Allow Media Access"
                    variant="outline"
                    compact
                    onPress={() => {
                      haptic.light();
                      void requestMediaPermissions();
                    }}
                    style={styles.permActionBtn}
                  />
                ) : null}
              </View>
            </View>

            <Divider />

            {/* Notifications */}
            <View style={styles.permRow}>
              <View
                style={[
                  styles.permIconBox,
                  !permissions.notifications && styles.permIconBoxWarn,
                ]}
              >
                <Bell
                  size={17}
                  color={permissions.notifications ? colors.mint : colors.amber}
                />
              </View>
              <View style={styles.permBody}>
                <View style={styles.permTitleLine}>
                  <Text style={styles.permTitle}>Persistent Notifications</Text>
                  <StatusPill
                    label={permissions.notifications ? 'Granted' : 'Off'}
                    tone={permissions.notifications ? 'mint' : 'amber'}
                    compact
                  />
                </View>
                <Text style={styles.permDesc}>
                  Displays the live Foreground Service status notification while running.
                </Text>
                {!permissions.notifications ? (
                  <Button
                    label="Allow Notifications"
                    variant="secondary"
                    compact
                    onPress={() => {
                      haptic.light();
                      void requestNotificationsPermission();
                    }}
                    style={styles.permActionBtn}
                  />
                ) : null}
              </View>
            </View>

            <Divider />

            {/* Unrestricted Battery */}
            <View style={styles.permRow}>
              <View
                style={[
                  styles.permIconBox,
                  !permissions.batteryUnrestricted && styles.permIconBoxWarn,
                ]}
              >
                <BatteryCharging
                  size={17}
                  color={permissions.batteryUnrestricted ? colors.mint : colors.amber}
                />
              </View>
              <View style={styles.permBody}>
                <View style={styles.permTitleLine}>
                  <Text style={styles.permTitle}>Unrestricted Battery</Text>
                  <StatusPill
                    label={permissions.batteryUnrestricted ? 'Exempt' : 'Restricted'}
                    tone={permissions.batteryUnrestricted ? 'mint' : 'amber'}
                    compact
                  />
                </View>
                <Text style={styles.permDesc}>
                  Prevents Android Doze from sleeping MTProto sockets in the background.
                </Text>
                {!permissions.batteryUnrestricted ? (
                  <Button
                    label="Set Battery Unrestricted"
                    variant="secondary"
                    compact
                    onPress={() => {
                      haptic.light();
                      void requestBatteryExemption();
                    }}
                    style={styles.permActionBtn}
                  />
                ) : null}
              </View>
            </View>

            <Button
              label="Open Android App Info"
              variant="outline"
              compact
              icon={<ExternalLink size={13} color={colors.textSecondary} />}
              onPress={() => {
                haptic.light();
                void openAppSettings();
              }}
              fullWidth
              style={{ marginTop: spacing.md }}
            />
          </Card>
        </View>

        {/* 3. STICKERS (.kang) */}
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
                  const reset = await resetStickerDefaults();
                  setDraft((prev) => ({
                    ...prev,
                    stickersetBase: reset.stickersetBase,
                    stickersetNameFormat: reset.stickersetNameFormat,
                    stickersetTitleFormat: reset.stickersetTitleFormat,
                    themedStickersetShortname: reset.themedStickersetShortname,
                    themedStickersetDisplayName: reset.themedStickersetDisplayName,
                  }));
                  clearFieldError('stickersetNameFormat');
                  clearFieldError('stickersetTitleFormat');
                  clearFieldError('themedStickersetShortname');
                  clearFieldError('themedStickersetDisplayName');
                  showFloatingAlert(
                    {
                      tone: 'success',
                      title: 'Sticker defaults restored',
                      messages: ['Pack templates reset from your Telegram profile.'],
                    },
                    2200,
                  );
                }}
              />
            }
          />
          <Card accent={highlightedSection === 'stickers' ? 'sakura' : 'none'} style={styles.card}>
            <FieldInput
              label="Pack Base Name"
              value={draft.stickersetBase}
              onChangeText={(v) => updateField('stickersetBase', v)}
              modified={dirtyKeys.has('stickersetBase')}
              onRevert={() => revertField('stickersetBase')}
              placeholder={stickerPreview.effectiveBase}
              hint="Auto-populated from your Telegram @username or profile name when blank."
            />

            <FieldInput
              label="Regular Pack Short Name Format"
              value={draft.stickersetNameFormat}
              onChangeText={(v) => updateField('stickersetNameFormat', v)}
              modified={dirtyKeys.has('stickersetNameFormat')}
              onRevert={() => revertField('stickersetNameFormat')}
              error={fieldErrors.stickersetNameFormat}
              placeholder="{user_id}_vol{index}"
              hint="Must include {index} when customized (blank uses default)."
              mono
              autoCapitalize="none"
              autoCorrect={false}
            />

            <FieldInput
              label="Regular Pack Title Format"
              value={draft.stickersetTitleFormat}
              onChangeText={(v) => updateField('stickersetTitleFormat', v)}
              modified={dirtyKeys.has('stickersetTitleFormat')}
              onRevert={() => revertField('stickersetTitleFormat')}
              error={fieldErrors.stickersetTitleFormat}
              placeholder="{base}'s Pack Vol. {index}"
              hint="Must include {index} when customized."
            />

            <FieldInput
              label="Themed Pack Short Name Format"
              value={draft.themedStickersetShortname}
              onChangeText={(v) => updateField('themedStickersetShortname', v)}
              modified={dirtyKeys.has('themedStickersetShortname')}
              onRevert={() => revertField('themedStickersetShortname')}
              error={fieldErrors.themedStickersetShortname}
              placeholder="{user_id}_{suffix}_vol{index}"
              hint="Must include both {suffix} and {index} when customized."
              mono
              autoCapitalize="none"
              autoCorrect={false}
            />

            <FieldInput
              label="Themed Pack Title Format"
              value={draft.themedStickersetDisplayName}
              onChangeText={(v) => updateField('themedStickersetDisplayName', v)}
              modified={dirtyKeys.has('themedStickersetDisplayName')}
              onRevert={() => revertField('themedStickersetDisplayName')}
              error={fieldErrors.themedStickersetDisplayName}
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
                  <Text style={styles.previewLabel}>
                    Themed (.kang -t {sampleTheme || 'anime'})
                  </Text>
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

            {config.aiProviders.length === 0 ? (
              <View style={styles.emptyInline}>
                <Text style={styles.emptyInlineText}>
                  No AI providers configured yet. Tap "Add Provider" to connect OpenRouter, Groq, OpenAI, or any OpenAI-compatible API.
                </Text>
              </View>
            ) : (
              <View style={styles.providerList}>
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
                          <ArrowUp size={14} color={colors.textSecondary} />
                        </Pressable>
                        <Pressable
                          onPress={() => void moveProvider(index, 1)}
                          disabled={index === config.aiProviders.length - 1}
                          style={[
                            styles.iconBtn,
                            index === config.aiProviders.length - 1 && styles.iconBtnDisabled,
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
              onChangeText={(v) => updateField('aiSystemPrompt', v)}
              modified={dirtyKeys.has('aiSystemPrompt')}
              onRevert={() => revertField('aiSystemPrompt')}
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
            <View style={styles.standaloneLabelRow}>
              <View style={styles.standaloneLabelLeft}>
                <Text style={styles.fieldLabelStandalone}>Default Voice (28 Kokoro + Edge)</Text>
                {dirtyKeys.has('ttsDefaultVoice') ? <View style={styles.modifiedDotInline} /> : null}
              </View>
              {dirtyKeys.has('ttsDefaultVoice') ? (
                <Pressable
                  onPress={() => {
                    haptic.light();
                    revertField('ttsDefaultVoice');
                  }}
                  hitSlop={8}
                  style={styles.revertChipInline}
                >
                  <RotateCcw size={11} color={colors.amber} />
                  <Text style={styles.revertChipInlineText}>Revert</Text>
                </Pressable>
              ) : null}
            </View>
            <Pressable
              onPress={() => {
                haptic.light();
                setVoiceSearch('');
                setVoiceModalOpen(true);
              }}
              style={[
                styles.selectorButton,
                dirtyKeys.has('ttsDefaultVoice') && styles.selectorButtonModified,
              ]}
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
              onChangeText={(v) => updateField('ttsEdgeVoice', v)}
              modified={dirtyKeys.has('ttsEdgeVoice')}
              onRevert={() => revertField('ttsEdgeVoice')}
              placeholder="en-US-AriaNeural"
              mono
              autoCapitalize="none"
              autoCorrect={false}
            />

            <FieldInput
              label="Kokoro Space URL"
              value={draft.kokoroBaseUrl}
              onChangeText={(v) => updateField('kokoroBaseUrl', v)}
              modified={dirtyKeys.has('kokoroBaseUrl')}
              onRevert={() => revertField('kokoroBaseUrl')}
              error={fieldErrors.kokoroBaseUrl}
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
              onChangeText={(v) => updateField('translateTarget', v)}
              modified={dirtyKeys.has('translateTarget')}
              onRevert={() => revertField('translateTarget')}
              error={fieldErrors.translateTarget}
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
              modified={dirtyKeys.has('translateApiUrl')}
              onRevert={() => revertField('translateApiUrl')}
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
              modified={dirtyKeys.has('groqApiUrl')}
              onRevert={() => revertField('groqApiUrl')}
              error={fieldErrors.groqApiUrl}
              mono
              autoCapitalize="none"
              autoCorrect={false}
            />

            <ChipSelector<string>
              label="Whisper Transcription Model"
              options={WHISPER_MODELS}
              value={draft.transcribeModel}
              onChange={(transcribeModel) => updateField('transcribeModel', transcribeModel)}
              modified={dirtyKeys.has('transcribeModel')}
              onRevert={() => revertField('transcribeModel')}
            />

            <Text style={styles.fieldLabelStandalone}>
              Groq API Keys ({config.groqApiKeys.length} configured for rotation)
            </Text>
            {config.groqApiKeys.length > 0 ? (
              <View style={styles.keyChipsWrap}>
                {config.groqApiKeys.map((key, idx) => (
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
              onChangeText={(v) => updateField('browserApiUrl', v)}
              modified={dirtyKeys.has('browserApiUrl')}
              onRevert={() => revertField('browserApiUrl')}
              error={fieldErrors.browserApiUrl}
              mono
              autoCapitalize="none"
              autoCorrect={false}
            />
            <View style={styles.rowTwoCol}>
              <FieldInput
                label="API Key Header"
                value={draft.browserApiKeyHeader}
                onChangeText={(v) => updateField('browserApiKeyHeader', v)}
                modified={dirtyKeys.has('browserApiKeyHeader')}
                onRevert={() => revertField('browserApiKeyHeader')}
                placeholder="X-API-Key"
                mono
                autoCapitalize="none"
                containerStyle={styles.colHalf}
              />
              <FieldInput
                label="Search API Key"
                value={draft.browserApiKey}
                onChangeText={(v) => updateField('browserApiKey', v)}
                modified={dirtyKeys.has('browserApiKey')}
                onRevert={() => revertField('browserApiKey')}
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
              onChangeText={(v) => updateField('todoistApiToken', v)}
              modified={dirtyKeys.has('todoistApiToken')}
              onRevert={() => revertField('todoistApiToken')}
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
              onChangeText={(v) => updateField('sangmataBot', v)}
              modified={dirtyKeys.has('sangmataBot')}
              onRevert={() => revertField('sangmataBot')}
              error={fieldErrors.sangmataBot}
              placeholder="SangMata_BOT"
              mono
              autoCapitalize="none"
              autoCorrect={false}
            />

            <View style={styles.rowTwoCol}>
              <FieldInput
                label="Max Spam Count"
                value={maxSpamText}
                onChangeText={(v) => {
                  setMaxSpamText(v);
                  clearFieldError('maxSpamCount');
                }}
                modified={dirtyKeys.has('maxSpamCount')}
                onRevert={() => revertField('maxSpamCount')}
                error={fieldErrors.maxSpamCount}
                keyboardType="number-pad"
                mono
                containerStyle={styles.colHalf}
              />
              <FieldInput
                label="Spam Delay (sec)"
                value={spamDelayText}
                onChangeText={(v) => {
                  setSpamDelayText(v);
                  clearFieldError('spamDelay');
                }}
                modified={dirtyKeys.has('spamDelay')}
                onRevert={() => revertField('spamDelay')}
                error={fieldErrors.spamDelay}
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
              onChangeText={(v) => {
                setDebugChatText(v);
                clearFieldError('debugChatId');
              }}
              modified={dirtyKeys.has('debugChatId')}
              onRevert={() => revertField('debugChatId')}
              error={fieldErrors.debugChatId}
              placeholder="0 or -1001234567890"
              keyboardType="numbers-and-punctuation"
              mono
              hint="Forwards buffered runtime logs and online notices to a private Telegram group."
            />
            <ChipSelector<LogLevel>
              label="Debug Log Level"
              options={LOG_LEVELS}
              value={draft.debugLogLevel}
              onChange={(debugLogLevel) => updateField('debugLogLevel', debugLogLevel)}
              modified={dirtyKeys.has('debugLogLevel')}
              onRevert={() => revertField('debugLogLevel')}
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

            {/* Settings Backup (Export / Import JSON — excludes sessionString) */}
            <Text style={styles.fieldLabelStandalone}>Settings Backup (JSON)</Text>
            <Text style={[typography.caption, { marginBottom: spacing.sm }]}>
              Copy all bot, plugin, sticker, AI & integration settings to clipboard as JSON. Never includes your Telegram session string.
            </Text>
            <View style={styles.sessionBtns}>
              <Button
                label={settingsCopied ? 'Copied JSON!' : 'Export Settings'}
                variant="secondary"
                compact
                icon={
                  settingsCopied ? (
                    <Check size={13} color={colors.mint} />
                  ) : (
                    <Download size={13} color={colors.lavender} />
                  )
                }
                onPress={handleExportSettings}
                style={{ flex: 1 }}
              />
              <Button
                label="Import Settings"
                variant="outline"
                compact
                icon={<Upload size={13} color={colors.textSecondary} />}
                onPress={() => {
                  haptic.light();
                  setImportError(null);
                  setImportJsonText('');
                  setImportModalOpen(true);
                }}
                style={{ flex: 1 }}
              />
            </View>

            <Divider />

            {/* Session String Export */}
            <Text style={styles.fieldLabelStandalone}>Export Session String</Text>
            <View style={styles.sessionBox}>
              <Text
                style={styles.sessionText}
                numberOfLines={sessionRevealed ? 6 : 2}
                selectable={sessionRevealed}
              >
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
                  <StatusPill label={`v${appVersion}`} tone="sakura" compact />
                </View>
                <Text style={styles.aboutTagline}>
                  A cute and powerful Telegram Userbot with a modular plugin system.
                </Text>
              </View>
            </View>
            <View style={styles.creditsBox}>
              <Info size={14} color={colors.textMuted} style={{ marginTop: 2 }} />
              <Text style={styles.creditsText}>
                MIT License • Built with TypeScript, MTProto & Embedded Python 3.12 (Chaquopy) on Android. Inspired by Ultroid, Catuserbot, UniBorg, Userge, UsergeX, and UltroidX. Nya~
              </Text>
            </View>
          </Card>
        </View>
      </ScrollView>

      {/* Floating Unsaved Changes Action Bar */}
      {dirtyCount > 0 ? (
        <View style={styles.unsavedBarHost} pointerEvents="box-none">
          <View style={styles.unsavedBar}>
            <View style={styles.unsavedBarLeft}>
              <View style={styles.unsavedPulseDot} />
              <Text style={styles.unsavedBarText}>
                {dirtyCount} unsaved {dirtyCount === 1 ? 'change' : 'changes'}
              </Text>
            </View>
            <View style={styles.unsavedBarActions}>
              <Button
                label="Discard"
                variant="outline"
                compact
                icon={<RotateCcw size={13} color={colors.textSecondary} />}
                onPress={handleDiscardAll}
                disabled={saving}
              />
              <Button
                label="Save"
                variant="primary"
                compact
                loading={saving}
                icon={<Save size={13} color={colors.textInverse} />}
                onPress={handleSaveAllFields}
              />
            </View>
          </View>
        </View>
      ) : null}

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

      {/* Import Settings JSON Modal */}
      <ModalSheet
        visible={importModalOpen}
        title="Import Settings (JSON)"
        subtitle="Restores exported settings without touching your Telegram session"
        onClose={() => setImportModalOpen(false)}
        footer={
          <Button
            label="Import & Apply Settings"
            loading={importing}
            onPress={handleConfirmImportSettings}
            fullWidth
          />
        }
      >
        <View style={{ marginBottom: spacing.sm }}>
          <Button
            label="Paste from Clipboard"
            variant="secondary"
            compact
            icon={<Copy size={13} color={colors.lavender} />}
            onPress={handlePasteImportClipboard}
          />
        </View>
        <FieldInput
          label="Exported Settings JSON"
          value={importJsonText}
          onChangeText={(v) => {
            setImportJsonText(v);
            if (importError) setImportError(null);
          }}
          placeholder='{"format": "nekoub-settings-v1", "settings": { ... }}'
          error={importError}
          multiline
          mono
          autoCapitalize="none"
          autoCorrect={false}
          containerStyle={{ marginBottom: 0 }}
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
                        updateField('ttsDefaultVoice', voice.id);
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
    gap: spacing.md,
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
  floatingAlertHost: {
    position: 'absolute',
    top: 76,
    left: spacing.md,
    right: spacing.md,
    zIndex: 40,
  },
  floatingAlertCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm + 2,
    borderRadius: radii.lg,
    borderWidth: 1.5,
    padding: spacing.md,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.45,
    shadowRadius: 16,
    elevation: 12,
  },
  floatingAlertError: {
    backgroundColor: '#24121C',
    borderColor: colors.coral,
  },
  floatingAlertSuccess: {
    backgroundColor: '#102420',
    borderColor: colors.mint,
  },
  floatingAlertIconWrap: {
    marginTop: 1,
  },
  floatingAlertBody: {
    flex: 1,
    gap: 3,
  },
  floatingAlertTitle: {
    fontSize: 13.5,
    fontWeight: '700',
  },
  floatingAlertLine: {
    fontSize: 12,
    lineHeight: 17,
    color: colors.textPrimary,
  },
  floatingAlertMore: {
    fontSize: 11.5,
    color: colors.textSecondary,
    marginTop: 2,
  },
  floatingAlertClose: {
    padding: 4,
    borderRadius: radii.sm,
    backgroundColor: 'rgba(255, 255, 255, 0.06)',
  },
  scrollContent: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.xxxl + 16,
  },
  unsavedBarHost: {
    position: 'absolute',
    bottom: spacing.md,
    left: spacing.md,
    right: spacing.md,
    zIndex: 30,
  },
  unsavedBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    backgroundColor: '#1B162C',
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.sakuraBorder,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.4,
    shadowRadius: 12,
    elevation: 10,
  },
  unsavedBarLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 1,
  },
  unsavedPulseDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.amber,
  },
  unsavedBarText: {
    fontSize: 13,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  unsavedBarActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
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
  standaloneLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 6,
  },
  standaloneLabelLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  fieldLabelStandalone: {
    fontSize: 12.5,
    fontWeight: '600',
    color: colors.textSecondary,
    marginBottom: 6,
  },
  modifiedDotInline: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.amber,
    marginBottom: 6,
  },
  revertChipInline: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 2.5,
    borderRadius: radii.pill,
    backgroundColor: colors.amberSoft,
    borderWidth: 1,
    borderColor: 'rgba(251, 191, 36, 0.35)',
    marginBottom: 4,
  },
  revertChipInlineText: {
    fontSize: 11,
    fontWeight: '700',
    color: colors.amber,
  },
  helperIntro: {
    ...typography.caption,
    marginBottom: spacing.md,
  },
  permRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
  },
  permIconBox: {
    width: 36,
    height: 36,
    borderRadius: radii.md,
    backgroundColor: colors.input,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2,
  },
  permIconBoxWarn: {
    backgroundColor: colors.amberSoft,
    borderColor: colors.amberBorder,
  },
  permBody: {
    flex: 1,
  },
  permTitleLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  permTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.textPrimary,
    flexShrink: 1,
  },
  permDesc: {
    ...typography.caption,
    marginTop: 3,
    lineHeight: 17,
  },
  permActionBtn: {
    alignSelf: 'flex-start',
    marginTop: spacing.sm,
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
  selectorButtonModified: {
    borderColor: 'rgba(251, 191, 36, 0.45)',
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
