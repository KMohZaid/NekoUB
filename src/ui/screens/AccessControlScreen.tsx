import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import {
  AlertTriangle,
  Ban,
  Key,
  Plus,
  Shield,
  Trash2,
  UserCheck,
  Users,
  X,
} from 'lucide-react-native';
import type {
  IgnoredChatRecord,
  ShareUserRecord,
  SudoerRecord,
  UserGrantSummary,
} from '../../engine/types';
import { useEngine } from '../context/EngineContext';
import { Button, FieldInput, ModalSheet, StatusPill } from '../components';
import { colors, fontMono, haptic, radii, spacing, typography } from '../theme';

type AccessTab = 'sudoers' | 'share' | 'grants' | 'ignored';

const TABS: readonly { id: AccessTab; label: string }[] = [
  { id: 'sudoers', label: 'Sudoers' },
  { id: 'share', label: 'Share' },
  { id: 'grants', label: 'Grants' },
  { id: 'ignored', label: 'Ignored' },
];

export function AccessControlScreen(): React.JSX.Element {
  const { engine, config } = useEngine();
  const [tab, setTab] = useState<AccessTab>('sudoers');
  const [loading, setLoading] = useState(false);

  const [sudoers, setSudoers] = useState<SudoerRecord[]>([]);
  const [shareUsers, setShareUsers] = useState<ShareUserRecord[]>([]);
  const [grants, setGrants] = useState<UserGrantSummary[]>([]);
  const [ignoredChats, setIgnoredChats] = useState<IgnoredChatRecord[]>([]);

  // Add modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [targetIdInput, setTargetIdInput] = useState('');
  const [firstNameInput, setFirstNameInput] = useState('');
  const [lastNameInput, setLastNameInput] = useState('');
  const [commandInput, setCommandInput] = useState('');
  const [modalError, setModalError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [s, sh, g, ig] = await Promise.all([
        engine.stores.access.listSudoers(),
        engine.stores.access.listShareUsers(),
        engine.stores.access.listAllGrants(),
        engine.stores.access.listIgnoredChats(),
      ]);
      setSudoers(s);
      setShareUsers(sh);
      setGrants(g);
      setIgnoredChats(ig);
    } finally {
      setLoading(false);
    }
  }, [engine]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const grantableCommands = useMemo(() => {
    return engine
      .getAllCommands()
      .filter(({ command }) => !command.ownerOnly && command.grantable !== false)
      .map(({ command }) => command.trigger)
      .sort();
  }, [engine]);

  const stripPrefixes = useCallback(
    (raw: string) => {
      const allPrefixes = `${config.cmdPrefix || '.$'}${config.delegatedPrefix || ',#?'}/`;
      let out = raw.trim().toLowerCase();
      while (out.length > 0 && allPrefixes.includes(out[0])) {
        out = out.slice(1);
      }
      return out;
    },
    [config.cmdPrefix, config.delegatedPrefix],
  );

  const openAddModal = () => {
    setTargetIdInput('');
    setFirstNameInput('');
    setLastNameInput('');
    setCommandInput('');
    setModalError(null);
    setModalOpen(true);
  };

  const handleAdd = async () => {
    setModalError(null);
    const trimmedId = targetIdInput.trim();
    const numericId = Number(trimmedId);
    if (!trimmedId || !Number.isInteger(numericId) || numericId === 0) {
      setModalError(
        tab === 'ignored'
          ? 'Enter a valid numeric Chat ID (e.g. -1001234567890).'
          : 'Enter a valid numeric Telegram User ID.',
      );
      haptic.warning();
      return;
    }

    if (tab !== 'ignored' && numericId < 0) {
      setModalError('Telegram User IDs must be positive integers.');
      haptic.warning();
      return;
    }

    setSubmitting(true);
    try {
      if (tab === 'sudoers') {
        await engine.stores.access.addSudoer(
          numericId,
          firstNameInput.trim() || null,
          lastNameInput.trim() || null,
        );
      } else if (tab === 'share') {
        await engine.stores.access.addShareUser(
          numericId,
          firstNameInput.trim() || null,
          lastNameInput.trim() || null,
        );
      } else if (tab === 'grants') {
        const cleaned = stripPrefixes(commandInput);
        if (!cleaned) {
          setModalError('Enter or tap a command name to grant.');
          setSubmitting(false);
          return;
        }
        const resolved = engine.resolveCanonicalCommand(cleaned);
        if (resolved && (resolved.command.ownerOnly || resolved.command.grantable === false)) {
          setModalError(`"${resolved.command.trigger}" is restricted and cannot be granted.`);
          setSubmitting(false);
          return;
        }
        const canonical = resolved ? resolved.command.trigger : cleaned;
        await engine.stores.access.grantCommand(numericId, canonical);
      } else {
        await engine.stores.access.ignoreChat(numericId, firstNameInput.trim() || null);
      }
      haptic.success();
      setModalOpen(false);
      await loadAll();
    } catch (err) {
      haptic.error();
      setModalError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const copyId = (id: number) => {
    void Clipboard.setStringAsync(String(id));
    haptic.selection();
  };

  const confirmRemoveSudoer = (item: SudoerRecord) => {
    Alert.alert('Remove Sudoer', `Remove user ${item.userId} from Sudoers?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: async () => {
          await engine.stores.access.removeSudoer(item.userId);
          haptic.medium();
          await loadAll();
        },
      },
    ]);
  };

  const confirmRemoveShare = (item: ShareUserRecord) => {
    Alert.alert('Remove Share User', `Remove user ${item.userId} from Share Users?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: async () => {
          await engine.stores.access.removeShareUser(item.userId);
          haptic.medium();
          await loadAll();
        },
      },
    ]);
  };

  const handleRevokeGrant = async (userId: number, command: string) => {
    await engine.stores.access.revokeCommand(userId, command);
    haptic.light();
    await loadAll();
  };

  const confirmResetUserGrants = (item: UserGrantSummary) => {
    Alert.alert(
      'Reset All Grants',
      `Revoke all ${item.commands.length} granted commands for user ${item.userId}?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Reset All',
          style: 'destructive',
          onPress: async () => {
            await engine.stores.access.resetGrants(item.userId);
            haptic.medium();
            await loadAll();
          },
        },
      ],
    );
  };

  const confirmUnignoreChat = (item: IgnoredChatRecord) => {
    Alert.alert(
      'Unignore Chat',
      `Allow delegated commands in ${item.title || item.chatId} again?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Unignore',
          style: 'destructive',
          onPress: async () => {
            await engine.stores.access.unignoreChat(item.chatId);
            haptic.medium();
            await loadAll();
          },
        },
      ],
    );
  };

  const tabCounts: Record<AccessTab, number> = {
    sudoers: sudoers.length,
    share: shareUsers.length,
    grants: grants.length,
    ignored: ignoredChats.length,
  };

  const tabBannerText: Record<AccessTab, string> = {
    sudoers: `Sudoers can run sudo-enabled commands with delegated prefixes (${config.delegatedPrefix || ',#?'}) and bypass Ignored Chats.`,
    share: `Share users can run shareable commands (.ping, .ai, .tr, .say, .vn, .id, .info, .help) with delegated prefixes (${config.delegatedPrefix || ',#?'}).`,
    grants: 'Explicit per-user command grants allow specific users to invoke individual commands without full Sudo access.',
    ignored: 'Delegated commands from Share users and Grant holders are silently ignored in these chats (Owner & Sudoers remain exempt).',
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      {/* Header */}
      <View style={styles.header}>
        <View>
          <Text style={styles.title}>Access Control</Text>
          <Text style={styles.subtitle}>
            Delegated prefixes: {config.delegatedPrefix || ',#?'}
          </Text>
        </View>
        <Button
          label="Add"
          variant="primary"
          compact
          icon={<Plus size={15} color={colors.textInverse} />}
          onPress={openAddModal}
        />
      </View>

      {/* Account Access Security Warning */}
      <View style={styles.securityBanner}>
        <AlertTriangle size={17} color={colors.coral} style={{ marginTop: 1 }} />
        <View style={{ flex: 1 }}>
          <Text style={styles.securityBannerTitle}>High Risk — Account Access Sharing</Text>
          <Text style={styles.securityBannerText}>
            Sharing account access is risky: anyone added here can execute commands directly through your Telegram account:
            {'\n'}• Sudoers: near-full control (including .eval Python &amp; .exec shell if enabled, plus reading, sending, and deleting messages).
            {'\n'}• Share Users &amp; Grants: run delegated commands as your account.
            {'\n'}Share ONLY with people you completely trust, and always prefer limited access (specific Grants or Share) instead of full Sudo.
          </Text>
        </View>
      </View>

      {/* Segmented Control */}
      <View style={styles.segmentWrap}>
        {TABS.map((t) => {
          const active = tab === t.id;
          return (
            <Pressable
              key={t.id}
              onPress={() => {
                haptic.selection();
                setTab(t.id);
              }}
              style={[styles.segmentBtn, active && styles.segmentBtnActive]}
            >
              <Text style={[styles.segmentLabel, active && styles.segmentLabelActive]}>
                {t.label}
              </Text>
              <Text style={[styles.segmentCount, active && styles.segmentCountActive]}>
                {tabCounts[t.id]}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {/* Info Banner */}
      <View style={styles.infoBanner}>
        <Text style={styles.infoBannerText}>{tabBannerText[tab]}</Text>
      </View>

      {/* Tab Lists */}
      {tab === 'sudoers' ? (
        <FlatList
          data={sudoers}
          keyExtractor={(i) => String(i.userId)}
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl
              refreshing={loading}
              onRefresh={loadAll}
              tintColor={colors.sakura}
            />
          }
          renderItem={({ item }) => {
            const label = [item.firstName, item.lastName].filter(Boolean).join(' ').trim();
            return (
              <View style={styles.rowCard}>
                <View style={[styles.avatarBox, { backgroundColor: colors.sakuraSoft }]}>
                  <Shield size={18} color={colors.sakura} />
                </View>
                <Pressable style={styles.rowBody} onPress={() => copyId(item.userId)}>
                  <Text style={styles.rowTitle}>{label || `User ${item.userId}`}</Text>
                  <Text style={styles.rowId}>ID: {item.userId}</Text>
                </Pressable>
                <Pressable
                  onPress={() => confirmRemoveSudoer(item)}
                  hitSlop={10}
                  style={styles.deleteBtn}
                >
                  <Trash2 size={17} color={colors.coral} />
                </Pressable>
              </View>
            );
          }}
          ListEmptyComponent={
            <EmptyListState
              icon={<Shield size={28} color={colors.textMuted} />}
              title="No sudoers added"
              subtitle="Add trusted users who can execute delegated admin commands."
            />
          }
        />
      ) : null}

      {tab === 'share' ? (
        <FlatList
          data={shareUsers}
          keyExtractor={(i) => String(i.userId)}
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl
              refreshing={loading}
              onRefresh={loadAll}
              tintColor={colors.sakura}
            />
          }
          renderItem={({ item }) => {
            const label = [item.firstName, item.lastName].filter(Boolean).join(' ').trim();
            return (
              <View style={styles.rowCard}>
                <View style={[styles.avatarBox, { backgroundColor: colors.mintSoft }]}>
                  <UserCheck size={18} color={colors.mint} />
                </View>
                <Pressable style={styles.rowBody} onPress={() => copyId(item.userId)}>
                  <Text style={styles.rowTitle}>{label || `User ${item.userId}`}</Text>
                  <Text style={styles.rowId}>ID: {item.userId}</Text>
                </Pressable>
                <Pressable
                  onPress={() => confirmRemoveShare(item)}
                  hitSlop={10}
                  style={styles.deleteBtn}
                >
                  <Trash2 size={17} color={colors.coral} />
                </Pressable>
              </View>
            );
          }}
          ListEmptyComponent={
            <EmptyListState
              icon={<Users size={28} color={colors.textMuted} />}
              title="No share users"
              subtitle="Share safe commands like .ai, .tr, and .say with friends."
            />
          }
        />
      ) : null}

      {tab === 'grants' ? (
        <FlatList
          data={grants}
          keyExtractor={(i) => String(i.userId)}
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl
              refreshing={loading}
              onRefresh={loadAll}
              tintColor={colors.sakura}
            />
          }
          renderItem={({ item }) => {
            const label = [item.firstName, item.lastName].filter(Boolean).join(' ').trim();
            return (
              <View style={styles.grantCard}>
                <View style={styles.grantTop}>
                  <View style={[styles.avatarBox, { backgroundColor: colors.lavenderSoft }]}>
                    <Key size={18} color={colors.lavender} />
                  </View>
                  <Pressable style={styles.rowBody} onPress={() => copyId(item.userId)}>
                    <Text style={styles.rowTitle}>{label || `User ${item.userId}`}</Text>
                    <Text style={styles.rowId}>ID: {item.userId}</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => confirmResetUserGrants(item)}
                    hitSlop={10}
                    style={styles.deleteBtn}
                  >
                    <Trash2 size={17} color={colors.coral} />
                  </Pressable>
                </View>
                <View style={styles.grantChips}>
                  {item.commands.map((cmd) => (
                    <Pressable
                      key={cmd}
                      onPress={() => {
                        void handleRevokeGrant(item.userId, cmd);
                      }}
                      style={styles.grantChip}
                    >
                      <Text style={styles.grantChipText}>.{cmd}</Text>
                      <X size={12} color={colors.lavender} />
                    </Pressable>
                  ))}
                </View>
              </View>
            );
          }}
          ListEmptyComponent={
            <EmptyListState
              icon={<Key size={28} color={colors.textMuted} />}
              title="No command grants"
              subtitle="Grant individual commands to specific users without making them sudoers."
            />
          }
        />
      ) : null}

      {tab === 'ignored' ? (
        <FlatList
          data={ignoredChats}
          keyExtractor={(i) => String(i.chatId)}
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl
              refreshing={loading}
              onRefresh={loadAll}
              tintColor={colors.sakura}
            />
          }
          renderItem={({ item }) => (
            <View style={styles.rowCard}>
              <View style={[styles.avatarBox, { backgroundColor: colors.amberSoft }]}>
                <Ban size={18} color={colors.amber} />
              </View>
              <Pressable style={styles.rowBody} onPress={() => copyId(item.chatId)}>
                <Text style={styles.rowTitle}>{item.title || `Chat ${item.chatId}`}</Text>
                <Text style={styles.rowId}>Chat ID: {item.chatId}</Text>
              </Pressable>
              <Pressable
                onPress={() => confirmUnignoreChat(item)}
                hitSlop={10}
                style={styles.deleteBtn}
              >
                <Trash2 size={17} color={colors.coral} />
              </Pressable>
            </View>
          )}
          ListEmptyComponent={
            <EmptyListState
              icon={<Ban size={28} color={colors.textMuted} />}
              title="No ignored chats"
              subtitle="Silence delegated share/grant commands in noisy group chats."
            />
          }
        />
      ) : null}

      {/* Add Entry Modal */}
      <ModalSheet
        visible={modalOpen}
        title={
          tab === 'sudoers'
            ? 'Add Sudoer'
            : tab === 'share'
              ? 'Add Share User'
              : tab === 'grants'
                ? 'Grant Command'
                : 'Ignore Chat'
        }
        onClose={() => setModalOpen(false)}
        footer={
          <Button
            label="Save to SQLite"
            onPress={handleAdd}
            loading={submitting}
            fullWidth
          />
        }
      >
        <FieldInput
          label={tab === 'ignored' ? 'Telegram Chat ID' : 'Telegram User ID'}
          value={targetIdInput}
          onChangeText={setTargetIdInput}
          placeholder={tab === 'ignored' ? '-1001234567890' : '123456789'}
          keyboardType="numbers-and-punctuation"
          mono
          error={modalError}
        />

        {tab === 'sudoers' || tab === 'share' ? (
          <>
            <FieldInput
              label="First Name / Label (optional)"
              value={firstNameInput}
              onChangeText={setFirstNameInput}
              placeholder="Alice"
            />
            <FieldInput
              label="Last Name (optional)"
              value={lastNameInput}
              onChangeText={setLastNameInput}
              placeholder="Optional"
            />
          </>
        ) : null}

        {tab === 'ignored' ? (
          <FieldInput
            label="Chat Title / Label (optional)"
            value={firstNameInput}
            onChangeText={setFirstNameInput}
            placeholder="General Group"
          />
        ) : null}

        {tab === 'grants' ? (
          <>
            <FieldInput
              label="Command Trigger"
              value={commandInput}
              onChangeText={setCommandInput}
              placeholder="e.g. ping, ai, tr, say"
              autoCapitalize="none"
              autoCorrect={false}
              mono
            />
            {grantableCommands.length > 0 ? (
              <View style={styles.quickCmdWrap}>
                <Text style={styles.quickCmdLabel}>Tap a grantable command:</Text>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.quickCmdList}
                >
                  {grantableCommands.map((cmd) => (
                    <Pressable
                      key={cmd}
                      onPress={() => {
                        haptic.selection();
                        setCommandInput(cmd);
                      }}
                    >
                      <StatusPill
                        label={`.${cmd}`}
                        tone={stripPrefixes(commandInput) === cmd ? 'sakura' : 'muted'}
                        compact
                      />
                    </Pressable>
                  ))}
                </ScrollView>
              </View>
            ) : null}
          </>
        ) : null}
      </ModalSheet>
    </SafeAreaView>
  );
}

