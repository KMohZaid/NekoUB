import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Image,
  Linking,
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
  BatteryCharging,
  Bell,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  Image as ImageIcon,
  Info,
  KeyRound,
  Lock,
  LogOut,
  RotateCcw,
  Save,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Unlock,
  Upload,
  UserCircle,
  X,
} from 'lucide-react-native';
import {
  RESTRICTED_CHAT_ALLOWED_COMMANDS,
  RESTRICTED_CHAT_IDS,
  verifyRestrictedChatsPassphrase,
} from '../../engine/chat-restrictions';
import { verifyAccessSharingPassphrase } from '../../engine/plugin-lock';
import type { LogLevel, NekoConfig, UpdateCheckIntervalHours } from '../../engine/types';
import {
  LOG_LEVELS,
  computeDirtySettingsKeys,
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
  HoldToConfirmButton,
  ModalSheet,
  StatusPill,
  SwitchRow,
} from '../components';
import { colors, fontMono, haptic, radii, spacing, typography } from '../theme';

const DEVELOPER_NAME = 'Zaidu';
const DEVELOPER_HANDLE = '@SaudagarAli';
const DEVELOPER_URL = 'https://t.me/SaudagarAli';

const CORE_SETTINGS_FIELDS: ReadonlySet<SettingsFieldKey> = new Set([
  'cmdPrefix',
  'delegatedPrefix',
  'clientName',
  'autoStartOnBoot',
  'aggressiveKeepAlive',
  'debugChatId',
  'debugLogLevel',
  'updateCheckIntervalHours',
]);

const UPDATE_INTERVAL_OPTIONS = ['1h', '6h', '12h', '24h'] as const;
type UpdateIntervalLabel = (typeof UPDATE_INTERVAL_OPTIONS)[number];

function intervalHoursToLabel(hours: UpdateCheckIntervalHours): UpdateIntervalLabel {
  if (hours === 1) return '1h';
  if (hours === 6) return '6h';
  if (hours === 24) return '24h';
  return '12h';
}

