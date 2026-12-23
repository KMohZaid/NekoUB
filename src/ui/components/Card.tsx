import React from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { colors, radii, shadows, spacing, typography } from '../theme';

interface CardProps {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  elevated?: boolean;
  accent?: 'none' | 'sakura' | 'lavender' | 'mint' | 'amber' | 'coral' | 'sky';
}

const ACCENT_BORDERS: Record<NonNullable<CardProps['accent']>, string> = {
  none: colors.border,
  sakura: colors.sakuraBorder,
  lavender: colors.lavenderBorder,
  mint: colors.mintBorder,
  amber: colors.amberBorder,
  coral: colors.coralBorder,
  sky: colors.skyBorder,
};

export function Card({
  children,
  style,
  elevated = false,
  accent = 'none',
}: CardProps): React.JSX.Element {
  return (
    <View
      style={[
        styles.card,
        elevated && styles.elevated,
        { borderColor: ACCENT_BORDERS[accent] },
        style,
      ]}
    >
      {children}
    </View>
  );
}

interface SectionHeaderProps {
  title: string;
  subtitle?: string;
  right?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}

export function SectionHeader({
  title,
  subtitle,
  right,
  style,
}: SectionHeaderProps): React.JSX.Element {
  return (
    <View style={[styles.sectionHeader, style]}>
      <View style={styles.sectionHeaderText}>
        <Text style={styles.sectionTitle}>{title}</Text>
        {subtitle ? <Text style={styles.sectionSubtitle}>{subtitle}</Text> : null}
      </View>
      {right ? <View>{right}</View> : null}
    </View>
  );
}

export function Divider({ style }: { style?: StyleProp<ViewStyle> }): React.JSX.Element {
  return <View style={[styles.divider, style]} />;
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    borderWidth: 1,
    padding: spacing.lg,
    ...shadows.card,
  },
  elevated: {
    backgroundColor: colors.cardElevated,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.sm,
    gap: spacing.md,
  },
  sectionHeaderText: {
    flex: 1,
  },
  sectionTitle: {
    ...typography.label,
    color: colors.lavender,
  },
  sectionSubtitle: {
    ...typography.caption,
    marginTop: 2,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.border,
    marginVertical: spacing.md,
  },
});
