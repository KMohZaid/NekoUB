import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  FlatList,
  Image,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Constants from 'expo-constants';
import {
  Bot,
  CheckSquare,
  Clock,
  Compass,
  ExternalLink,
  FlaskConical,
  Lock,
  Mic,
  PartyPopper,
  RefreshCw,
  Search,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Sticker,
  Wrench,
  X,
} from 'lucide-react-native';
import {
  RESTRICTED_CHAT_ALLOWED_COMMANDS,
  buildTelegramChatDeepLinks,
} from '../../engine/chat-restrictions';
import { verifyPluginPassphrase } from '../../engine/plugin-lock';
import type {
  CommandDef,
  PluginCategory,
  PluginRuntimeInfo,
  PluginStatus,
  RestrictedChatInfo,
} from '../../engine/types';
import {
  PLUGIN_FILTER_TABS,
  mapPluginCategoryToFilter,
  type PluginFilterTab,
  type SettingsSectionId,
} from '../constants/presets';
import { useEngine } from '../context/EngineContext';
import { Button, FieldInput, ModalSheet, StatusPill, type BadgeTone } from '../components';
import { hasInlinePluginConfig, PluginConfigPanel } from '../components/PluginConfigPanel';
import { colors, fontMono, haptic, radii, spacing, typography } from '../theme';

interface PluginsScreenProps {
  onConfigureSection: (section: SettingsSectionId) => void;
}

function getCategoryIcon(category: PluginCategory, color: string): React.JSX.Element {
  switch (category) {
    case 'Core':
      return <Compass size={18} color={color} />;
    case 'AI & Tools':
      return <Bot size={18} color={color} />;
    case 'Stickers':
      return <Sticker size={18} color={color} />;
    case 'Media':
      return <Mic size={18} color={color} />;
    case 'Productivity':
      return <CheckSquare size={18} color={color} />;
    case 'Automations':
      return <Clock size={18} color={color} />;
    case 'Fun / Spam':
      return <PartyPopper size={18} color={color} />;
    case 'Examples':
      return <FlaskConical size={18} color={color} />;
    case 'Utility':
    default:
      return <Wrench size={18} color={color} />;
  }
}

function getCategoryAccent(category: PluginCategory): { fg: string; bg: string } {
  switch (category) {
    case 'Core':
      return { fg: colors.sakura, bg: colors.sakuraSoft };
    case 'AI & Tools':
      return { fg: colors.lavender, bg: colors.lavenderSoft };
    case 'Media':
    case 'Stickers':
      return { fg: colors.sky, bg: colors.skySoft };
    case 'Productivity':
    case 'Automations':
      return { fg: colors.mint, bg: colors.mintSoft };
    case 'Fun / Spam':
      return { fg: colors.amber, bg: colors.amberSoft };
    default:
      return { fg: colors.textSecondary, bg: colors.input };
  }
}

function getStatusBadge(status: PluginStatus): { label: string; tone: BadgeTone } {
  switch (status) {
    case 'loaded':
      return { label: 'Loaded', tone: 'mint' };
    case 'skipped':
      return { label: 'Needs Config', tone: 'amber' };
    case 'failed':
      return { label: 'Error', tone: 'coral' };
    case 'disabled':
    default:
      return { label: 'Disabled', tone: 'muted' };
  }
}