function labelToIntervalHours(label: UpdateIntervalLabel): UpdateCheckIntervalHours {
  if (label === '1h') return 1;
  if (label === '6h') return 6;
  if (label === '24h') return 24;
  return 12;
}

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
    appUpdate,
    setPluginEnabled,
    updateConfig,
    signOut,
    requestAllFilesAccess,
    requestMediaPermissions,
    requestNotificationsPermission,
    requestBatteryExemption,
    openAppSettings,
    checkForUpdatesNow,
    resetUsageNotice,
    settingsTargetSection,
    jumpToSettingsSection,
  } = useEngine();

  const scrollRef = useRef<ScrollView | null>(null);
  const sectionOffsets = useRef<Partial<Record<SettingsSectionId, number>>>({});
  const pendingScrollTargetRef = useRef<SettingsSectionId | null>(null);
  const alertTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevConfigRef = useRef<NekoConfig>(config);

  const [highlightedSection, setHighlightedSection] = useState<SettingsSectionId | null>(null);

  // Local draft state — explicit Save or Revert (no auto-save)
  const [draft, setDraft] = useState<NekoConfig>(config);
  const [debugChatText, setDebugChatText] = useState(
    config.debugChatId ? String(config.debugChatId) : '',
  );
  const [saving, setSaving] = useState(false);

  const [fieldErrors, setFieldErrors] = useState<Partial<Record<SettingsFieldKey, string>>>({});
  const [floatingAlert, setFloatingAlert] = useState<FloatingAlertState | null>(null);

  // Security-gated Session String (hidden by default; unlocked by 5s hold)
  const [sessionUnlocked, setSessionUnlocked] = useState(false);
  const [sessionRevealed, setSessionRevealed] = useState(false);
  const [sessionCopied, setSessionCopied] = useState(false);

  // Settings JSON Backup
  const [settingsCopied, setSettingsCopied] = useState(false);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [importJsonText, setImportJsonText] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  // Restricted Chats Passphrase Unlock Modal
  const [restrictionsModalOpen, setRestrictionsModalOpen] = useState(false);
  const [restrictionsPassphrase, setRestrictionsPassphrase] = useState('');
  const [restrictionsPassphraseError, setRestrictionsPassphraseError] = useState<string | null>(
    null,
  );
  const [unlockingRestrictions, setUnlockingRestrictions] = useState(false);

  const expectedRestrictedChatsHash =
    (Constants.expoConfig?.extra as { restrictedChatsPassphraseHash?: string } | undefined)
      ?.restrictedChatsPassphraseHash ?? '';

  // Sharing Account Access Passphrase Unlock Modal
  const [accessUnlockModalOpen, setAccessUnlockModalOpen] = useState(false);
  const [accessPassphrase, setAccessPassphrase] = useState('');
  const [accessPassphraseError, setAccessPassphraseError] = useState<string | null>(null);
  const [unlockingAccess, setUnlockingAccess] = useState(false);

  const expectedAccessSharingHash =
    (Constants.expoConfig?.extra as { accessSharingPassphraseHash?: string } | undefined)
      ?.accessSharingPassphraseHash ?? '';

  useEffect(() => {
    return () => {
      if (alertTimerRef.current) clearTimeout(alertTimerRef.current);
    };
  }, []);

  // Merge external config changes (e.g. from PluginsScreen) without clobbering unsaved Core edits
  useEffect(() => {
    const prev = prevConfigRef.current;
    prevConfigRef.current = config;

    setDraft((currentDraft) => {
      const merged: NekoConfig = { ...config };
      const coreKeys = [
        'cmdPrefix',
        'delegatedPrefix',
        'clientName',
        'autoStartOnBoot',
        'aggressiveKeepAlive',
        'debugLogLevel',
        'updateCheckIntervalHours',
      ] as const;

      for (const key of coreKeys) {
        if (currentDraft[key] !== prev[key]) {
          (merged as unknown as Record<string, unknown>)[key] = currentDraft[key];
        }
      }
      return merged;
    });

    setDebugChatText((cur) => {
      const prevStr = prev.debugChatId ? String(prev.debugChatId) : '';
      return cur.trim() === prevStr
        ? config.debugChatId
          ? String(config.debugChatId)
          : ''
        : cur;
    });
  }, [config]);

  const scrollToSection = useCallback((target: SettingsSectionId) => {
    setHighlightedSection(target);
    const y = sectionOffsets.current[target];
    if (typeof y === 'number') {
      pendingScrollTargetRef.current = null;
      scrollRef.current?.scrollTo({ y: Math.max(0, y - 16), animated: true });
    } else {
      pendingScrollTargetRef.current = target;
    }
    setTimeout(() => setHighlightedSection((cur) => (cur === target ? null : cur)), 2400);
  }, []);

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
    () => ({
      maxSpamText: String(config.maxSpamCount),
      spamDelayText: String(config.spamDelay),
      debugChatText,
    }),
    [config.maxSpamCount, config.spamDelay, debugChatText],
  );

  const dirtyKeys = useMemo(() => {
    const all = computeDirtySettingsKeys(draft, config, numericDraft);
    const filtered = new Set<SettingsFieldKey>();
    for (const k of all) {
      if (CORE_SETTINGS_FIELDS.has(k)) filtered.add(k);
    }
    return filtered;
  }, [draft, config, numericDraft]);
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
    setDebugChatText(config.debugChatId ? String(config.debugChatId) : '');
    setFieldErrors({});
    dismissFloatingAlert();
  }, [config, dismissFloatingAlert]);

  const handleSaveAllFields = async () => {
    const validation = validateSettingsDraft(draft, numericDraft);
    const coreErrors = validation.errors.filter((e) => CORE_SETTINGS_FIELDS.has(e.field));
    if (coreErrors.length > 0) {
      const nextErrs: Partial<Record<SettingsFieldKey, string>> = {};
      for (const e of coreErrors) nextErrs[e.field] = e.message;
      setFieldErrors(nextErrs);
      haptic.error();
      showFloatingAlert({
        tone: 'error',
        title:
          coreErrors.length === 1
            ? 'Cannot save — invalid setting'
            : `Cannot save — ${coreErrors.length} invalid settings`,
        messages: coreErrors.map((e) => e.message),
        targetSection: 'core',
      });
      scrollToSection('core');
      return;
    }

    setFieldErrors({});
    setSaving(true);
    try {
      const saved = await updateConfig({
        cmdPrefix: draft.cmdPrefix.trim(),
        delegatedPrefix: draft.delegatedPrefix.trim(),
        clientName: draft.clientName.trim(),
        autoStartOnBoot: draft.autoStartOnBoot,
        aggressiveKeepAlive: draft.aggressiveKeepAlive,
        debugChatId: validation.parsed.debugChatId,
        debugLogLevel: draft.debugLogLevel,
        updateCheckIntervalHours: draft.updateCheckIntervalHours,
      });
      setDraft(saved);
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

  const profile = snapshot.account ?? config.accountProfile;
  const activePreset = getPresetOption(config.presetId);
  const appVersion = Constants.expoConfig?.version ?? '2.2.0';

  const pendingPermissions = useMemo(() => {
    const items: Array<{
      id: string;
      title: string;
      desc: string;
      actionLabel: string;
      variant: 'secondary' | 'outline';
      warn: boolean;
      icon: React.ReactNode;
      onPress: () => void;
    }> = [];
    if (!permissions.allFilesAccess) {
      items.push({
        id: 'all_files',
        title: 'All Files Access',
        desc: 'Lets .exec & .eval read/write files under /storage/emulated/0 without Permission denied.',
        actionLabel: 'Allow All Files Access',
        variant: 'secondary',
        warn: true,
        icon: <FolderOpen size={17} color={colors.amber} />,
        onPress: () => {
          haptic.light();
          void requestAllFilesAccess();
        },
      });
    }
    if (!permissions.mediaAccess) {
      items.push({
        id: 'media',
        title: 'Photos, Videos & Audio',
        desc: 'Scoped Android media permission for sticker, video & audio plugins.',
        actionLabel: 'Allow Media Access',
        variant: 'outline',
        warn: false,
        icon: <ImageIcon size={17} color={colors.lavender} />,
        onPress: () => {
          haptic.light();
          void requestMediaPermissions();
        },
      });
    }
    if (!permissions.notifications) {
      items.push({
        id: 'notifications',
        title: 'Persistent Notifications',
        desc: 'Displays the live Foreground Service status notification while running.',
        actionLabel: 'Allow Notifications',
        variant: 'secondary',
        warn: true,
        icon: <Bell size={17} color={colors.amber} />,
        onPress: () => {
          haptic.light();
          void requestNotificationsPermission();
        },
      });
    }
    if (!permissions.batteryUnrestricted) {
      items.push({
        id: 'battery',
        title: 'Unrestricted Battery',
        desc: 'Prevents Android Doze from sleeping MTProto sockets in the background.',
        actionLabel: 'Set Battery Unrestricted',
        variant: 'secondary',
        warn: true,
        icon: <BatteryCharging size={17} color={colors.amber} />,
        onPress: () => {
          haptic.light();
          void requestBatteryExemption();
        },
      });
    }
    return items;
  }, [
    permissions.allFilesAccess,
    permissions.mediaAccess,
    permissions.notifications,
    permissions.batteryUnrestricted,
    requestAllFilesAccess,
    requestMediaPermissions,
    requestNotificationsPermission,
    requestBatteryExemption,
  ]);

  const handleEnableAccessSharing = async () => {
    await updateConfig({ accessSharingEnabled: true });
    showFloatingAlert(
      {
        tone: 'success',
        title: 'Access tab enabled',
        messages: [
          'The Access tab is now visible in the bottom bar. Only grant access to people you completely trust.',
        ],
      },
      3200,
    );
  };

  const handleDisableAccessSharing = async () => {
    haptic.medium();
    await updateConfig({ accessSharingEnabled: false });
    showFloatingAlert(
      {
        tone: 'success',
        title: 'Access tab hidden',
        messages: ['The Access tab is now hidden from the navigation bar.'],
      },
      2400,
    );
  };

  const handleConfirmUnlockAccessSharing = async () => {
    if (!expectedAccessSharingHash) {
      setAccessPassphraseError(
        'This build does not have a Sharing Account Access passphrase configured.',
      );
      haptic.error();
      return;
    }
    if (!accessPassphrase.trim()) {
      setAccessPassphraseError('Enter the unlock passphrase.');
      haptic.warning();
      return;
    }
    if (!verifyAccessSharingPassphrase(accessPassphrase, expectedAccessSharingHash)) {
      setAccessPassphraseError('Incorrect passphrase.');
      haptic.error();
      return;
    }

    setUnlockingAccess(true);
    try {
      await updateConfig({
        accessSharingUnlocked: true,
        accessSharingEnabled: true,
      });
      haptic.success();
      setAccessUnlockModalOpen(false);
      setAccessPassphrase('');
      setAccessPassphraseError(null);
      showFloatingAlert(
        {
          tone: 'success',
          title: 'Sharing Account Access unlocked',
          messages: [
            'The Access tab, Delegated Prefixes, and Sudo & Share plugin are now visible. Share only with completely trusted users and prefer limited access.',
          ],
        },
        3600,
      );
    } finally {
      setUnlockingAccess(false);
    }
  };

  const handleRelockAccessSharing = async () => {
    haptic.medium();
    await setPluginEnabled('sudo_and_share', false).catch(() => {});
    await updateConfig({
      accessSharingUnlocked: false,
      accessSharingEnabled: false,
    });
    showFloatingAlert(
      {
        tone: 'success',
        title: 'Sharing Account Access locked',
        messages: [
          'The Access tab, Sudo & Share plugin, and delegated commands are now locked and hidden.',
        ],
      },
      3000,
    );
  };

  const handleConfirmUnlockRestrictions = async () => {
    if (!expectedRestrictedChatsHash) {
      setRestrictionsPassphraseError('This build does not have a chat restriction passphrase configured.');
      haptic.error();
      return;
    }
    if (!restrictionsPassphrase.trim()) {
      setRestrictionsPassphraseError('Enter the unlock passphrase.');
      haptic.warning();
      return;
    }
    if (!verifyRestrictedChatsPassphrase(restrictionsPassphrase, expectedRestrictedChatsHash)) {
      setRestrictionsPassphraseError('Incorrect passphrase.');
      haptic.error();
      return;
    }

    setUnlockingRestrictions(true);
    try {
      await updateConfig({ restrictedChatsUnlocked: true });
      haptic.success();
      setRestrictionsModalOpen(false);
      setRestrictionsPassphrase('');
      setRestrictionsPassphraseError(null);
      showFloatingAlert(
        {
          tone: 'success',
          title: 'Chat restrictions unlocked',
          messages: [
            'All enabled commands can now run in restricted chats. Re-lock anytime from Settings.',
          ],
        },
        3000,
      );
    } finally {
      setUnlockingRestrictions(false);
    }
  };

  const handleRelockRestrictions = async () => {
    haptic.medium();
    await updateConfig({ restrictedChatsUnlocked: false });
    showFloatingAlert(
      {
        tone: 'success',
        title: 'Chat restrictions re-locked',
        messages: [
          'Restricted chats are again limited to .todo, .kang, and .sticker in simple mode.',
        ],
      },
      2600,
    );
  };

  const handleExportSettings = async () => {
    const json = exportSettingsToJson(config);
    await Clipboard.setStringAsync(json);
    setSettingsCopied(true);
    setTimeout(() => setSettingsCopied(false), 2200);
    showFloatingAlert(
      {
        tone: 'success',
        title: 'Settings JSON copied',
        messages: [
          'Copied to clipboard (Telegram session string excluded). Keep it private if it contains API keys.',
        ],
      },
      3000,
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
      setDebugChatText(saved.debugChatId ? String(saved.debugChatId) : '');
      setFieldErrors({});
      setImportModalOpen(false);
      setImportJsonText('');
      haptic.success();
      showFloatingAlert(
        {
          tone: 'success',
          title: 'Settings imported',
          messages: [
            `Restored ${parsed.fieldCount} setting(s). Your active Telegram session was kept intact.`,
          ],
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
      const y = e.nativeEvent.layout.y;
      sectionOffsets.current[id] = y;
      if (pendingScrollTargetRef.current === id) {
        pendingScrollTargetRef.current = null;
        scrollRef.current?.scrollTo({ y: Math.max(0, y - 16), animated: true });
      }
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
              : 'Plugin settings live in the Plugins tab'}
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

      {/* Floating Validation Error / Success Popup Alert */}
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
            {config.accessSharingUnlocked ? (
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
                  hint="Triggers owner commands"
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
                  hint="For sudo, share & grants"
                  containerStyle={styles.colHalf}
                />
              </View>
            ) : (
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
                hint="Triggers owner commands"
              />
            )}

            <FieldInput
              label="Client Display Name"
              value={draft.clientName}
              onChangeText={(v) => updateField('clientName', v)}
              modified={dirtyKeys.has('clientName')}
              onRevert={() => revertField('clientName')}
              error={fieldErrors.clientName}
              placeholder="NekoUB"
              hint="Shown in the Home header and .alive footer"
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
              description="Hold a partial CPU & Wi-Fi WakeLock while running (like Termux) so commands respond instantly in the background."
              value={draft.aggressiveKeepAlive}
              onValueChange={(v) => updateField('aggressiveKeepAlive', v)}
              modified={dirtyKeys.has('aggressiveKeepAlive')}
              onRevert={() => revertField('aggressiveKeepAlive')}
            />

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
              hint="Forwards buffered runtime logs to a private Telegram group."
            />
            <ChipSelector<LogLevel>
              label="Debug Log Level"
              options={LOG_LEVELS}
              value={draft.debugLogLevel}
              onChange={(debugLogLevel) => updateField('debugLogLevel', debugLogLevel)}
              modified={dirtyKeys.has('debugLogLevel')}
              onRevert={() => revertField('debugLogLevel')}
            />

            <Divider />

            <Text style={styles.subGroupHeading}>App Updates (Startup Check)</Text>
            <ChipSelector<UpdateIntervalLabel>
              label="Check Frequency (Default: 12h)"
              options={UPDATE_INTERVAL_OPTIONS}
              value={intervalHoursToLabel(draft.updateCheckIntervalHours)}
              onChange={(label) =>
                updateField('updateCheckIntervalHours', labelToIntervalHours(label))
              }
              modified={dirtyKeys.has('updateCheckIntervalHours')}
              onRevert={() => revertField('updateCheckIntervalHours')}
              containerStyle={{ marginBottom: spacing.xs }}
            />
            <Text style={styles.helperIntro}>
              Checks GitHub release metadata only on app startup once this interval has elapsed.
            </Text>
            <View style={{ marginTop: spacing.xs }}>
              <Button
                label={
                  appUpdate.checking
                    ? 'Checking for Updates...'
                    : appUpdate.availableManifest
                      ? `Update v${appUpdate.availableManifest.versionName} Available (See Home)`
                      : 'Check for Updates Now'
                }
                variant="outline"
                compact
                loading={appUpdate.checking}
                icon={<Download size={14} color={colors.lavender} />}
                onPress={() => {
                  haptic.light();
                  void checkForUpdatesNow();
                }}
                fullWidth
              />
            </View>
          </Card>
        </View>

        {/* 2. OPTIONAL PERMISSIONS (only shown while any permission is not yet granted) */}
        {pendingPermissions.length > 0 ? (
          <View onLayout={registerSection('permissions')}>
            <GroupTitle
              icon={<ShieldCheck size={16} color={colors.mint} />}
              title="Optional Permissions"
              right={
                <StatusPill
                  label={`${pendingPermissions.length} pending`}
                  tone="amber"
                  compact
                />
              }
            />
            <Card
              accent={highlightedSection === 'permissions' ? 'sakura' : 'none'}
              style={styles.card}
            >
              <Text style={styles.helperIntro}>
                Grant optional Android permissions so .exec, embedded Python .eval, and media plugins work without Permission denied. Granted permissions hide automatically.
              </Text>

              {pendingPermissions.map((item, idx) => (
                <React.Fragment key={item.id}>
                  {idx > 0 ? <Divider /> : null}
                  <View style={styles.permRow}>
                    <View
                      style={[
                        styles.permIconBox,
                        item.warn && styles.permIconBoxWarn,
                      ]}
                    >
                      {item.icon}
                    </View>
                    <View style={styles.permBody}>
                      <View style={styles.permTitleLine}>
                        <Text style={styles.permTitle}>{item.title}</Text>
                        <StatusPill
                          label={item.warn ? 'Off' : 'Optional'}
                          tone={item.warn ? 'amber' : 'muted'}
                          compact
                        />
                      </View>
                      <Text style={styles.permDesc}>{item.desc}</Text>
                      <Button
                        label={item.actionLabel}
                        variant={item.variant}
                        compact
                        onPress={item.onPress}
                        style={styles.permActionBtn}
                      />
                    </View>
                  </View>
                </React.Fragment>
              ))}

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
        ) : null}

        {/* 3. CHAT RESTRICTIONS OVERRIDE */}
        <View onLayout={registerSection('restrictions')}>
          <GroupTitle
            icon={
              config.restrictedChatsUnlocked ? (
                <Unlock size={16} color={colors.mint} />
              ) : (
                <ShieldAlert size={16} color={colors.amber} />
              )
            }
            title="Chat Restrictions"
            right={
              <StatusPill
                label={config.restrictedChatsUnlocked ? 'Unlocked' : 'Protected'}
                tone={config.restrictedChatsUnlocked ? 'mint' : 'amber'}
                compact
              />
            }
          />
          <Card
            accent={
              highlightedSection === 'restrictions'
                ? 'sakura'
                : config.restrictedChatsUnlocked
                  ? 'mint'
                  : 'none'
            }
            style={styles.card}
          >
            <View
              style={
                config.restrictedChatsUnlocked
                  ? styles.mintInfoBox
                  : styles.amberWarningBox
              }
            >
              {config.restrictedChatsUnlocked ? (
                <ShieldCheck size={16} color={colors.mint} style={{ marginTop: 1 }} />
              ) : (
                <Lock size={16} color={colors.amber} style={{ marginTop: 1 }} />
              )}
              <Text
                style={
                  config.restrictedChatsUnlocked
                    ? styles.mintInfoText
                    : styles.amberWarningText
                }
              >
                {config.restrictedChatsUnlocked
                  ? `Passphrase override is active for ${RESTRICTED_CHAT_IDS.length} hardcoded restricted chat(s). All enabled plugins and commands are permitted there.`
                  : `To comply with anti-userbot chats, ${RESTRICTED_CHAT_IDS.length} hardcoded restricted chat(s) only allow ${RESTRICTED_CHAT_ALLOWED_COMMANDS.map((c) => `.${c}`).join(', ')} in simple mode (react, Done/Fail reply, or single sticker). Enter the passphrase to unlock full commands.`}
              </Text>
            </View>

            {config.restrictedChatsUnlocked ? (
              <Button
                label="Re-Lock Chat Restrictions"
                variant="outline"
                compact
                icon={<Lock size={14} color={colors.textSecondary} />}
                onPress={handleRelockRestrictions}
                fullWidth
              />
            ) : (
              <Button
                label="Unlock Chat Restrictions (Passphrase)"
                variant="secondary"
                compact
                icon={<Unlock size={14} color={colors.lavender} />}
                onPress={() => {
                  haptic.light();
                  setRestrictionsPassphrase('');
                  setRestrictionsPassphraseError(null);
                  setRestrictionsModalOpen(true);
                }}
                fullWidth
              />
            )}

            <Divider />

            <View style={styles.permTitleLine}>
              <Text style={styles.subGroupHeading}>Usage & Risk Notice</Text>
              <StatusPill
                label={config.usageNoticeAccepted ? 'Accepted' : 'Pending'}
                tone={config.usageNoticeAccepted ? 'mint' : 'amber'}
                compact
              />
            </View>
            <Text style={styles.helperIntro}>
              Reset the one-time &quot;Run me if you can handle the risk&quot; usage notice to view it again immediately.
            </Text>
            <Button
              label="Reset Usage Notice"
              variant="outline"
              compact
              icon={<RotateCcw size={13} color={colors.textSecondary} />}
              onPress={() => {
                haptic.light();
                void resetUsageNotice();
              }}
              fullWidth
            />
          </Card>
        </View>

        {/* 4. SHARING ACCOUNT ACCESS (Passphrase-Locked Gate) */}
        <View>
          <GroupTitle
            icon={<ShieldAlert size={16} color={colors.coral} />}
            title="Sharing Account Access"
            right={
              <StatusPill
                label={
                  !config.accessSharingUnlocked
                    ? 'Locked'
                    : config.accessSharingEnabled
                      ? 'Unlocked'
                      : 'Hidden'
                }
                tone={
                  !config.accessSharingUnlocked
                    ? 'muted'
                    : config.accessSharingEnabled
                      ? 'coral'
                      : 'amber'
                }
                compact
              />
            }
          />
          <Card
            accent={config.accessSharingUnlocked && config.accessSharingEnabled ? 'coral' : 'none'}
            style={styles.card}
          >
            <View style={styles.dangerWarningBox}>
              <AlertTriangle size={16} color={colors.coral} style={{ marginTop: 1 }} />
              <Text style={styles.dangerWarningText}>
                Sharing account access is risky: anyone you add can run commands directly from your Telegram account (sending or deleting messages, managing media, and for Sudoers even running Python or shell commands). Share access ONLY with people you completely trust, and prefer limited access (per-command Grants or Share access) instead of full Sudo.
              </Text>
            </View>

            {!config.accessSharingUnlocked ? (
              <Button
                label="Unlock Sharing Account Access (Passphrase)"
                variant="danger"
                compact
                icon={<Lock size={14} color={colors.coral} />}
                onPress={() => {
                  haptic.warning();
                  setAccessPassphrase('');
                  setAccessPassphraseError(null);
                  setAccessUnlockModalOpen(true);
                }}
                fullWidth
              />
            ) : (
              <View style={{ gap: spacing.sm }}>
                {config.accessSharingEnabled ? (
                  <Button
                    label="Hide Access Tab"
                    variant="outline"
                    compact
                    icon={<EyeOff size={14} color={colors.textSecondary} />}
                    onPress={handleDisableAccessSharing}
                    fullWidth
                  />
                ) : (
                  <HoldToConfirmButton
                    label="Hold 10s to Show Access Tab"
                    holdingLabel="Keep holding to show Access tab..."
                    durationMs={10_000}
                    tone="coral"
                    icon={<ShieldAlert size={15} color={colors.coral} />}
                    onConfirm={handleEnableAccessSharing}
                  />
                )}
                <Button
                  label="Re-Lock Sharing Account Access"
                  variant="danger"
                  compact
                  icon={<Lock size={14} color={colors.coral} />}
                  onPress={handleRelockAccessSharing}
                  fullWidth
                />
              </View>
            )}
          </Card>
        </View>

        {/* 4. ACCOUNT, BACKUP & ABOUT */}
        <View onLayout={registerSection('account')}>
          <GroupTitle
            icon={<UserCircle size={16} color={colors.sakura} />}
            title="Account, Backup & About"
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

            {/* Settings Backup (5s Hold to Export JSON — excludes sessionString) */}
            <Text style={styles.fieldLabelStandalone}>Settings Backup (JSON)</Text>
            <View style={styles.amberWarningBox}>
              <AlertTriangle size={15} color={colors.amber} style={{ marginTop: 1 }} />
              <Text style={styles.amberWarningText}>
                Exported JSON may contain personal configuration and sensitive data such as API keys or bot tokens (your Telegram session string is excluded). Do not share it publicly.
              </Text>
            </View>

            <HoldToConfirmButton
              label={
                settingsCopied
                  ? 'Settings JSON Copied!'
                  : 'Hold 5s to Export Settings (Copy JSON)'
              }
              holdingLabel="Hold to copy settings JSON..."
              durationMs={5_000}
              tone="amber"
              icon={
                settingsCopied ? (
                  <Check size={14} color={colors.amber} />
                ) : (
                  <Download size={14} color={colors.amber} />
                )
              }
              onConfirm={handleExportSettings}
            />

            <Button
              label="Import Settings (Paste JSON)"
              variant="outline"
              compact
              icon={<Upload size={13} color={colors.textSecondary} />}
              onPress={() => {
                haptic.light();
                setImportError(null);
                setImportJsonText('');
                setImportModalOpen(true);
              }}
              fullWidth
              style={{ marginTop: spacing.sm }}
            />

            <Divider />

            {/* Session String Export (Hidden by default; 5s hold to unlock) */}
            <Text style={styles.fieldLabelStandalone}>Telegram Session String</Text>
            {!sessionUnlocked ? (
              <>
                <View style={styles.dangerWarningBox}>
                  <KeyRound size={15} color={colors.coral} style={{ marginTop: 1 }} />
                  <Text style={styles.dangerWarningText}>
                    Hidden for safety. Anyone with your session string gets full access to your Telegram account without needing your password or OTP.
                  </Text>
                </View>
                <HoldToConfirmButton
                  label="Hold 5s to Unlock Session String"
                  holdingLabel="Keep holding to unlock session..."
                  durationMs={5_000}
                  tone="coral"
                  icon={<KeyRound size={14} color={colors.coral} />}
                  onConfirm={() => setSessionUnlocked(true)}
                />
              </>
            ) : (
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
                  <Button
                    label="Lock"
                    variant="outline"
                    compact
                    icon={<Lock size={13} color={colors.textSecondary} />}
                    onPress={() => {
                      haptic.light();
                      setSessionRevealed(false);
                      setSessionUnlocked(false);
                    }}
                  />
                </View>
              </View>
            )}

            <Button
              label="Sign Out"
              variant="danger"
              icon={<LogOut size={15} color={colors.coral} />}
              onPress={confirmSignOut}
              fullWidth
              style={{ marginTop: spacing.md }}
            />

            <Divider />

            {/* About NekoUB & Developer Attribution */}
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

            <Pressable
              onPress={() => {
                haptic.light();
                void Linking.openURL(DEVELOPER_URL);
              }}
              style={styles.devCard}
            >
              <View style={{ flex: 1 }}>
                <Text style={styles.devLabel}>Developed by</Text>
                <Text style={styles.devName}>
                  {DEVELOPER_NAME}{' '}
                  <Text style={styles.devHandle}>({DEVELOPER_HANDLE})</Text>
                </Text>
                <Text style={styles.devUrl}>{DEVELOPER_URL}</Text>
              </View>
              <ExternalLink size={16} color={colors.sakura} />
            </Pressable>

            <View style={styles.creditsBox}>
              <Info size={14} color={colors.textMuted} style={{ marginTop: 2 }} />
              <Text style={styles.creditsText}>
                MIT License • Package dev.kmohzaid.nekoub • Built with TypeScript, MTProto & Embedded Python 3.12 (Chaquopy) on Android. Inspired by Ultroid, Catuserbot, UniBorg, Userge, UsergeX, and UltroidX. Nya~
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

      {/* Unlock Sharing Account Access Passphrase Modal */}
      <ModalSheet
        visible={accessUnlockModalOpen}
        title="Unlock Sharing Account Access"
        subtitle="Passphrase required — high-risk feature"
        onClose={() => setAccessUnlockModalOpen(false)}
        footer={
          <Button
            label="Unlock Sharing Account Access"
            variant="danger"
            loading={unlockingAccess}
            icon={<Unlock size={14} color={colors.coral} />}
            onPress={handleConfirmUnlockAccessSharing}
            fullWidth
          />
        }
      >
        <View style={styles.dangerWarningBox}>
          <AlertTriangle size={16} color={colors.coral} style={{ marginTop: 1 }} />
          <Text style={styles.dangerWarningText}>
            Sharing account access is risky and lets other users run commands through your Telegram account. Share it ONLY with people you completely trust, and stick to limited access (per-command Grants or Share users) instead of full Sudo whenever possible.
          </Text>
        </View>
        <Text style={styles.helperIntro}>
          Unlocking reveals the Access tab, Delegated Prefixes, and the Sudo &amp; Share plugin on this device. You can re-lock it anytime in Settings.
        </Text>
        <FieldInput
          label="Sharing Access Passphrase"
          value={accessPassphrase}
          onChangeText={(v) => {
            setAccessPassphrase(v);
            if (accessPassphraseError) setAccessPassphraseError(null);
          }}
          placeholder="Enter passphrase..."
          error={accessPassphraseError}
          secret
          mono
          autoCapitalize="none"
          autoCorrect={false}
          containerStyle={{ marginBottom: 0 }}
        />
      </ModalSheet>

      {/* Unlock Chat Restrictions Passphrase Modal */}
      <ModalSheet
        visible={restrictionsModalOpen}
        title="Unlock Chat Restrictions"
        subtitle="Passphrase required to bypass hardcoded chat limits"
        onClose={() => setRestrictionsModalOpen(false)}
        footer={
          <Button
            label="Unlock Restrictions"
            variant="primary"
            loading={unlockingRestrictions}
            icon={<Unlock size={14} color={colors.textInverse} />}
            onPress={handleConfirmUnlockRestrictions}
            fullWidth
          />
        }
      >
        <Text style={styles.helperIntro}>
          Restricted chats normally limit NekoUB to {RESTRICTED_CHAT_ALLOWED_COMMANDS.map((c) => `.${c}`).join(', ')} in simple mode so it does not violate anti-userbot rules. Enter the passphrase to disable these restrictions on this device.
        </Text>
        <FieldInput
          label="Restrictions Passphrase"
          value={restrictionsPassphrase}
          onChangeText={(v) => {
            setRestrictionsPassphrase(v);
            if (restrictionsPassphraseError) setRestrictionsPassphraseError(null);
          }}
          placeholder="Enter passphrase..."
          error={restrictionsPassphraseError}
          secret
          mono
          autoCapitalize="none"
          autoCorrect={false}
          containerStyle={{ marginBottom: 0 }}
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
  subGroupHeading: {
    fontSize: 13,
    fontWeight: '700',
    color: colors.lavender,
    marginBottom: spacing.sm + 2,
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
  dangerWarningBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    backgroundColor: colors.coralSoft,
    borderColor: colors.coralBorder,
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing.sm + 2,
    marginBottom: spacing.md,
  },
  dangerWarningText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
    color: colors.textPrimary,
  },
  amberWarningBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    backgroundColor: colors.amberSoft,
    borderColor: colors.amberBorder,
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing.sm + 2,
    marginBottom: spacing.md,
  },
  amberWarningText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
    color: colors.amber,
  },
  mintInfoBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    backgroundColor: colors.mintSoft,
    borderColor: colors.mintBorder,
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing.sm + 2,
    marginBottom: spacing.md,
  },
  mintInfoText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
    color: colors.mint,
  },
  fieldLabelStandalone: {
    fontSize: 12.5,
    fontWeight: '600',
    color: colors.textSecondary,
    marginBottom: 8,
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
    flexWrap: 'wrap',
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
  devCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    backgroundColor: colors.sakuraSoft,
    borderColor: colors.sakuraBorder,
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  devLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: colors.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  devName: {
    fontSize: 14.5,
    fontWeight: '700',
    color: colors.textPrimary,
    marginTop: 2,
  },
  devHandle: {
    color: colors.sakura,
  },
  devUrl: {
    fontFamily: fontMono,
    fontSize: 11.5,
    color: colors.lavender,
    marginTop: 2,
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
});
