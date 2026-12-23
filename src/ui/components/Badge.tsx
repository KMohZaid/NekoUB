import React from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { colors, radii, spacing } from '../theme';

export type BadgeTone = 'sakura' | 'lavender' | 'mint' | 'amber' | 'coral' | 'sky' | 'muted';

const TONE_MAP: Record<BadgeTone, { bg: string; border: string; fg: string }> = {
  sakura: { bg: colors.sakuraSoft, border: colors.sakuraBorder, fg: colors.sakura },
  lavender: { bg: colors.lavenderSoft, border: colors.lavenderBorder, fg: colors.lavender },
  mint: { bg: colors.mintSoft, border: colors.mintBorder, fg: colors.mint },
  amber: { bg: colors.amberSoft, border: colors.amberBorder, fg: colors.amber },
  coral: { bg: colors.coralSoft, border: colors.coralBorder, fg: colors.coral },
  sky: { bg: colors.skySoft, border: colors.skyBorder, fg: colors.sky },
  muted: { bg: colors.chip, border: colors.border, fg: colors.textMuted },
};

interface StatusPillProps {
  label: string;
  tone?: BadgeTone;
  dot?: boolean;
  compact?: boolean;
  style?: StyleProp<ViewStyle>;
}

export function StatusPill({
  label,
  tone = 'muted',
  dot = false,
  compact = false,
  style,
}: StatusPillProps): React.JSX.Element {
  const palette = TONE_MAP[tone];
  return (
    <View
      style={[
        styles.pill,
        compact && styles.pillCompact,
        { backgroundColor: palette.bg, borderColor: palette.border },
        style,
      ]}
    >
      {dot ? <View style={[styles.dot, { backgroundColor: palette.fg }]} /> : null}
      <Text style={[styles.label, compact && styles.labelCompact, { color: palette.fg }]}>
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: 4,
    borderRadius: radii.pill,
    borderWidth: 1,
    gap: 6,
  },
  pillCompact: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    gap: 5,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  label: {
    fontSize: 12,
    fontWeight: '600',
  },
  labelCompact: {
    fontSize: 11,
  },
});
