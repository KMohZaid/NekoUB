import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Home,
  Puzzle,
  ScrollText,
  Settings,
  ShieldCheck,
} from 'lucide-react-native';
import type { SettingsSectionId } from '../constants/presets';
import { UsageNoticeModal } from '../components/UsageNoticeModal';
import { useEngine } from '../context/EngineContext';
import { AuthWizardScreen } from '../screens/AuthWizardScreen';
import { DashboardScreen } from '../screens/DashboardScreen';
import { PluginsScreen } from '../screens/PluginsScreen';
import { AccessControlScreen } from '../screens/AccessControlScreen';
import { SettingsScreen } from '../screens/SettingsScreen';
import { LogsScreen } from '../screens/LogsScreen';
import { colors, haptic, radii, spacing, typography } from '../theme';

export type MainTabId = 'Home' | 'Plugins' | 'Access' | 'Settings' | 'Logs';

interface TabConfig {
  id: MainTabId;
  label: string;
  renderIcon: (color: string, active: boolean) => React.JSX.Element;
}

const MAIN_TABS: readonly TabConfig[] = [
  {
    id: 'Home',
    label: 'Home',
    renderIcon: (color) => <Home size={20} color={color} />,
  },
  {
    id: 'Plugins',
    label: 'Plugins',
    renderIcon: (color) => <Puzzle size={20} color={color} />,
  },
  {
    id: 'Access',
    label: 'Access',
    renderIcon: (color) => <ShieldCheck size={20} color={color} />,
  },
  {
    id: 'Settings',
    label: 'Settings',
    renderIcon: (color) => <Settings size={20} color={color} />,
  },
  {
    id: 'Logs',
    label: 'Logs',
    renderIcon: (color) => <ScrollText size={20} color={color} />,
  },
];

/**
 * Root Twilight Neko navigator:
 * - Shows branded loading state while SQLite & SecureStore hydrate
 * - Automatically routes to AuthWizardScreen when not signed in
 * - Renders custom zero-lag Twilight Neko Bottom Tab bar when authorized
 */
export function AppNavigator(): React.JSX.Element {
  const {
    ready,
    bootError,
    isAuthorized,
    snapshot,
    config,
    jumpToSettingsSection,
    usageNoticeVisible,
    acceptUsageNotice,
    remindUsageNoticeLater,
  } = useEngine();
  const [activeTab, setActiveTab] = useState<MainTabId>('Home');
  const insets = useSafeAreaInsets();

  const visibleTabs = useMemo(
    () =>
      config.accessSharingEnabled
        ? MAIN_TABS
        : MAIN_TABS.filter((tab) => tab.id !== 'Access'),
    [config.accessSharingEnabled],
  );

  useEffect(() => {
    if (!config.accessSharingEnabled && activeTab === 'Access') {
      setActiveTab('Home');
    }
  }, [config.accessSharingEnabled, activeTab]);

  const handleConfigureSection = useCallback(
    (section: SettingsSectionId) => {
      jumpToSettingsSection(section);
      setActiveTab('Settings');
    },
    [jumpToSettingsSection],
  );

  if (!ready) {
    return (
      <View style={styles.bootContainer}>
        <Image
          source={require('../../../assets/splash-icon.png')}
          style={styles.bootLogo}
          resizeMode="contain"
        />
        <Text style={styles.bootTitle}>NekoUB</Text>
        <Text style={styles.bootSubtitle}>
          {bootError ? `Init error: ${bootError}` : 'Nya~ Waking up userbot engine...'}
        </Text>
        {!bootError ? (
          <ActivityIndicator
            size="small"
            color={colors.sakura}
            style={{ marginTop: spacing.lg }}
          />
        ) : null}
      </View>
    );
  }

  if (!isAuthorized) {
    return <AuthWizardScreen />;
  }

  return (
    <View style={styles.root}>
      <View style={styles.content}>
        {activeTab === 'Home' ? (
          <DashboardScreen
            onOpenLogs={() => setActiveTab('Logs')}
            onOpenPlugins={() => setActiveTab('Plugins')}
            onOpenPermissions={() => handleConfigureSection('permissions')}
          />
        ) : activeTab === 'Plugins' ? (
          <PluginsScreen onConfigureSection={handleConfigureSection} />
        ) : activeTab === 'Access' ? (
          <AccessControlScreen />
        ) : activeTab === 'Settings' ? (
          <SettingsScreen />
        ) : (
          <LogsScreen />
        )}
      </View>

      {/* Custom Twilight Neko Bottom Tab Bar */}
      <View
        style={[
          styles.tabBar,
          { paddingBottom: Math.max(insets.bottom, 10) },
        ]}
      >
        {visibleTabs.map((tab) => {
          const active = activeTab === tab.id;
          const tint = active ? colors.sakura : colors.textMuted;
          const showLiveDot = tab.id === 'Home' && snapshot.state === 'running';

          return (
            <Pressable
              key={tab.id}
              onPress={() => {
                if (activeTab !== tab.id) {
                  haptic.selection();
                  setActiveTab(tab.id);
                }
              }}
              style={styles.tabItem}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
            >
              <View style={[styles.tabPill, active && styles.tabPillActive]}>
                {tab.renderIcon(tint, active)}
                {showLiveDot ? <View style={styles.liveDot} /> : null}
              </View>
              <Text style={[styles.tabLabel, active && styles.tabLabelActive]}>
                {tab.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {/* One-time Risk & Usage Notice Dialog */}
      <UsageNoticeModal
        visible={usageNoticeVisible}
        onAccept={acceptUsageNotice}
        onRemindLater={remindUsageNoticeLater}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.canvas,
  },
  content: {
    flex: 1,
  },
  tabBar: {
    flexDirection: 'row',
    backgroundColor: colors.card,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingTop: 8,
    paddingHorizontal: spacing.xs,
  },
  tabItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
  },
  tabPill: {
    position: 'relative',
    paddingHorizontal: 14,
    paddingVertical: 5,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabPillActive: {
    backgroundColor: colors.sakuraSoft,
  },
  liveDot: {
    position: 'absolute',
    top: 4,
    right: 10,
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: colors.mint,
    borderWidth: 1.5,
    borderColor: colors.card,
  },
  tabLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: colors.textMuted,
  },
  tabLabelActive: {
    color: colors.sakura,
  },
  bootContainer: {
    flex: 1,
    backgroundColor: colors.canvas,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xxl,
  },
  bootLogo: {
    width: 96,
    height: 96,
    marginBottom: spacing.lg,
  },
  bootTitle: {
    ...typography.h1,
    fontSize: 28,
  },
  bootSubtitle: {
    ...typography.bodySecondary,
    textAlign: 'center',
    marginTop: spacing.xs,
  },
});
