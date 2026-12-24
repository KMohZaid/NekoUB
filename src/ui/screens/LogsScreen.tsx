import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import {
  AlertTriangle,
  Check,
  Copy,
  Search,
  Terminal,
  Trash2,
  X,
} from 'lucide-react-native';
import type { LogEntry, LogLevel } from '../../engine/types';
import { useEngine } from '../context/EngineContext';
import { Button, HoldToConfirmButton } from '../components';
import {
  colors,
  fontMono,
  formatTimestamp,
  haptic,
  radii,
  spacing,
  typography,
} from '../theme';

type LogFilter = 'ALL' | LogLevel;

const FILTERS: readonly { id: LogFilter; label: string; color: string }[] = [
  { id: 'ALL', label: 'ALL', color: colors.sakura },
  { id: 'DEBUG', label: 'DEBUG', color: colors.textSecondary },
  { id: 'INFO', label: 'INFO', color: colors.sky },
  { id: 'WARNING', label: 'WARN', color: colors.amber },
  { id: 'ERROR', label: 'ERROR', color: colors.coral },
];

function shortLevel(level: LogLevel): string {
  switch (level) {
    case 'DEBUG':
      return 'DBG';
    case 'INFO':
      return 'INF';
    case 'WARNING':
      return 'WRN';
    case 'ERROR':
      return 'ERR';
  }
}

function levelStyles(level: LogLevel): { fg: string; bg: string } {
  switch (level) {
    case 'ERROR':
      return { fg: colors.coral, bg: colors.coralSoft };
    case 'WARNING':
      return { fg: colors.amber, bg: colors.amberSoft };
    case 'INFO':
      return { fg: colors.sky, bg: colors.skySoft };
    case 'DEBUG':
    default:
      return { fg: colors.textMuted, bg: colors.input };
  }
}

