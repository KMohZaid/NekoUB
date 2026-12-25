import React, { useEffect, useState } from 'react';
import {
  Image,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  Activity,
  AlertTriangle,
  ArrowDownToLine,
  BatteryCharging,
  Bell,
  Clock,
  Cpu,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  Layers,
  Play,
  Power,
  Puzzle,
  Radio,
  RefreshCw,
  ScrollText,
  ShieldCheck,
  Sparkles,
  Square,
  Sticker,
  Terminal,
  X,
  Zap,
} from 'lucide-react-native';
import type { EngineState, LogLevel } from '../../engine/types';
import { useEngine } from '../context/EngineContext';
import {
  Button,
  Card,
  HoldToConfirmButton,
  ModalSheet,
  SectionHeader,
  StatusPill,
  type BadgeTone,
} from '../components';
import {
  colors,
  fontMono,
  formatTimestamp,
  formatUptime,
  haptic,
  radii,
  spacing,
  typography,
} from '../theme';

interface DashboardScreenProps {
  onOpenLogs: () => void;
  onOpenPlugins: () => void;
  onOpenPermissions: () => void;
}

function getEngineStatusBadge(state: EngineState): { label: string; tone: BadgeTone } {
  switch (state) {
    case 'running':
      return { label: 'Online', tone: 'mint' };
    case 'starting':
      return { label: 'Connecting', tone: 'sky' };
    case 'reconnecting':
      return { label: 'Reconnecting', tone: 'amber' };
    case 'stopping':
      return { label: 'Stopping', tone: 'amber' };
    case 'error':
      return { label: 'Error', tone: 'coral' };
    case 'stopped':
    default:
      return { label: 'Stopped', tone: 'muted' };
  }
}

function levelColor(level: LogLevel): string {
  switch (level) {
    case 'ERROR':
      return colors.coral;
    case 'WARNING':
      return colors.amber;
    case 'INFO':
      return colors.sky;
    case 'DEBUG':
    default:
      return colors.textMuted;
  }
}

