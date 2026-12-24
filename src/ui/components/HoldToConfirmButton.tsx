import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View, type ViewStyle } from 'react-native';
import { colors, haptic, radii, spacing } from '../theme';

export type HoldButtonTone = 'amber' | 'coral' | 'sakura' | 'lavender';

interface HoldToConfirmButtonProps {
  label: string;
  holdingLabel?: string;
  durationMs: number;
  tone?: HoldButtonTone;
  icon?: React.ReactNode;
  compact?: boolean;
  disabled?: boolean;
  onConfirm: () => void | Promise<void>;
  style?: ViewStyle;
}

const TONE_STYLES: Record<
  HoldButtonTone,
  { bg: string; border: string; fill: string; text: string }
> = {
  amber: {
    bg: colors.amberSoft,
    border: colors.amberBorder,
    fill: 'rgba(251, 191, 36, 0.34)',
    text: colors.amber,
  },
  coral: {
    bg: colors.coralSoft,
    border: colors.coralBorder,
    fill: 'rgba(251, 113, 133, 0.34)',
    text: colors.coral,
  },
  sakura: {
    bg: colors.sakuraSoft,
    border: colors.sakuraBorder,
    fill: 'rgba(244, 114, 182, 0.34)',
    text: colors.sakura,
  },
  lavender: {
    bg: colors.lavenderSoft,
    border: colors.lavenderBorder,
    fill: 'rgba(167, 139, 250, 0.34)',
    text: colors.lavender,
  },
};

/**
 * Press-and-hold confirmation button with a live horizontal fill progress bar
 * and countdown timer. Releases before `durationMs` cancel cleanly.
 */
export function HoldToConfirmButton({
  label,
  holdingLabel,
  durationMs,
  tone = 'amber',
  icon,
  compact = false,
  disabled = false,
  onConfirm,
  style,
}: HoldToConfirmButtonProps): React.JSX.Element {
  const [holding, setHolding] = useState(false);
  const [progress, setProgress] = useState(0);
  const [remainingSec, setRemainingSec] = useState(durationMs / 1000);

  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const startAtRef = useRef<number>(0);
  const completedRef = useRef(false);

  const clearHold = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setHolding(false);
    setProgress(0);
    setRemainingSec(durationMs / 1000);
  }, [durationMs]);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, []);

  const handlePressIn = useCallback(() => {
    if (disabled) return;
    completedRef.current = false;
    startAtRef.current = Date.now();
    setHolding(true);
    setProgress(0);
    setRemainingSec(durationMs / 1000);
    haptic.light();

    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = setInterval(() => {
      const elapsed = Date.now() - startAtRef.current;
      const ratio = Math.min(1, elapsed / durationMs);
      const rem = Math.max(0, (durationMs - elapsed) / 1000);
      setProgress(ratio);
      setRemainingSec(rem);

      if (elapsed >= durationMs && !completedRef.current) {
        completedRef.current = true;
        if (timerRef.current) {
          clearInterval(timerRef.current);
          timerRef.current = null;
        }
        setHolding(false);
        setProgress(0);
        setRemainingSec(durationMs / 1000);
        haptic.success();
        void onConfirm();
      }
    }, 50);
  }, [disabled, durationMs, onConfirm]);

  const handlePressOut = useCallback(() => {
    if (!completedRef.current) {
      clearHold();
    }
  }, [clearHold]);

  const palette = TONE_STYLES[tone];
  const pct = `${Math.round(progress * 100)}%` as `${number}%`;

  return (
    <Pressable
      disabled={disabled}
      onPressIn={handlePressIn}
      onPressOut={handlePressOut}
      style={[
        styles.button,
        compact && styles.buttonCompact,
        {
          backgroundColor: palette.bg,
          borderColor: palette.border,
          opacity: disabled ? 0.5 : 1,
        },
        style,
      ]}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      {/* Live progress bar fill */}
      {holding && progress > 0 ? (
        <View
          pointerEvents="none"
          style={[
            styles.progressFill,
            {
              width: pct,
              backgroundColor: palette.fill,
            },
          ]}
        />
      ) : null}

      <View style={styles.content}>
        {icon}
        <Text
          style={[styles.label, compact && styles.labelCompact, { color: palette.text }]}
          numberOfLines={1}
        >
          {holding
            ? `${holdingLabel ?? 'Keep holding...'} (${remainingSec.toFixed(1)}s)`
            : label}
        </Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    position: 'relative',
    overflow: 'hidden',
    minHeight: 44,
    borderRadius: radii.md,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
  },
  buttonCompact: {
    minHeight: 38,
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: 7,
  },
  progressFill: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
  },
  content: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    zIndex: 1,
  },
  label: {
    fontSize: 13.5,
    fontWeight: '700',
  },
  labelCompact: {
    fontSize: 12.5,
  },
});