export function LogsScreen(): React.JSX.Element {
  const { logs, clearLogs } = useEngine();
  const [filter, setFilter] = useState<LogFilter>('ALL');
  const [search, setSearch] = useState('');
  const [copied, setCopied] = useState(false);
  const listRef = useRef<FlatList<LogEntry> | null>(null);

  const filteredLogs = useMemo(() => {
    const q = search.trim().toLowerCase();
    const out: LogEntry[] = [];
    // Show newest entries first so live updates are immediately visible at top
    for (let i = logs.length - 1; i >= 0; i--) {
      const entry = logs[i];
      if (filter !== 'ALL' && entry.level !== filter) continue;
      if (
        q &&
        !entry.message.toLowerCase().includes(q) &&
        !entry.logger.toLowerCase().includes(q)
      ) {
        continue;
      }
      out.push(entry);
    }
    return out;
  }, [logs, filter, search]);

  const handleCopy = async () => {
    const formatted = filteredLogs
      .slice()
      .reverse()
      .map(
        (e) =>
          `[${formatTimestamp(e.timestamp)}] ${e.level.padEnd(7)} ${e.logger}: ${e.message}`,
      )
      .join('\n');
    await Clipboard.setStringAsync(formatted || '(No logs)');
    haptic.success();
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleClear = () => {
    haptic.medium();
    clearLogs();
  };

  const renderItem = useCallback(({ item }: { item: LogEntry }) => {
    const badge = levelStyles(item.level);
    return (
      <View style={styles.logRow}>
        <View style={styles.logMetaRow}>
          <Text style={styles.timestamp}>{formatTimestamp(item.timestamp)}</Text>
          <View style={[styles.levelPill, { backgroundColor: badge.bg }]}>
            <Text style={[styles.levelText, { color: badge.fg }]}>
              {shortLevel(item.level)}
            </Text>
          </View>
          <Text style={styles.loggerTag} numberOfLines={1}>
            {item.logger}
          </Text>
        </View>
        <Text style={styles.logMessage} selectable>
          {item.message}
        </Text>
      </View>
    );
  }, []);

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      {/* Header */}
      <View style={styles.header}>
        <View>
          <Text style={styles.title}>Live Console</Text>
          <Text style={styles.subtitle}>
            {filteredLogs.length} of {logs.length} entries (newest first)
          </Text>
        </View>
        <View style={styles.headerBtns}>
          <Button
            label={copied ? 'Copied' : 'Copy'}
            variant="secondary"
            compact
            icon={
              copied ? (
                <Check size={14} color={colors.mint} />
              ) : (
                <Copy size={14} color={colors.lavender} />
              )
            }
            onPress={handleCopy}
          />
        </View>
      </View>

      {/* Persistent Logs + 10s Hold-to-Clear Guard */}
      <View style={styles.clearGuardWrap}>
        <HoldToConfirmButton
          label="Hold 10s to Clear Logs"
          holdingLabel="Clearing logs..."
          durationMs={10_000}
          tone="coral"
          compact
          disabled={logs.length === 0}
          icon={<Trash2 size={14} color={colors.coral} />}
          onConfirm={handleClear}
        />
        <Text style={styles.clearGuardNote}>
          Logs are persisted across restarts and app updates. A 10-second hold prevents accidental clearing because older logs help diagnose why commands or background tasks failed.
        </Text>
      </View>

      {/* Privacy Warning Banner */}
      <View style={styles.privacyBanner}>
        <AlertTriangle size={16} color={colors.amber} style={{ marginTop: 1 }} />
        <Text style={styles.privacyText}>
          Logs may contain private chat IDs or account info — do not share publicly. To report an issue, share them only with the developer Zaidu (
          <Text
            style={styles.privacyLink}
            onPress={() => {
              haptic.light();
              void Linking.openURL('https://t.me/SaudagarAli');
            }}
          >
            @SaudagarAli
          </Text>
          ).
        </Text>
      </View>

      {/* Search Box */}
      <View style={styles.searchWrap}>
        <Search size={16} color={colors.textMuted} />
        <TextInput
          value={search}
          onChangeText={setSearch}
          placeholder="Filter logs by message or logger tag..."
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

      {/* Level Filter Pills */}
      <View style={styles.filterWrap}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.filterBar}
        >
          {FILTERS.map((f) => {
            const active = filter === f.id;
            return (
              <Pressable
                key={f.id}
                onPress={() => {
                  haptic.selection();
                  setFilter(f.id);
                }}
                style={[
                  styles.filterPill,
                  active && {
                    backgroundColor: colors.cardElevated,
                    borderColor: f.color,
                  },
                ]}
              >
                <View style={[styles.filterDot, { backgroundColor: f.color }]} />
                <Text
                  style={[
                    styles.filterLabel,
                    active && { color: f.color },
                  ]}
                >
                  {f.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      {/* Monospace Console List */}
      <FlatList
        ref={listRef}
        data={filteredLogs}
        keyExtractor={(item) => String(item.id)}
        renderItem={renderItem}
        contentContainerStyle={styles.consoleContent}
        showsVerticalScrollIndicator={false}
        initialNumToRender={24}
        maxToRenderPerBatch={20}
        windowSize={9}
        removeClippedSubviews
        ListEmptyComponent={
          <View style={styles.emptyWrap}>
            <Terminal size={28} color={colors.textMuted} />
            <Text style={styles.emptyTitle}>Console is quiet</Text>
            <Text style={styles.emptySub}>
              Runtime logs, plugin traces, and command dispatches appear here in real time.
            </Text>
          </View>
        }
      />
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
    gap: spacing.sm,
  },
  title: {
    ...typography.h1,
    fontSize: 24,
  },
  subtitle: {
    ...typography.caption,
    marginTop: 2,
  },
  headerBtns: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  privacyBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    marginHorizontal: spacing.lg,
    marginBottom: spacing.sm + 2,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    borderRadius: radii.md,
    backgroundColor: colors.amberSoft,
    borderWidth: 1,
    borderColor: colors.amberBorder,
  },
  privacyText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
    color: colors.amber,
  },
  privacyLink: {
    color: colors.sakura,
    fontWeight: '700',
    textDecorationLine: 'underline',
  },
  clearGuardWrap: {
    marginHorizontal: spacing.lg,
    marginBottom: spacing.md,
    gap: spacing.xs,
  },
  clearGuardNote: {
    fontSize: 11.5,
    color: colors.textMuted,
    lineHeight: 16,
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
    height: 42,
    gap: spacing.sm,
  },
  searchInput: {
    flex: 1,
    fontFamily: fontMono,
    fontSize: 13,
    color: colors.textPrimary,
  },
  filterWrap: {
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
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radii.pill,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
  },
  filterDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  filterLabel: {
    fontFamily: fontMono,
    fontSize: 11.5,
    fontWeight: '700',
    color: colors.textSecondary,
  },
  consoleContent: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.xs,
    paddingBottom: spacing.xxxl,
    gap: 6,
  },
  logRow: {
    backgroundColor: colors.card,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 1,
    gap: 4,
  },
  logMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  timestamp: {
    fontFamily: fontMono,
    fontSize: 11,
    color: colors.textMuted,
  },
  levelPill: {
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 5,
  },
  levelText: {
    fontFamily: fontMono,
    fontSize: 10.5,
    fontWeight: '700',
  },
  loggerTag: {
    fontFamily: fontMono,
    fontSize: 11.5,
    fontWeight: '600',
    color: colors.lavender,
    flex: 1,
  },
  logMessage: {
    fontFamily: fontMono,
    fontSize: 12,
    lineHeight: 17,
    color: colors.textPrimary,
  },
  emptyWrap: {
    alignItems: 'center',
    paddingVertical: 64,
    paddingHorizontal: spacing.xl,
    gap: spacing.sm,
  },
  emptyTitle: {
    ...typography.h3,
  },
  emptySub: {
    ...typography.caption,
    textAlign: 'center',
    maxWidth: 270,
  },
});
