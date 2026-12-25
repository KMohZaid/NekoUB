import React, { useEffect, useState } from 'react';
import {
  Linking,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  BookOpenCheck,
  CheckCircle2,
  Clock,
  ExternalLink,
  Flag,
  ShieldAlert,
  Sparkles,
  UserCircle,
} from 'lucide-react-native';
import { Button } from './Button';
import { colors, fontMono, haptic, radii, spacing, typography } from '../theme';

const DEVELOPER_NAME = 'Zaidu';
const DEVELOPER_HANDLE = '@SaudagarAli';
const DEVELOPER_ID = '866874030';
const DEVELOPER_TG_DEEP_LINK = 'tg://resolve?domain=SaudagarAli';
const DEVELOPER_TG_WEB_LINK = 'https://t.me/SaudagarAli';

const READ_DELAY_SECONDS = 5;

export interface UsageNoticeModalProps {
  visible: boolean;
  onAccept: () => Promise<void> | void;
  onRemindLater: () => void;
}

export function UsageNoticeModal({
  visible,
  onAccept,
  onRemindLater,
}: UsageNoticeModalProps): React.JSX.Element {
  const [secondsLeft, setSecondsLeft] = useState(READ_DELAY_SECONDS);
  const [accepting, setAccepting] = useState(false);

  useEffect(() => {
    if (!visible) return;
    setSecondsLeft(READ_DELAY_SECONDS);
    const timer = setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [visible]);

  const handleOpenDeveloper = async () => {
    haptic.light();
    try {
      await Linking.openURL(DEVELOPER_TG_DEEP_LINK);
    } catch {
      try {
        await Linking.openURL(DEVELOPER_TG_WEB_LINK);
      } catch {
        // Ignore if no app can open link
      }
    }
  };

  const handleAccept = async () => {
    if (secondsLeft > 0 || accepting) return;
    setAccepting(true);
    haptic.success();
    try {
      await onAccept();
    } finally {
      setAccepting(false);
    }
  };

  const handleRemindLater = () => {
    haptic.selection();
    onRemindLater();
  };

  const canAccept = secondsLeft <= 0;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={handleRemindLater}
    >
      <View style={styles.backdrop}>
        <View style={styles.dialog}>
          {/* Header */}
          <View style={styles.header}>
            <View style={styles.iconCircle}>
              <ShieldAlert size={22} color={colors.amber} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.kicker}>BEFORE YOU RUN NEKOUB</Text>
              <Text style={styles.title}>Run me if you can handle the risk</Text>
            </View>
          </View>

          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            showsVerticalScrollIndicator={false}
          >
            {/* Point 1: Purpose */}
            <View style={styles.pointCard}>
              <View style={[styles.pointIcon, { backgroundColor: colors.sakuraSoft }]}>
                <Sparkles size={15} color={colors.sakura} />
              </View>
              <View style={styles.pointBody}>
                <Text style={styles.pointTitle}>Fun, learning & everyday convenience</Text>
                <Text style={styles.pointText}>
                  NekoUB is built for fun, educational purposes, and making everyday Telegram tasks easier — not for spam or disruption.
                </Text>
              </View>
            </View>

            {/* Point 2: Verify rules & ask admins */}
            <View style={styles.pointCard}>
              <View style={[styles.pointIcon, { backgroundColor: colors.amberSoft }]}>
                <BookOpenCheck size={15} color={colors.amber} />
              </View>
              <View style={styles.pointBody}>
                <Text style={styles.pointTitle}>Check group rules &amp; verify with admins first</Text>
                <Text style={styles.pointText}>
                  Please ask the group chat admin or read their rules to ensure there are no restrictions stating that botted accounts, userbots, scripts, or automation are prohibited. If it&apos;s stated or they say it&apos;s not allowed, do not use it — always verify with them before using it.
                </Text>
              </View>
            </View>

            {/* Point 3: Responsibility */}
            <View style={styles.pointCard}>
              <View style={[styles.pointIcon, { backgroundColor: colors.coralSoft }]}>
                <ShieldAlert size={15} color={colors.coral} />
              </View>
              <View style={styles.pointBody}>
                <Text style={styles.pointTitle}>Use at your own responsibility</Text>
                <Text style={styles.pointText}>
                  If your account is restricted or banned for using NekoUB where it isn&apos;t allowed, neither NekoUB nor the developer holds any responsibility.
                </Text>
              </View>
            </View>

            {/* Point 3: Help protect others */}
            <View style={styles.pointCard}>
              <View style={[styles.pointIcon, { backgroundColor: colors.lavenderSoft }]}>
                <Flag size={15} color={colors.lavender} />
              </View>
              <View style={styles.pointBody}>
                <Text style={styles.pointTitle}>Help protect other NekoUB users</Text>
                <Text style={styles.pointText}>
                  Found a group chat that strictly bans userbots? Send its Chat ID to the developer so it can be added to the built-in restricted chats list — helping everyone avoid running commands there by accident.
                </Text>
              </View>
            </View>

            {/* Clickable Developer Profile Card */}
            <Pressable
              onPress={() => {
                void handleOpenDeveloper();
              }}
              style={({ pressed }) => [
                styles.devCard,
                pressed && styles.devCardPressed,
              ]}
            >
              <View style={styles.devAvatar}>
                <UserCircle size={22} color={colors.sakura} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.devCaption}>Developer — tap to open Telegram profile</Text>
                <Text style={styles.devName}>
                  {DEVELOPER_NAME}{' '}
                  <Text style={styles.devHandle}>({DEVELOPER_HANDLE})</Text>
                </Text>
                <Text style={styles.devMeta}>Telegram ID: {DEVELOPER_ID}</Text>
              </View>
              <ExternalLink size={16} color={colors.sakura} />
            </Pressable>
          </ScrollView>

          {/* Footer Actions */}
          <View style={styles.footer}>
            <Button
              label={
                canAccept
                  ? 'Accept & Continue'
                  : `Take a moment to read (${secondsLeft}s)`
              }
              variant="primary"
              disabled={!canAccept}
              loading={accepting}
              icon={
                canAccept ? (
                  <CheckCircle2 size={15} color={colors.textInverse} />
                ) : (
                  <Clock size={15} color={colors.textInverse} />
                )
              }
              onPress={handleAccept}
              fullWidth
            />
            <Button
              label="Remind Me Later"
              variant="outline"
              compact
              onPress={handleRemindLater}
              fullWidth
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(6, 5, 12, 0.82)',
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xl,
  },
  dialog: {
    backgroundColor: colors.card,
    borderRadius: radii.xl,
    borderWidth: 1,
    borderColor: colors.amberBorder,
    maxHeight: '88%',
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    paddingBottom: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  iconCircle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.amberSoft,
    borderWidth: 1,
    borderColor: colors.amberBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  kicker: {
    fontSize: 10.5,
    fontWeight: '700',
    letterSpacing: 0.7,
    color: colors.amber,
  },
  title: {
    ...typography.h2,
    fontSize: 17.5,
    marginTop: 2,
  },
  scroll: {
    flexShrink: 1,
  },
  scrollContent: {
    padding: spacing.lg,
    gap: spacing.sm + 2,
  },
  pointCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm + 2,
    backgroundColor: colors.input,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    padding: spacing.sm + 4,
  },
  pointIcon: {
    width: 30,
    height: 30,
    borderRadius: radii.sm,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  pointBody: {
    flex: 1,
    gap: 3,
  },
  pointTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  pointText: {
    fontSize: 12,
    lineHeight: 17.5,
    color: colors.textSecondary,
  },
  devCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm + 2,
    backgroundColor: colors.sakuraSoft,
    borderWidth: 1,
    borderColor: colors.sakuraBorder,
    borderRadius: radii.md,
    padding: spacing.md,
    marginTop: spacing.xs,
  },
  devCardPressed: {
    opacity: 0.85,
  },
  devAvatar: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.sakuraBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  devCaption: {
    fontSize: 10.5,
    fontWeight: '600',
    color: colors.textMuted,
  },
  devName: {
    fontSize: 14,
    fontWeight: '700',
    color: colors.textPrimary,
    marginTop: 1,
  },
  devHandle: {
    color: colors.sakura,
  },
  devMeta: {
    fontFamily: fontMono,
    fontSize: 11.5,
    color: colors.lavender,
    marginTop: 2,
  },
  footer: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.lg,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    gap: spacing.sm,
  },
});