function getChatInitials(title: string): string {
  const parts = title.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'TG';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

export function PluginsScreen({ onConfigureSection }: PluginsScreenProps): React.JSX.Element {
  const {
    engine,
    snapshot,
    config,
    setPluginEnabled,
    updateConfig,
    reloadPlugins,
    refreshRestrictedChats,
  } = useEngine();
  const [search, setSearch] = useState('');
  const [activeFilter, setActiveFilter] = useState<PluginFilterTab>('All');
  const [selectedPluginId, setSelectedPluginId] = useState<string | null>(null);
  const [togglingIds, setTogglingIds] = useState<Record<string, boolean>>({});
  const [reloading, setReloading] = useState(false);
  const [refreshingRestricted, setRefreshingRestricted] = useState(false);

  // Passphrase unlock modal for locked plugins (e.g. spam)
  const [unlockTarget, setUnlockTarget] = useState<PluginRuntimeInfo | null>(null);
  const [passphraseInput, setPassphraseInput] = useState('');
  const [passphraseError, setPassphraseError] = useState<string | null>(null);
  const [unlocking, setUnlocking] = useState(false);

  const expectedPassphraseHash =
    (Constants.expoConfig?.extra as { lockedPluginPassphraseHash?: string } | undefined)
      ?.lockedPluginPassphraseHash ?? '';

  const primaryPrefix = config.cmdPrefix?.[0] || '.';

  const plugins = useMemo(
    () => snapshot.plugins.filter((p) => !p.hidden),
    [snapshot.plugins],
  );
  const loadedVisibleCount = useMemo(
    () => plugins.filter((p) => p.status === 'loaded').length,
    [plugins],
  );
  const restrictedChats = snapshot.restrictedChats ?? [];
  const restrictionsUnlocked = Boolean(config.restrictedChatsUnlocked);
  const allowedCmdsLabel = RESTRICTED_CHAT_ALLOWED_COMMANDS.map(
    (cmd) => `${primaryPrefix}${cmd}`,
  ).join(', ');

  useEffect(() => {
    if (snapshot.state === 'running' && restrictedChats.length === 0) {
      void refreshRestrictedChats();
    }
  }, [snapshot.state, refreshRestrictedChats]);

  const handleRefreshRestrictedChats = useCallback(async () => {
    setRefreshingRestricted(true);
    haptic.light();
    try {
      await refreshRestrictedChats();
    } finally {
      setRefreshingRestricted(false);
    }
  }, [refreshRestrictedChats]);

  const handleOpenRestrictedChat = useCallback(async (chat: RestrictedChatInfo) => {
    haptic.light();
    const { primary, fallback } = buildTelegramChatDeepLinks(chat);
    try {
      await Linking.openURL(primary);
    } catch {
      try {
        await Linking.openURL(fallback);
      } catch {
        // Ignore if no Telegram client or browser can handle link
      }
    }
  }, []);

  const filterCounts = useMemo(() => {
    const counts: Record<PluginFilterTab, number> = {
      All: plugins.length,
      Core: 0,
      Utility: 0,
      Media: 0,
      'AI & Web': 0,
      Productivity: 0,
    };
    for (const p of plugins) {
      counts[mapPluginCategoryToFilter(p.category)] += 1;
    }
    return counts;
  }, [plugins]);

  const filteredPlugins = useMemo(() => {
    const q = search.trim().toLowerCase();
    return plugins.filter((p) => {
      if (activeFilter !== 'All' && mapPluginCategoryToFilter(p.category) !== activeFilter) {
        return false;
      }
      if (!q) return true;
      return (
        p.displayName.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        p.triggers.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [plugins, activeFilter, search]);

  const selectedPlugin = useMemo(
    () => plugins.find((p) => p.id === selectedPluginId) ?? null,
    [plugins, selectedPluginId],
  );

  const selectedCommands = useMemo<CommandDef[]>(() => {
    if (!selectedPluginId) return [];
    return engine
      .getAllCommands()
      .filter((entry) => entry.plugin.id === selectedPluginId)
      .map((entry) => entry.command);
  }, [engine, selectedPluginId, snapshot.loadedPluginCount, snapshot.commandCount]);

  const openUnlockModal = useCallback((plugin: PluginRuntimeInfo) => {
    setUnlockTarget(plugin);
    setPassphraseInput('');
    setPassphraseError(null);
  }, []);

  const handleConfirmUnlock = async () => {
    if (!unlockTarget) return;
    if (!expectedPassphraseHash) {
      setPassphraseError('This build does not have an unlock passphrase configured.');
      haptic.error();
      return;
    }
    if (!passphraseInput.trim()) {
      setPassphraseError('Enter the unlock passphrase.');
      haptic.warning();
      return;
    }
    if (!verifyPluginPassphrase(passphraseInput, expectedPassphraseHash)) {
      setPassphraseError('Incorrect passphrase.');
      haptic.error();
      return;
    }

    setUnlocking(true);
    try {
      const targetId = unlockTarget.id;
      await updateConfig({
        unlockedPlugins: {
          ...(config.unlockedPlugins ?? {}),
          [targetId]: true,
        },
      });
      await setPluginEnabled(targetId, true);
      haptic.success();
      setUnlockTarget(null);
      setPassphraseInput('');
      setPassphraseError(null);
    } finally {
      setUnlocking(false);
    }
  };

  const handleToggle = useCallback(
    async (pluginId: string, next: boolean) => {
      const info = plugins.find((p) => p.id === pluginId);
      if (next && info?.locked) {
        haptic.warning();
        openUnlockModal(info);
        return;
      }
      haptic.selection();
      setTogglingIds((prev) => ({ ...prev, [pluginId]: true }));
      try {
        await setPluginEnabled(pluginId, next);
      } finally {
        setTogglingIds((prev) => {
          const copy = { ...prev };
          delete copy[pluginId];
          return copy;
        });
      }
    },
    [openUnlockModal, plugins, setPluginEnabled],
  );

  const handleReloadAll = async () => {
    setReloading(true);
    try {
      await reloadPlugins();
      haptic.success();
    } finally {
      setReloading(false);
    }
  };

  const renderItem = useCallback(
    ({ item }: { item: PluginRuntimeInfo }) => {
      const accent = getCategoryAccent(item.category);
      const statusBadge = getStatusBadge(item.status);
      const busy = Boolean(togglingIds[item.id]);
      const configurable = hasInlinePluginConfig(item.id);

      return (
        <Pressable
          onPress={() => {
            haptic.light();
            setSelectedPluginId(item.id);
          }}
          style={({ pressed }) => [
            styles.pluginCard,
            pressed && styles.pluginCardPressed,
          ]}
        >
          <View style={styles.pluginTopRow}>
            <View style={[styles.pluginIconWrap, { backgroundColor: accent.bg }]}>
              {getCategoryIcon(item.category, accent.fg)}
            </View>
            <View style={styles.pluginMeta}>
              <View style={styles.pluginTitleRow}>
                <Text style={styles.pluginName} numberOfLines={1}>
                  {item.displayName}
                </Text>
                {item.locked ? (
                  <StatusPill label="Locked" tone="coral" compact />
                ) : (
                  <StatusPill label={statusBadge.label} tone={statusBadge.tone} compact />
                )}
              </View>
              <Text style={styles.pluginCategory}>
                {item.category} • {item.commandCount} cmd{item.commandCount === 1 ? '' : 's'}
              </Text>
            </View>
            {item.locked ? (
              <Pressable
                onPress={(e) => {
                  e.stopPropagation();
                  haptic.warning();
                  openUnlockModal(item);
                }}
                hitSlop={6}
                style={styles.lockIconBtn}
                accessibilityLabel={`Unlock ${item.displayName}`}
              >
                <Lock size={15} color={colors.coral} />
              </Pressable>
            ) : configurable ? (
              <Pressable
                onPress={(e) => {
                  e.stopPropagation();
                  haptic.light();
                  setSelectedPluginId(item.id);
                }}
                hitSlop={6}
                style={styles.configIconBtn}
                accessibilityLabel={`Configure ${item.displayName}`}
              >
                <Settings2 size={15} color={colors.lavender} />
              </Pressable>
            ) : null}
            <Switch
              value={item.enabled}
              disabled={busy}
              onValueChange={(next) => {
                void handleToggle(item.id, next);
              }}
              trackColor={{ false: colors.border, true: colors.sakuraBorder }}
              thumbColor={item.enabled ? colors.sakura : colors.textMuted}
            />
          </View>

          <Text style={styles.pluginDesc} numberOfLines={2}>
            {item.description}
          </Text>

          {item.note ? (
            <View
              style={[
                styles.noteBox,
                item.status === 'failed' ? styles.noteBoxError : styles.noteBoxWarn,
              ]}
            >
              <Text
                style={[
                  styles.noteText,
                  item.status === 'failed' ? { color: colors.coral } : { color: colors.amber },
                ]}
                numberOfLines={2}
              >
                {item.note}
              </Text>
            </View>
          ) : null}

          {item.triggers.length > 0 ? (
            <View style={styles.triggerRow}>
              {item.triggers.slice(0, 5).map((trig) => (
                <View key={trig} style={styles.triggerChip}>
                  <Text style={styles.triggerChipText}>
                    {primaryPrefix}
                    {trig}
                  </Text>
                </View>
              ))}
              {item.triggers.length > 5 ? (
                <Text style={styles.moreTriggers}>+{item.triggers.length - 5} more</Text>
              ) : null}
            </View>
          ) : null}
        </Pressable>
      );
    },
    [handleToggle, primaryPrefix, togglingIds],
  );

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      {/* Header */}
      <View style={styles.header}>
        <View>
          <Text style={styles.title}>Plugins</Text>
          <Text style={styles.subtitle}>
            {loadedVisibleCount} loaded of {plugins.length} public plugins
          </Text>
        </View>
        <Button
          label="Reload"
          variant="secondary"
          compact
          loading={reloading}
          icon={<RefreshCw size={14} color={colors.lavender} />}
          onPress={handleReloadAll}
        />
      </View>

      {/* Search Bar */}
      <View style={styles.searchWrap}>
        <Search size={17} color={colors.textMuted} />
        <TextInput
          value={search}
          onChangeText={setSearch}
          placeholder="Search plugins, commands, or descriptions..."
          placeholderTextColor={colors.textMuted}
          selectionColor={colors.sakura}
          style={styles.searchInput}
          autoCapitalize="none"
          autoCorrect={false}
        />
        {search.length > 0 ? (
          <Pressable onPress={() => setSearch('')} hitSlop={8}>
            <X size={16} color={colors.textSecondary} />
          </Pressable>
        ) : null}
      </View>

      {/* Category Filter Pills */}
      <View style={styles.filterBarWrap}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.filterBar}
        >
          {PLUGIN_FILTER_TABS.map((tab) => {
            const active = activeFilter === tab;
            return (
              <Pressable
                key={tab}
                onPress={() => {
                  haptic.selection();
                  setActiveFilter(tab);
                }}
                style={[styles.filterPill, active && styles.filterPillActive]}
              >
                <Text style={[styles.filterText, active && styles.filterTextActive]}>
                  {tab}
                </Text>
                <Text style={[styles.filterCount, active && styles.filterCountActive]}>
                  {filterCounts[tab]}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      {/* Virtualized Plugin List */}
      <FlatList
        data={filteredPlugins}
        keyExtractor={(item) => item.id}
        renderItem={renderItem}
        contentContainerStyle={styles.listContent}
        showsVerticalScrollIndicator={false}
        initialNumToRender={12}
        maxToRenderPerBatch={10}
        windowSize={7}
        removeClippedSubviews
        ListHeaderComponent={
          <View
            style={[
              styles.restrictedCard,
              restrictionsUnlocked ? styles.restrictedCardUnlocked : styles.restrictedCardActive,
            ]}
          >
            <View style={styles.restrictedHeader}>
              <View
                style={[
                  styles.restrictedIconBox,
                  restrictionsUnlocked
                    ? styles.restrictedIconBoxUnlocked
                    : styles.restrictedIconBoxActive,
                ]}
              >
                {restrictionsUnlocked ? (
                  <ShieldCheck size={16} color={colors.mint} />
                ) : (
                  <ShieldAlert size={16} color={colors.amber} />
                )}
              </View>
              <View style={{ flex: 1 }}>
                <View style={styles.restrictedTitleRow}>
                  <Text style={styles.restrictedTitle}>Restricted Chats Policy</Text>
                  <StatusPill
                    label={restrictionsUnlocked ? 'Unlocked' : 'Protected'}
                    tone={restrictionsUnlocked ? 'mint' : 'amber'}
                    compact
                  />
                </View>
                <Text style={styles.restrictedSubtitle}>
                  {restrictionsUnlocked
                    ? 'Passphrase override active — all enabled plugins work normally'
                    : `Only ${allowedCmdsLabel} run in restricted chats`}
                </Text>
              </View>
              {snapshot.state === 'running' ? (
                <Pressable
                  onPress={() => {
                    void handleRefreshRestrictedChats();
                  }}
                  disabled={refreshingRestricted}
                  hitSlop={8}
                  style={styles.restrictedRefreshBtn}
                  accessibilityLabel="Refresh restricted chats"
                >
                  <RefreshCw
                    size={14}
                    color={refreshingRestricted ? colors.textMuted : colors.lavender}
                  />
                </Pressable>
              ) : null}
            </View>

            <Text style={styles.restrictedBody}>
              {restrictionsUnlocked
                ? 'Chat restrictions have been unlocked in Settings. You can re-lock them anytime from Settings → Chat Restrictions.'
                : `Some chats do not allow userbots. To stay compliant, NekoUB ignores all other commands and automations in restricted chats and only allows ${allowedCmdsLabel} in simple mode (react only, brief Done/Fail reply, or one sticker in reply).`}
            </Text>

            {restrictedChats.length > 0 ? (
              <View style={styles.restrictedListWrap}>
                <Text style={styles.restrictedListLabel}>
                  Restricted chats you&apos;re in ({restrictedChats.length})
                </Text>
                {restrictedChats.map((chat) => (
                  <Pressable
                    key={chat.chatId}
                    onPress={() => {
                      void handleOpenRestrictedChat(chat);
                    }}
                    style={({ pressed }) => [
                      styles.restrictedChatRow,
                      pressed && styles.restrictedChatRowPressed,
                    ]}
                  >
                    {chat.photoDataUri ? (
                      <Image
                        source={{ uri: chat.photoDataUri }}
                        style={styles.restrictedChatAvatar}
                        resizeMode="cover"
                      />
                    ) : (
                      <View style={styles.restrictedChatAvatarFallback}>
                        <Text style={styles.restrictedChatAvatarText}>
                          {getChatInitials(chat.title)}
                        </Text>
                      </View>
                    )}
                    <View style={{ flex: 1 }}>
                      <Text style={styles.restrictedChatTitle} numberOfLines={1}>
                        {chat.title}
                      </Text>
                      <View style={styles.restrictedChatMetaRow}>
                        {chat.username ? (
                          <Text style={styles.restrictedChatUsername} numberOfLines={1}>
                            @{chat.username}
                          </Text>
                        ) : null}
                        <Text style={styles.restrictedChatId} numberOfLines={1}>
                          {chat.chatId}
                        </Text>
                      </View>
                    </View>
                    <ExternalLink size={14} color={colors.lavender} />
                  </Pressable>
                ))}
              </View>
            ) : null}

            <View style={styles.restrictedFooter}>
              <Text style={styles.restrictedFooterHint}>
                {restrictionsUnlocked
                  ? 'Manage restriction override in Settings.'
                  : 'Have the unlock passphrase? Manage in Settings.'}
              </Text>
              <Pressable
                onPress={() => {
                  haptic.light();
                  onConfigureSection('restrictions');
                }}
                hitSlop={6}
                style={styles.restrictedSettingsLink}
              >
                <Text style={styles.restrictedSettingsLinkText}>
                  {restrictionsUnlocked ? 'Settings' : 'Unlock'}
                </Text>
                <ExternalLink size={12} color={colors.sakura} />
              </Pressable>
            </View>
          </View>
        }
        ListEmptyComponent={
          <View style={styles.emptyState}>
            <Text style={styles.emptyTitle}>No matching plugins</Text>
            <Text style={styles.emptySubtitle}>
              Try clearing your search filter or switching categories.
            </Text>
          </View>
        }
      />

      {/* Plugin Detail + Inline Configuration Modal (Scrollable) */}
      <ModalSheet
        visible={Boolean(selectedPlugin)}
        title={selectedPlugin?.displayName ?? 'Plugin Details'}
        subtitle={
          selectedPlugin
            ? `${selectedPlugin.category}  •  id: ${selectedPlugin.id}`
            : undefined
        }
        onClose={() => setSelectedPluginId(null)}
      >
        {selectedPlugin ? (
          <View>
            <View style={styles.detailTopCard}>
              <View style={styles.detailStatusRow}>
                <StatusPill
                  label={getStatusBadge(selectedPlugin.status).label}
                  tone={getStatusBadge(selectedPlugin.status).tone}
                  dot
                />
                <View style={styles.detailToggleWrap}>
                  <Text style={styles.detailToggleLabel}>
                    {selectedPlugin.enabled ? 'Enabled' : 'Disabled'}
                  </Text>
                  <Switch
                    value={selectedPlugin.enabled}
                    disabled={Boolean(togglingIds[selectedPlugin.id])}
                    onValueChange={(next) => {
                      void handleToggle(selectedPlugin.id, next);
                    }}
                    trackColor={{ false: colors.border, true: colors.sakuraBorder }}
                    thumbColor={selectedPlugin.enabled ? colors.sakura : colors.textMuted}
                  />
                </View>
              </View>
              <Text style={styles.detailDesc}>{selectedPlugin.description}</Text>
              {selectedPlugin.note ? (
                <View
                  style={[
                    styles.noteBox,
                    selectedPlugin.status === 'failed'
                      ? styles.noteBoxError
                      : styles.noteBoxWarn,
                  ]}
                >
                  <Text
                    style={[
                      styles.noteText,
                      selectedPlugin.status === 'failed'
                        ? { color: colors.coral }
                        : { color: colors.amber },
                    ]}
                  >
                    {selectedPlugin.note}
                  </Text>
                </View>
              ) : null}
            </View>

            <Text style={styles.commandsHeading}>
              Commands ({selectedCommands.length || selectedPlugin.triggers.length})
            </Text>

            {selectedCommands.length > 0 ? (
              selectedCommands.map((cmd) => (
                <View key={cmd.trigger} style={styles.cmdCard}>
                  <View style={styles.cmdHeader}>
                    <Text style={styles.cmdTrigger}>
                      {primaryPrefix}
                      {cmd.trigger}
                    </Text>
                    <View style={styles.cmdAccessPills}>
                      {cmd.ownerOnly ? (
                        <StatusPill label="Owner Only" tone="coral" compact />
                      ) : (
                        <>
                          {cmd.share ? (
                            <StatusPill label="Share" tone="mint" compact />
                          ) : null}
                          {cmd.sudo !== false ? (
                            <StatusPill label="Sudo" tone="lavender" compact />
                          ) : null}
                        </>
                      )}
                    </View>
                  </View>

                  {cmd.aliases && cmd.aliases.length > 0 ? (
                    <Text style={styles.cmdAliases}>
                      Aliases: {cmd.aliases.map((a) => `${primaryPrefix}${a}`).join(', ')}
                    </Text>
                  ) : null}

                  <Text style={styles.cmdDesc}>{cmd.description}</Text>

                  {cmd.usage ? (
                    <View style={styles.usageBox}>
                      <Text style={styles.usageText}>{cmd.usage}</Text>
                    </View>
                  ) : null}

                  {cmd.options && cmd.options.length > 0 ? (
                    <View style={styles.optionsList}>
                      <Text style={styles.subLabel}>Flags & Options</Text>
                      {cmd.options.map((opt) => {
                        const flags = [
                          opt.short ? `-${opt.short}` : null,
                          opt.long ? `--${opt.long}` : null,
                          ...(opt.aliases ?? []).map((a) => (a.startsWith('-') ? a : `-${a}`)),
                        ]
                          .filter(Boolean)
                          .join(', ');
                        return (
                          <View key={opt.name} style={styles.optionRow}>
                            <Text style={styles.optionFlag}>
                              {flags || opt.name}
                              {opt.metavar ? ` <${opt.metavar}>` : ''}
                            </Text>
                            {opt.description ? (
                              <Text style={styles.optionDesc}>{opt.description}</Text>
                            ) : null}
                          </View>
                        );
                      })}
                    </View>
                  ) : null}

                  {cmd.examples && cmd.examples.length > 0 ? (
                    <View style={styles.optionsList}>
                      <Text style={styles.subLabel}>Examples</Text>
                      {cmd.examples.map((ex, i) => (
                        <View key={`${ex.command}-${i}`} style={styles.exampleRow}>
                          <Text style={styles.exampleCmd}>{ex.command}</Text>
                          {ex.description ? (
                            <Text style={styles.exampleDesc}>{ex.description}</Text>
                          ) : null}
                        </View>
                      ))}
                    </View>
                  ) : null}
                </View>
              ))
            ) : selectedPlugin.triggers.length > 0 ? (
              <View style={styles.cmdCard}>
                <Text style={styles.cmdDesc}>
                  Enable this plugin to inspect live flag metadata. Declared triggers:
                </Text>
                <View style={[styles.triggerRow, { marginTop: spacing.sm }]}>
                  {selectedPlugin.triggers.map((t) => (
                    <View key={t} style={styles.triggerChip}>
                      <Text style={styles.triggerChipText}>
                        {primaryPrefix}
                        {t}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>
            ) : (
              <Text style={typography.caption}>This plugin registers background listeners only.</Text>
            )}

            {selectedPlugin.locked ? (
              <View style={styles.lockedBanner}>
                <Lock size={15} color={colors.coral} />
                <Text style={styles.lockedBannerText}>
                  This plugin is locked to prevent abuse. Enter the passphrase to unlock and enable it.
                </Text>
                <Button
                  label="Unlock"
                  variant="danger"
                  compact
                  onPress={() => {
                    const target = selectedPlugin;
                    setSelectedPluginId(null);
                    openUnlockModal(target);
                  }}
                />
              </View>
            ) : (
              <PluginConfigPanel
                pluginId={selectedPlugin.id}
                onOpenSettingsSection={(sec) => {
                  setSelectedPluginId(null);
                  onConfigureSection(sec);
                }}
              />
            )}
          </View>
        ) : null}
      </ModalSheet>

      {/* Passphrase Unlock Modal */}
      <ModalSheet
        visible={Boolean(unlockTarget)}
        title={`Unlock ${unlockTarget?.displayName ?? 'Plugin'}`}
        subtitle="Restricted plugin — passphrase required"
        onClose={() => setUnlockTarget(null)}
        footer={
          <Button
            label="Unlock & Enable"
            variant="primary"
            loading={unlocking}
            icon={<Lock size={14} color={colors.textInverse} />}
            onPress={handleConfirmUnlock}
            fullWidth
          />
        }
      >
        <Text style={styles.unlockDesc}>
          This plugin is locked to prevent spam or abuse. Enter the passphrase provided by the developer to unlock it on this device.
        </Text>
        <FieldInput
          label="Unlock Passphrase"
          value={passphraseInput}
          onChangeText={(v) => {
            setPassphraseInput(v);
            if (passphraseError) setPassphraseError(null);
          }}
          placeholder="Enter passphrase..."
          error={passphraseError}
          secret
          mono
          autoCapitalize="none"
          autoCorrect={false}
          containerStyle={{ marginBottom: 0 }}
        />
      </ModalSheet>
    </SafeAreaView>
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
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.input,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.md,
    marginHorizontal: spacing.lg,
    paddingHorizontal: spacing.md,
    height: 44,
    gap: spacing.sm,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    color: colors.textPrimary,
  },
  filterBarWrap: {
    marginTop: spacing.md,
    marginBottom: spacing.sm,
  },
  filterBar: {
    paddingHorizontal: spacing.lg,
    gap: spacing.sm,
  },
  filterPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 13,
    paddingVertical: 7,
    borderRadius: radii.pill,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
  },
  filterPillActive: {
    backgroundColor: colors.sakuraSoft,
    borderColor: colors.sakura,
  },
  filterText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: colors.textSecondary,
  },
  filterTextActive: {
    color: colors.sakura,
  },
  filterCount: {
    fontFamily: fontMono,
    fontSize: 11,
    color: colors.textMuted,
  },
  filterCountActive: {
    color: colors.sakura,
  },
  listContent: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.xs,
    paddingBottom: spacing.xxxl,
    gap: spacing.md,
  },
  pluginCard: {
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md + 2,
  },
  pluginCardPressed: {
    borderColor: colors.sakuraBorder,
    backgroundColor: colors.cardElevated,
  },
  pluginTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  configIconBtn: {
    width: 32,
    height: 32,
    borderRadius: radii.md,
    backgroundColor: colors.lavenderSoft,
    borderWidth: 1,
    borderColor: colors.lavenderBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  lockIconBtn: {
    width: 32,
    height: 32,
    borderRadius: radii.md,
    backgroundColor: colors.coralSoft,
    borderWidth: 1,
    borderColor: colors.coralBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  lockedBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: colors.coralSoft,
    borderWidth: 1,
    borderColor: colors.coralBorder,
    borderRadius: radii.md,
    padding: spacing.md,
    marginTop: spacing.lg,
  },
  lockedBannerText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
    color: colors.textPrimary,
  },
  unlockDesc: {
    ...typography.caption,
    lineHeight: 18,
    marginBottom: spacing.md,
  },
  pluginIconWrap: {
    width: 40,
    height: 40,
    borderRadius: radii.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pluginMeta: {
    flex: 1,
  },
  pluginTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  pluginName: {
    fontSize: 15,
    fontWeight: '700',
    color: colors.textPrimary,
    flexShrink: 1,
  },
  pluginCategory: {
    ...typography.caption,
    marginTop: 2,
  },
  pluginDesc: {
    ...typography.bodySecondary,
    marginTop: spacing.sm + 2,
  },
  noteBox: {
    borderRadius: radii.sm,
    borderWidth: 1,
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: 6,
    marginTop: spacing.sm,
  },
  noteBoxWarn: {
    backgroundColor: colors.amberSoft,
    borderColor: colors.amberBorder,
  },
  noteBoxError: {
    backgroundColor: colors.coralSoft,
    borderColor: colors.coralBorder,
  },
  noteText: {
    fontSize: 12,
    fontWeight: '500',
  },
  triggerRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
    marginTop: spacing.sm + 2,
  },
  triggerChip: {
    backgroundColor: colors.input,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: radii.sm,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  triggerChipText: {
    fontFamily: fontMono,
    fontSize: 11.5,
    color: colors.lavender,
  },
  moreTriggers: {
    fontSize: 11.5,
    color: colors.textMuted,
  },
  emptyState: {
    alignItems: 'center',
    paddingVertical: 48,
  },
  emptyTitle: {
    ...typography.h3,
    marginBottom: 4,
  },
  emptySubtitle: {
    ...typography.caption,
  },
  detailTopCard: {
    backgroundColor: colors.input,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    marginBottom: spacing.lg,
  },
  detailStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.sm,
  },
  detailToggleWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  detailToggleLabel: {
    fontSize: 12.5,
    fontWeight: '600',
    color: colors.textSecondary,
  },
  detailDesc: {
    ...typography.body,
    color: colors.textSecondary,
  },
  commandsHeading: {
    ...typography.label,
    color: colors.lavender,
    marginBottom: spacing.sm + 2,
  },
  cmdCard: {
    backgroundColor: colors.cardElevated,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  cmdHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    marginBottom: 4,
  },
  cmdTrigger: {
    fontFamily: fontMono,
    fontSize: 15,
    fontWeight: '700',
    color: colors.sakura,
  },
  cmdAccessPills: {
    flexDirection: 'row',
    gap: 5,
  },
  cmdAliases: {
    fontFamily: fontMono,
    fontSize: 11.5,
    color: colors.textMuted,
    marginBottom: 6,
  },
  cmdDesc: {
    ...typography.bodySecondary,
  },
  usageBox: {
    backgroundColor: colors.canvas,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: 7,
    marginTop: spacing.sm,
  },
  usageText: {
    fontFamily: fontMono,
    fontSize: 12,
    color: colors.sky,
  },
  optionsList: {
    marginTop: spacing.sm + 2,
    paddingTop: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    gap: 6,
  },
  subLabel: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.4,
    textTransform: 'uppercase',
    color: colors.textMuted,
  },
  optionRow: {
    gap: 2,
  },
  optionFlag: {
    fontFamily: fontMono,
    fontSize: 12,
    color: colors.lavender,
    fontWeight: '600',
  },
  optionDesc: {
    fontSize: 12,
    color: colors.textSecondary,
  },
  exampleRow: {
    gap: 2,
  },
  exampleCmd: {
    fontFamily: fontMono,
    fontSize: 12,
    color: colors.mint,
  },
  exampleDesc: {
    fontSize: 12,
    color: colors.textMuted,
  },
  modalFooter: {
    gap: spacing.sm,
  },
  restrictedCard: {
    borderRadius: radii.lg,
    borderWidth: 1,
    padding: spacing.md,
    gap: spacing.sm + 2,
  },
  restrictedCardActive: {
    backgroundColor: '#1E1826',
    borderColor: colors.amberBorder,
  },
  restrictedCardUnlocked: {
    backgroundColor: '#132022',
    borderColor: colors.mintBorder,
  },
  restrictedHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm + 2,
  },
  restrictedIconBox: {
    width: 34,
    height: 34,
    borderRadius: radii.md,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  restrictedIconBoxActive: {
    backgroundColor: colors.amberSoft,
    borderColor: colors.amberBorder,
  },
  restrictedIconBoxUnlocked: {
    backgroundColor: colors.mintSoft,
    borderColor: colors.mintBorder,
  },
  restrictedTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  restrictedTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  restrictedSubtitle: {
    fontSize: 11.5,
    color: colors.textSecondary,
    marginTop: 2,
  },
  restrictedRefreshBtn: {
    width: 30,
    height: 30,
    borderRadius: radii.sm,
    backgroundColor: colors.input,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  restrictedBody: {
    fontSize: 12,
    lineHeight: 17.5,
    color: colors.textSecondary,
  },
  restrictedListWrap: {
    gap: spacing.xs + 2,
    paddingTop: spacing.xs,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  restrictedListLabel: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.4,
    textTransform: 'uppercase',
    color: colors.amber,
  },
  restrictedChatRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm + 2,
    backgroundColor: colors.card,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: spacing.sm,
  },
  restrictedChatRowPressed: {
    borderColor: colors.sakuraBorder,
    backgroundColor: colors.cardElevated,
  },
  restrictedChatAvatar: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: 1,
    borderColor: colors.border,
  },
  restrictedChatAvatarFallback: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: colors.lavenderSoft,
    borderWidth: 1,
    borderColor: colors.lavenderBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  restrictedChatAvatarText: {
    fontSize: 13,
    fontWeight: '700',
    color: colors.lavender,
  },
  restrictedChatTitle: {
    fontSize: 13.5,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  restrictedChatMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 2,
  },
  restrictedChatUsername: {
    fontFamily: fontMono,
    fontSize: 11.5,
    color: colors.sakura,
  },
  restrictedChatId: {
    fontFamily: fontMono,
    fontSize: 11,
    color: colors.textMuted,
  },
  restrictedFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingTop: spacing.xs,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  restrictedFooterHint: {
    flex: 1,
    fontSize: 11.5,
    color: colors.textMuted,
  },
  restrictedSettingsLink: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radii.pill,
    backgroundColor: colors.sakuraSoft,
    borderWidth: 1,
    borderColor: colors.sakuraBorder,
  },
  restrictedSettingsLinkText: {
    fontSize: 12,
    fontWeight: '700',
    color: colors.sakura,
  },
});