function EmptyListState({
  icon,
  title,
  subtitle,
}: {
  icon: React.ReactNode;
  title: string;
  subtitle: string;
}): React.JSX.Element {
  return (
    <View style={styles.emptyWrap}>
      <View style={styles.emptyIcon}>{icon}</View>
      <Text style={styles.emptyTitle}>{title}</Text>
      <Text style={styles.emptySub}>{subtitle}</Text>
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
  securityBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm + 2,
    marginHorizontal: spacing.lg,
    marginBottom: spacing.md,
    padding: spacing.md,
    borderRadius: radii.md,
    backgroundColor: colors.coralSoft,
    borderWidth: 1,
    borderColor: colors.coralBorder,
  },
  securityBannerTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: colors.coral,
    marginBottom: 3,
  },
  securityBannerText: {
    fontSize: 11.5,
    lineHeight: 16.5,
    color: colors.textPrimary,
  },
  title: {
    ...typography.h1,
    fontSize: 24,
  },
  subtitle: {
    ...typography.caption,
    fontFamily: fontMono,
    marginTop: 2,
  },
  segmentWrap: {
    flexDirection: 'row',
    marginHorizontal: spacing.lg,
    backgroundColor: colors.card,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 4,
    gap: 4,
  },
  segmentBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingVertical: 8,
    borderRadius: radii.sm + 2,
  },
  segmentBtnActive: {
    backgroundColor: colors.sakuraSoft,
    borderWidth: 1,
    borderColor: colors.sakuraBorder,
  },
  segmentLabel: {
    fontSize: 12.5,
    fontWeight: '600',
    color: colors.textSecondary,
  },
  segmentLabelActive: {
    color: colors.sakura,
  },
  segmentCount: {
    fontFamily: fontMono,
    fontSize: 11,
    color: colors.textMuted,
  },
  segmentCountActive: {
    color: colors.sakura,
  },
  infoBanner: {
    marginHorizontal: spacing.lg,
    marginTop: spacing.md,
    marginBottom: spacing.sm,
    backgroundColor: colors.input,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
  },
  infoBannerText: {
    fontSize: 12,
    lineHeight: 17,
    color: colors.textSecondary,
  },
  listContent: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    paddingBottom: spacing.xxxl,
    gap: spacing.sm + 2,
  },
  rowCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    gap: spacing.md,
  },
  grantCard: {
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    gap: spacing.sm + 2,
  },
  grantTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  avatarBox: {
    width: 40,
    height: 40,
    borderRadius: radii.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowBody: {
    flex: 1,
  },
  rowTitle: {
    fontSize: 14.5,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  rowId: {
    fontFamily: fontMono,
    fontSize: 12,
    color: colors.textMuted,
    marginTop: 2,
  },
  deleteBtn: {
    width: 36,
    height: 36,
    borderRadius: radii.sm + 2,
    backgroundColor: colors.coralSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  grantChips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    paddingTop: spacing.xs,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  grantChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.lavenderSoft,
    borderWidth: 1,
    borderColor: colors.lavenderBorder,
    borderRadius: radii.pill,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  grantChipText: {
    fontFamily: fontMono,
    fontSize: 12,
    fontWeight: '600',
    color: colors.lavender,
  },
  emptyWrap: {
    alignItems: 'center',
    paddingVertical: 56,
    paddingHorizontal: spacing.xl,
  },
  emptyIcon: {
    width: 56,
    height: 56,
    borderRadius: 18,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.md,
  },
  emptyTitle: {
    ...typography.h3,
    marginBottom: 4,
  },
  emptySub: {
    ...typography.caption,
    textAlign: 'center',
    maxWidth: 270,
  },
  quickCmdWrap: {
    marginBottom: spacing.md,
  },
  quickCmdLabel: {
    ...typography.caption,
    marginBottom: spacing.sm,
  },
  quickCmdList: {
    gap: spacing.sm,
  },
});