export function DashboardScreen({
  onOpenLogs,
  onOpenPlugins,
  onOpenPermissions,
}: DashboardScreenProps): React.JSX.Element {
  const {
    snapshot,
    config,
    logs,
    stats,
    permissions,
    appUpdate,
    startEngine,
    stopEngine,
    reconnectEngine,
    reloadPlugins,
    refreshStats,
    requestBatteryExemption,
    requestAllFilesAccess,
    requestMediaPermissions,
    requestNotificationsPermission,
    checkForUpdatesNow,
    downloadAndInstallUpdate,
    cancelUpdateDownload,
    installDownloadedUpdate,
  } = useEngine();

  const [toggling, setToggling] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [changelogOpen, setChangelogOpen] = useState(false);
  const [manualUpdateChecked, setManualUpdateChecked] = useState(false);
  const [liveUptimeMs, setLiveUptimeMs] = useState(snapshot.uptimeMs);

  // Tick live uptime smoothly every 1s only while running
  useEffect(() => {
    if (snapshot.state !== 'running' || !snapshot.startedAt) {
      setLiveUptimeMs(0);
      return;
    }
    const update = () => {
      setLiveUptimeMs(Math.max(0, Date.now() - (snapshot.startedAt ?? Date.now())));
    };
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [snapshot.state, snapshot.startedAt]);

  const profile = snapshot.account ?? config.accountProfile;
  const displayName =
    profile?.displayName ||
    [profile?.firstName, profile?.lastName].filter(Boolean).join(' ') ||
    'Connected Account';
  const profilePhotoUri =
    snapshot.account?.photoDataUri ?? config.accountProfile?.photoDataUri ?? null;
  const avatarInitials =
    displayName
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => Array.from(part)[0] ?? '')
      .join('')
      .toUpperCase() || 'U';

  const badge = getEngineStatusBadge(snapshot.state);
  const isRunningOrBusy =
    snapshot.state === 'running' ||
    snapshot.state === 'starting' ||
    snapshot.state === 'reconnecting';
  const isTransitioning =
    toggling || snapshot.state === 'starting' || snapshot.state === 'stopping';

  const handlePrimaryToggle = async () => {
    setToggling(true);
    try {
      if (isRunningOrBusy) {
        await stopEngine();
      } else {
        await startEngine();
      }
      haptic.success();
    } catch {
      haptic.error();
    } finally {
      setToggling(false);
    }
  };

  const handleReload = async () => {
    setReloading(true);
    try {
      await reloadPlugins();
      haptic.success();
    } catch {
      haptic.error();
    } finally {
      setReloading(false);
    }
  };

  const handlePullRefresh = async () => {
    setRefreshing(true);
    try {
      await refreshStats();
    } finally {
      setRefreshing(false);
    }
  };

  const recentLogs = logs.slice(-5).reverse();
  const totalPlugins = snapshot.totalPluginCount || 24;

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={handlePullRefresh}
            tintColor={colors.sakura}
            colors={[colors.sakura]}
          />
        }
      >
        {/* Top Greeting Bar */}
        <View style={styles.topBar}>
          <View style={styles.topBarBrand}>
            <View style={styles.brandIconWrap}>
              <Image
                source={require('../../../assets/splash-icon.png')}
                style={styles.brandIcon}
                resizeMode="contain"
              />
            </View>
            <View style={{ flexShrink: 1 }}>
              <Text style={styles.screenTitle} numberOfLines={1}>
                {config.clientName || 'NekoUB'}
              </Text>
              <Text style={styles.screenSubtitle}>Nya~ Mobile Telegram Userbot</Text>
            </View>
          </View>
          <StatusPill label={badge.label} tone={badge.tone} dot />
        </View>

        {/* Hero Userbot Card */}
        <Card
          accent={snapshot.state === 'running' ? 'mint' : snapshot.state === 'error' ? 'coral' : 'sakura'}
          style={styles.heroCard}
        >
          <View style={styles.heroHeader}>
            <View style={styles.heroAvatarWrap}>
              {profilePhotoUri ? (
                <Image
                  source={{ uri: profilePhotoUri }}
                  style={styles.heroAvatarImage}
                  resizeMode="cover"
                />
              ) : (
                <Text style={styles.heroAvatarInitials}>{avatarInitials}</Text>
              )}
            </View>
            <View style={styles.heroProfile}>
              <View style={styles.nameRow}>
                <Text style={styles.profileName} numberOfLines={1}>
                  {displayName}
                </Text>
                {profile?.isPremium ? (
                  <Sparkles size={14} color={colors.amber} />
                ) : null}
              </View>
              <Text style={styles.profileMeta} numberOfLines={1}>
                {profile?.username ? `@${profile.username}` : 'No username'}
                {profile?.id ? `  •  ID ${profile.id}` : ''}
              </Text>
              <View style={styles.heroPillsRow}>
                <View style={styles.uptimeChip}>
                  <Clock size={12} color={colors.lavender} />
                  <Text style={styles.uptimeText}>
                    {snapshot.state === 'running' ? formatUptime(liveUptimeMs) : 'Offline'}
                  </Text>
                </View>
                <View style={styles.prefixChip}>
                  <Text style={styles.prefixText}>
                    Prefix {config.cmdPrefix || '.$'}
                  </Text>
                </View>
              </View>
            </View>
          </View>

          {snapshot.lastError ? (
            <View style={styles.errorBox}>
              <AlertTriangle size={15} color={colors.coral} />
              <Text style={styles.errorBoxText} numberOfLines={3}>
                {snapshot.lastError}
              </Text>
            </View>
          ) : null}

          <View style={styles.heroActions}>
            <Button
              label={
                isRunningOrBusy
                  ? snapshot.state === 'starting'
                    ? 'Starting Userbot...'
                    : 'Stop Userbot'
                  : 'Start Userbot'
              }
              variant={isRunningOrBusy ? 'danger' : 'primary'}
              icon={
                isRunningOrBusy ? (
                  <Square size={16} color={colors.coral} fill={colors.coral} />
                ) : (
                  <Play size={16} color={colors.textInverse} fill={colors.textInverse} />
                )
              }
              loading={isTransitioning}
              onPress={handlePrimaryToggle}
              style={{ flex: 1 }}
            />
          </View>

          {snapshot.state === 'running' || snapshot.state === 'reconnecting' ? (
            <>
              <View style={styles.secondaryActions}>
                <HoldToConfirmButton
                  label="Reconnect (3s)"
                  holdingLabel="Reconnecting..."
                  durationMs={3_000}
                  tone="amber"
                  compact
                  icon={<RefreshCw size={13} color={colors.amber} />}
                  onConfirm={async () => {
                    await reconnectEngine();
                  }}
                  style={{ flex: 1 }}
                />
                <HoldToConfirmButton
                  label={reloading ? 'Reloading...' : 'Reload Plugins (3s)'}
                  holdingLabel="Reloading..."
                  durationMs={3_000}
                  tone="lavender"
                  compact
                  disabled={reloading}
                  icon={<Zap size={13} color={colors.lavender} />}
                  onConfirm={handleReload}
                  style={{ flex: 1 }}
                />
              </View>
              <Text style={styles.holdActionHint}>
                Hold for 3s to confirm — reconnecting or reloading plugins can interrupt ongoing commands and tasks.
              </Text>
            </>
          ) : null}

          <View style={styles.homeUpdateCheckRow}>
            <Button
              label={
                appUpdate.checking
                  ? 'Checking for Updates...'
                  : appUpdate.availableManifest
                    ? `Update v${appUpdate.availableManifest.versionName} Available`
                    : manualUpdateChecked
                      ? `Up to date${appUpdate.installedVersionName ? ` (v${appUpdate.installedVersionName})` : ''} • Check Again`
                      : 'Check for Updates'
              }
              variant="outline"
              compact
              loading={appUpdate.checking}
              icon={<ArrowDownToLine size={13} color={colors.textSecondary} />}
              onPress={() => {
                haptic.light();
                setManualUpdateChecked(true);
                void checkForUpdatesNow();
              }}
              fullWidth
            />
          </View>
        </Card>

        {/* In-App Update Card (shown between Start/Stop Hero and Background Health) */}
        {appUpdate.availableManifest && appUpdate.selectedApk ? (
          <Card accent="sakura" style={styles.updateCard}>
            <View style={styles.updateHeaderRow}>
              <View style={styles.updateIconBox}>
                <ArrowDownToLine size={18} color={colors.sakura} />
              </View>
              <View style={{ flex: 1 }}>
                <View style={styles.updateTitleRow}>
                  <Text style={styles.updateTitle}>
                    Update Available
                  </Text>
                  <StatusPill
                    label={`v${appUpdate.availableManifest.versionName}`}
                    tone="sakura"
                    compact
                  />
                </View>
                <Text style={styles.updateSubtitle}>
                  {appUpdate.installedVersionName
                    ? `Installed v${appUpdate.installedVersionName} → v${appUpdate.availableManifest.versionName}`
                    : `New release v${appUpdate.availableManifest.versionName} is ready`}
                  {appUpdate.selectedApk.asset.sizeBytes
                    ? `  •  ${(appUpdate.selectedApk.asset.sizeBytes / (1024 * 1024)).toFixed(1)} MB`
                    : ''}
                </Text>
              </View>
            </View>

            {appUpdate.downloading && appUpdate.downloadProgress ? (
              <View style={styles.updateProgressWrap}>
                <View style={styles.updateProgressMeta}>
                  <Text style={styles.updateProgressLabel}>
                    Downloading APK...
                    {appUpdate.downloadProgress.progress >= 0
                      ? ` ${Math.round(appUpdate.downloadProgress.progress * 100)}%`
                      : ''}
                  </Text>
                  <Text style={styles.updateProgressBytes}>
                    {(appUpdate.downloadProgress.bytesWritten / (1024 * 1024)).toFixed(1)}
                    {appUpdate.downloadProgress.totalBytes > 0
                      ? ` / ${(appUpdate.downloadProgress.totalBytes / (1024 * 1024)).toFixed(1)} MB`
                      : ' MB'}
                  </Text>
                </View>
                <View style={styles.updateProgressTrack}>
                  <View
                    style={[
                      styles.updateProgressFill,
                      {
                        width: `${
                          appUpdate.downloadProgress.progress >= 0
                            ? Math.max(4, Math.min(100, Math.round(appUpdate.downloadProgress.progress * 100)))
                            : 35
                        }%`,
                      },
                    ]}
                  />
                </View>
              </View>
            ) : null}

            {appUpdate.needsInstallPermission ? (
              <View style={styles.updateHintBox}>
                <AlertTriangle size={14} color={colors.amber} />
                <Text style={styles.updateHintText}>
                  Allow "Install unknown apps" for NekoUB in Android settings, then tap Install Update.
                </Text>
              </View>
            ) : null}

            {appUpdate.error ? (
              <View style={styles.errorBox}>
                <AlertTriangle size={14} color={colors.coral} />
                <Text style={styles.errorBoxText}>{appUpdate.error}</Text>
              </View>
            ) : null}

            <View style={styles.updateActionsRow}>
              <Button
                label="View Changelog"
                variant="secondary"
                compact
                icon={<FileText size={14} color={colors.lavender} />}
                onPress={() => {
                  haptic.light();
                  setChangelogOpen(true);
                }}
                style={{ flex: 1 }}
              />
              {appUpdate.downloading ? (
                <Button
                  label="Cancel"
                  variant="danger"
                  compact
                  icon={<X size={14} color={colors.coral} />}
                  onPress={() => {
                    haptic.medium();
                    void cancelUpdateDownload();
                  }}
                  style={{ flex: 1 }}
                />
              ) : appUpdate.downloadedPath &&
                appUpdate.downloadedVersionCode === appUpdate.availableManifest.versionCode ? (
                <Button
                  label="Install Update"
                  variant="primary"
                  compact
                  loading={appUpdate.installing}
                  icon={<ArrowDownToLine size={14} color={colors.textInverse} />}
                  onPress={() => {
                    haptic.medium();
                    void installDownloadedUpdate();
                  }}
                  style={{ flex: 1 }}
                />
              ) : (
                <Button
                  label="Download & Update"
                  variant="primary"
                  compact
                  icon={<ArrowDownToLine size={14} color={colors.textInverse} />}
                  onPress={() => {
                    haptic.medium();
                    void downloadAndInstallUpdate();
                  }}
                  style={{ flex: 1 }}
                />
              )}
            </View>
          </Card>
        ) : null}

        {/* Android Background Health Card */}
        <SectionHeader
          title="Android Background Health"
          subtitle="Keep MTProto & automations alive while screen is off"
        />
        <Card
          accent={stats.batteryOptimizationIgnored ? 'none' : 'amber'}
          style={styles.sectionCard}
        >
          <View style={styles.healthRow}>
            <View style={styles.healthIconBox}>
              <Bell
                size={18}
                color={stats.fgServiceRunning ? colors.mint : colors.textSecondary}
              />
            </View>
            <View style={styles.healthText}>
              <Text style={styles.healthTitle}>Persistent Notification</Text>
              <Text style={styles.healthSub}>
                {stats.fgServiceRunning
                  ? 'Foreground Service active in status bar'
                  : 'Starts automatically when userbot runs'}
              </Text>
            </View>
            <StatusPill
              label={stats.fgServiceRunning ? 'Active' : 'Standby'}
              tone={stats.fgServiceRunning ? 'mint' : 'muted'}
              compact
            />
          </View>

          <View style={styles.healthDivider} />

          <View style={styles.healthRow}>
            <View
              style={[
                styles.healthIconBox,
                !stats.batteryOptimizationIgnored && {
                  backgroundColor: colors.amberSoft,
                  borderColor: colors.amberBorder,
                },
              ]}
            >
              {stats.batteryOptimizationIgnored ? (
                <ShieldCheck size={18} color={colors.mint} />
              ) : (
                <BatteryCharging size={18} color={colors.amber} />
              )}
            </View>
            <View style={styles.healthText}>
              <Text style={styles.healthTitle}>Battery Optimization</Text>
              <Text style={styles.healthSub}>
                {stats.batteryOptimizationIgnored
                  ? 'Unrestricted — Android will not pause NekoUB'
                  : 'Restricted — Android Doze may disconnect background sockets'}
              </Text>
            </View>
            <StatusPill
              label={stats.batteryOptimizationIgnored ? 'Exempt' : 'Action'}
              tone={stats.batteryOptimizationIgnored ? 'mint' : 'amber'}
              compact
            />
          </View>

          <View style={styles.healthDivider} />

          <View style={styles.healthRow}>
            <View style={styles.healthIconBox}>
              <Cpu
                size={18}
                color={stats.wakeLockHeld ? colors.mint : colors.textSecondary}
              />
            </View>
            <View style={styles.healthText}>
              <Text style={styles.healthTitle}>CPU & Socket WakeLock</Text>
              <Text style={styles.healthSub}>
                {stats.wakeLockHeld
                  ? stats.powerSaveMode
                    ? 'Active — shielding background MTProto from Battery Saver'
                    : 'Active — prevents Android Doze from pausing commands'
                  : 'Off — enable Keep-Alive WakeLock in Settings for instant background replies'}
              </Text>
            </View>
            <StatusPill
              label={stats.wakeLockHeld ? 'Held' : 'Off'}
              tone={stats.wakeLockHeld ? 'mint' : 'amber'}
              compact
            />
          </View>

          <View style={styles.healthDivider} />

          <View style={styles.healthRow}>
            <View style={styles.healthIconBox}>
              <Radio
                size={18}
                color={
                  stats.transportMode === 'tcp' ? colors.sky : colors.lavender
                }
              />
            </View>
            <View style={styles.healthText}>
              <Text style={styles.healthTitle}>MTProto Transport</Text>
              <Text style={styles.healthSub}>
                {stats.transportMode === 'tcp'
                  ? 'Direct Native TCP (low-latency DC socket)'
                  : 'WebSocket Gateway fallback (wss://web.telegram.org)'}
              </Text>
            </View>
            <StatusPill
              label={stats.transportMode === 'tcp' ? 'TCP' : 'WSS'}
              tone={stats.transportMode === 'tcp' ? 'sky' : 'lavender'}
              compact
            />
          </View>

          {stats.powerSaveMode ? (
            <View style={styles.powerSaverBanner}>
              <AlertTriangle size={14} color={colors.amber} />
              <Text style={styles.powerSaverText}>
                Android Battery Saver is ON.{' '}
                {stats.wakeLockHeld && stats.batteryOptimizationIgnored
                  ? 'NekoUB is exempt & holding a WakeLock to stay responsive.'
                  : 'Keep NekoUB Unrestricted & Keep-Alive WakeLock enabled so commands work in the background.'}
              </Text>
            </View>
          ) : null}

          {!stats.batteryOptimizationIgnored ? (
            <Button
              label="Disable Battery Optimization"
              variant="secondary"
              icon={<Power size={15} color={colors.lavender} />}
              onPress={() => {
                void requestBatteryExemption();
              }}
              fullWidth
              style={{ marginTop: spacing.md }}
            />
          ) : null}

          {!permissions.allFilesAccess ? (
            <>
              <View style={styles.healthDivider} />
              <View style={styles.healthRow}>
                <View
                  style={[
                    styles.healthIconBox,
                    { backgroundColor: colors.amberSoft, borderColor: colors.amberBorder },
                  ]}
                >
                  <FolderOpen size={18} color={colors.amber} />
                </View>
                <View style={styles.healthText}>
                  <Text style={styles.healthTitle}>All Files Access</Text>
                  <Text style={styles.healthSub}>
                    Optional — lets .exec & .eval read/write /storage/emulated/0
                  </Text>
                </View>
                <Button
                  label="Allow"
                  variant="secondary"
                  compact
                  onPress={() => {
                    haptic.light();
                    void requestAllFilesAccess();
                  }}
                />
              </View>
            </>
          ) : null}

          {!permissions.mediaAccess ? (
            <>
              <View style={styles.healthDivider} />
              <View style={styles.healthRow}>
                <View style={styles.healthIconBox}>
                  <ImageIcon size={18} color={colors.lavender} />
                </View>
                <View style={styles.healthText}>
                  <Text style={styles.healthTitle}>Photos, Videos & Audio</Text>
                  <Text style={styles.healthSub}>
                    Optional — scoped media access for sticker & media plugins
                  </Text>
                </View>
                <Button
                  label="Allow"
                  variant="outline"
                  compact
                  onPress={() => {
                    haptic.light();
                    void requestMediaPermissions();
                  }}
                />
              </View>
            </>
          ) : null}

          {!permissions.notifications ? (
            <>
              <View style={styles.healthDivider} />
              <View style={styles.healthRow}>
                <View
                  style={[
                    styles.healthIconBox,
                    { backgroundColor: colors.amberSoft, borderColor: colors.amberBorder },
                  ]}
                >
                  <Bell size={18} color={colors.amber} />
                </View>
                <View style={styles.healthText}>
                  <Text style={styles.healthTitle}>Notifications Permission</Text>
                  <Text style={styles.healthSub}>
                    Shows persistent Foreground Service status notification
                  </Text>
                </View>
                <Button
                  label="Allow"
                  variant="secondary"
                  compact
                  onPress={() => {
                    haptic.light();
                    void requestNotificationsPermission();
                  }}
                />
              </View>
            </>
          ) : null}
        </Card>

        {/* Quick Stats 2x2 Grid */}
        <SectionHeader title="Quick Stats" />
        <View style={styles.statsGrid}>
          <Pressable
            onPress={() => {
              haptic.light();
              onOpenPlugins();
            }}
            style={styles.statTile}
          >
            <View style={[styles.statIcon, { backgroundColor: colors.sakuraSoft }]}>
              <Puzzle size={18} color={colors.sakura} />
            </View>
            <Text style={styles.statValue}>
              {snapshot.loadedPluginCount} / {totalPlugins}
            </Text>
            <Text style={styles.statLabel}>Active Plugins</Text>
          </Pressable>

          <View style={styles.statTile}>
            <View style={[styles.statIcon, { backgroundColor: colors.lavenderSoft }]}>
              <Terminal size={18} color={colors.lavender} />
            </View>
            <Text style={styles.statValue}>{snapshot.commandsExecuted}</Text>
            <Text style={styles.statLabel}>Commands Handled</Text>
          </View>

          <View style={styles.statTile}>
            <View style={[styles.statIcon, { backgroundColor: colors.skySoft }]}>
              <Sticker size={18} color={colors.sky} />
            </View>
            <Text style={styles.statValue}>{stats.indexedStickers}</Text>
            <Text style={styles.statLabel}>
              Indexed Stickers ({stats.indexedPacks} packs)
            </Text>
          </View>

          <View style={styles.statTile}>
            <View style={[styles.statIcon, { backgroundColor: colors.mintSoft }]}>
              <Layers size={18} color={colors.mint} />
            </View>
            <Text style={styles.statValue}>{stats.activeAutomations}</Text>
            <Text style={styles.statLabel}>Active Automations</Text>
          </View>
        </View>

        {/* Recent Activity Preview */}
        <SectionHeader
          title="Recent Activity"
          right={
            <Pressable
              onPress={() => {
                haptic.light();
                onOpenLogs();
              }}
              style={styles.viewAllBtn}
            >
              <Text style={styles.viewAllText}>View All Logs</Text>
            </Pressable>
          }
        />
        <Card style={styles.logsPreviewCard}>
          {recentLogs.length === 0 ? (
            <View style={styles.emptyLogs}>
              <Activity size={22} color={colors.textMuted} />
              <Text style={styles.emptyLogsText}>
                No activity yet. Start NekoUB to stream live command & engine events.
              </Text>
            </View>
          ) : (
            <View style={styles.logRows}>
              {recentLogs.map((entry) => (
                <View key={entry.id} style={styles.logPreviewRow}>
                  <Text style={styles.logTime}>{formatTimestamp(entry.timestamp)}</Text>
                  <View
                    style={[
                      styles.logDot,
                      { backgroundColor: levelColor(entry.level) },
                    ]}
                  />
                  <Text style={styles.logLogger} numberOfLines={1}>
                    {entry.logger}
                  </Text>
                  <Text style={styles.logMsg} numberOfLines={1}>
                    {entry.message}
                  </Text>
                </View>
              ))}
            </View>
          )}
          <Button
            label="Open Live Console"
            variant="outline"
            compact
            icon={<ScrollText size={14} color={colors.textSecondary} />}
            onPress={onOpenLogs}
            fullWidth
            style={{ marginTop: spacing.md }}
          />
        </Card>
      </ScrollView>

      <ModalSheet
        visible={changelogOpen && Boolean(appUpdate.availableManifest)}
        onClose={() => setChangelogOpen(false)}
        title={
          appUpdate.availableManifest
            ? `What's New in v${appUpdate.availableManifest.versionName}`
            : "What's New"
        }
        subtitle={
          appUpdate.availableManifest
            ? `Build ${appUpdate.availableManifest.versionCode}${
                appUpdate.selectedApk?.abi ? ` • ${appUpdate.selectedApk.abi}` : ''
              }`
            : undefined
        }
      >
        <View style={styles.changelogBody}>
          <Text style={styles.changelogText}>
            {appUpdate.availableManifest?.changelog?.trim() ||
              'Bug fixes, stability updates, and improvements.'}
          </Text>
          <View style={styles.changelogFooter}>
            {appUpdate.downloadedPath &&
            appUpdate.availableManifest &&
            appUpdate.downloadedVersionCode === appUpdate.availableManifest.versionCode ? (
              <Button
                label="Install Update"
                variant="primary"
                icon={<ArrowDownToLine size={15} color={colors.textInverse} />}
                onPress={() => {
                  setChangelogOpen(false);
                  void installDownloadedUpdate();
                }}
                fullWidth
              />
            ) : (
              <Button
                label={appUpdate.downloading ? 'Downloading...' : 'Download & Update'}
                variant="primary"
                disabled={appUpdate.downloading}
                icon={<ArrowDownToLine size={15} color={colors.textInverse} />}
                onPress={() => {
                  setChangelogOpen(false);
                  void downloadAndInstallUpdate();
                }}
                fullWidth
              />
            )}
          </View>
        </View>
      </ModalSheet>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.canvas,
  },
  scrollContent: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.xxxl,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    marginBottom: spacing.lg,
  },
  topBarBrand: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm + 2,
    flex: 1,
  },
  brandIconWrap: {
    width: 40,
    height: 40,
    borderRadius: radii.md,
    backgroundColor: colors.cardElevated,
    borderWidth: 1,
    borderColor: colors.sakuraBorder,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  brandIcon: {
    width: 34,
    height: 34,
  },
  screenTitle: {
    ...typography.h1,
    fontSize: 24,
  },
  screenSubtitle: {
    ...typography.caption,
    marginTop: 2,
  },
  heroCard: {
    marginBottom: spacing.xl,
  },
  heroHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  heroAvatarWrap: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: colors.sakuraSoft,
    borderWidth: 1.5,
    borderColor: colors.sakuraBorder,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroAvatarImage: {
    width: 60,
    height: 60,
    borderRadius: 30,
  },
  heroAvatarInitials: {
    fontSize: 21,
    fontWeight: '700',
    color: colors.sakura,
    letterSpacing: 0.5,
  },
  heroProfile: {
    flex: 1,
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  profileName: {
    fontSize: 17,
    fontWeight: '700',
    color: colors.textPrimary,
    flexShrink: 1,
  },
  profileMeta: {
    fontFamily: fontMono,
    fontSize: 12,
    color: colors.textSecondary,
    marginTop: 2,
  },
  heroPillsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  uptimeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.input,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radii.pill,
  },
  uptimeText: {
    fontFamily: fontMono,
    fontSize: 11.5,
    color: colors.lavender,
    fontWeight: '600',
  },
  prefixChip: {
    backgroundColor: colors.input,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radii.pill,
  },
  prefixText: {
    fontFamily: fontMono,
    fontSize: 11.5,
    color: colors.textSecondary,
  },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    backgroundColor: colors.coralSoft,
    borderColor: colors.coralBorder,
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing.sm + 2,
    marginTop: spacing.md,
  },
  errorBoxText: {
    flex: 1,
    fontSize: 12.5,
    color: colors.coral,
    lineHeight: 17,
  },
  heroActions: {
    flexDirection: 'row',
    marginTop: spacing.lg,
  },
  secondaryActions: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  holdActionHint: {
    fontSize: 11.5,
    color: colors.textMuted,
    lineHeight: 16,
    marginTop: spacing.xs + 2,
  },
  homeUpdateCheckRow: {
    marginTop: spacing.sm,
  },
  updateCard: {
    marginBottom: spacing.xl,
  },
  updateHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  updateIconBox: {
    width: 40,
    height: 40,
    borderRadius: radii.md,
    backgroundColor: colors.sakuraSoft,
    borderWidth: 1,
    borderColor: colors.sakuraBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  updateTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  updateTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  updateSubtitle: {
    ...typography.caption,
    marginTop: 2,
  },
  updateProgressWrap: {
    marginTop: spacing.md,
  },
  updateProgressMeta: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  updateProgressLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: colors.sakura,
  },
  updateProgressBytes: {
    fontFamily: fontMono,
    fontSize: 11.5,
    color: colors.textSecondary,
  },
  updateProgressTrack: {
    height: 8,
    borderRadius: radii.pill,
    backgroundColor: colors.input,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  updateProgressFill: {
    height: '100%',
    backgroundColor: colors.sakura,
    borderRadius: radii.pill,
  },
  updateHintBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    backgroundColor: colors.amberSoft,
    borderColor: colors.amberBorder,
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing.sm + 2,
    marginTop: spacing.md,
  },
  updateHintText: {
    flex: 1,
    fontSize: 12,
    color: colors.amber,
    lineHeight: 17,
  },
  updateActionsRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.md,
  },
  changelogBody: {
    gap: spacing.lg,
    paddingBottom: spacing.md,
  },
  changelogText: {
    fontSize: 13.5,
    color: colors.textPrimary,
    lineHeight: 21,
  },
  changelogFooter: {
    marginTop: spacing.xs,
  },
  sectionCard: {
    marginBottom: spacing.xl,
  },
  healthRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  healthIconBox: {
    width: 38,
    height: 38,
    borderRadius: radii.md,
    backgroundColor: colors.input,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  healthText: {
    flex: 1,
  },
  healthTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.textPrimary,
  },
  healthSub: {
    ...typography.caption,
    marginTop: 2,
  },
  healthDivider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.border,
    marginVertical: spacing.md,
  },
  powerSaverBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    backgroundColor: colors.amberSoft,
    borderColor: colors.amberBorder,
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing.sm + 2,
    marginTop: spacing.md,
  },
  powerSaverText: {
    flex: 1,
    fontSize: 12,
    color: colors.amber,
    lineHeight: 17,
  },
  statsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.md,
    marginBottom: spacing.xl,
  },
  statTile: {
    width: '47.8%',
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md + 2,
  },
  statIcon: {
    width: 36,
    height: 36,
    borderRadius: radii.md,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.sm + 2,
  },
  statValue: {
    fontSize: 21,
    fontWeight: '700',
    color: colors.textPrimary,
    fontVariant: ['tabular-nums'],
  },
  statLabel: {
    ...typography.caption,
    marginTop: 3,
  },
  viewAllBtn: {
    paddingVertical: 2,
    paddingHorizontal: 4,
  },
  viewAllText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: colors.sakura,
  },
  logsPreviewCard: {
    marginBottom: spacing.md,
  },
  emptyLogs: {
    alignItems: 'center',
    paddingVertical: spacing.lg,
    gap: spacing.sm,
  },
  emptyLogsText: {
    ...typography.caption,
    textAlign: 'center',
    maxWidth: 260,
  },
  logRows: {
    gap: spacing.sm,
  },
  logPreviewRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  logTime: {
    fontFamily: fontMono,
    fontSize: 11,
    color: colors.textMuted,
  },
  logDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  logLogger: {
    fontFamily: fontMono,
    fontSize: 11.5,
    color: colors.lavender,
    maxWidth: 84,
  },
  logMsg: {
    flex: 1,
    fontFamily: fontMono,
    fontSize: 11.5,
    color: colors.textSecondary,
  },
});
