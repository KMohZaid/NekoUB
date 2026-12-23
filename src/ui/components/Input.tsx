import React, { useState } from 'react';
import {
  Pressable,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
  type KeyboardTypeOptions,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from 'react-native';
import { Eye, EyeOff, RotateCcw } from 'lucide-react-native';
import { colors, fontMono, haptic, radii, spacing, typography } from '../theme';

interface FieldInputProps extends Omit<TextInputProps, 'style'> {
  label?: string;
  hint?: string;
  error?: string | null;
  mono?: boolean;
  secret?: boolean;
  modified?: boolean;
  onRevert?: () => void;
  containerStyle?: StyleProp<ViewStyle>;
  rightAddon?: React.ReactNode;
}

export function FieldInput({
  label,
  hint,
  error,
  mono = false,
  secret = false,
  modified = false,
  onRevert,
  containerStyle,
  rightAddon,
  multiline,
  keyboardType,
  ...rest
}: FieldInputProps): React.JSX.Element {
  const [focused, setFocused] = useState(false);
  const [revealed, setRevealed] = useState(false);

  return (
    <View style={[styles.fieldWrap, containerStyle]}>
      {label || (modified && onRevert) ? (
        <View style={styles.labelRow}>
          {label ? (
            <View style={styles.labelTitleGroup}>
              <Text style={styles.fieldLabel}>{label}</Text>
              {modified ? <View style={styles.modifiedDot} /> : null}
            </View>
          ) : (
            <View />
          )}
          {modified && onRevert ? (
            <Pressable
              onPress={() => {
                haptic.light();
                onRevert();
              }}
              hitSlop={8}
              style={styles.revertChip}
              accessibilityLabel={label ? `Revert ${label}` : 'Revert field'}
            >
              <RotateCcw size={11} color={colors.amber} />
              <Text style={styles.revertChipText}>Revert</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      <View
        style={[
          styles.inputRow,
          multiline && styles.inputRowMultiline,
          modified && !focused && !error && styles.inputRowModified,
          focused && styles.inputRowFocused,
          Boolean(error) && styles.inputRowError,
        ]}
      >
        <TextInput
          placeholderTextColor={colors.textMuted}
          selectionColor={colors.sakura}
          secureTextEntry={secret && !revealed}
          multiline={multiline}
          keyboardType={keyboardType as KeyboardTypeOptions}
          onFocus={(e) => {
            setFocused(true);
            rest.onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            rest.onBlur?.(e);
          }}
          {...rest}
          style={[
            styles.input,
            mono && styles.inputMono,
            multiline && styles.inputMultiline,
          ]}
        />
        {secret ? (
          <Pressable
            onPress={() => {
              haptic.selection();
              setRevealed((v) => !v);
            }}
            hitSlop={8}
            style={styles.eyeButton}
          >
            {revealed ? (
              <EyeOff size={18} color={colors.textSecondary} />
            ) : (
              <Eye size={18} color={colors.textSecondary} />
            )}
          </Pressable>
        ) : null}
        {rightAddon}
      </View>
      {error ? (
        <Text style={styles.errorText}>{error}</Text>
      ) : hint ? (
        <Text style={styles.hintText}>{hint}</Text>
      ) : null}
    </View>
  );
}

interface SwitchRowProps {
  title: string;
  description?: string;
  value: boolean;
  onValueChange: (val: boolean) => void;
  disabled?: boolean;
  modified?: boolean;
  onRevert?: () => void;
}

export function SwitchRow({
  title,
  description,
  value,
  onValueChange,
  disabled = false,
  modified = false,
  onRevert,
}: SwitchRowProps): React.JSX.Element {
  return (
    <View style={styles.switchRow}>
      <View style={styles.switchTextWrap}>
        <View style={styles.switchTitleRow}>
          <Text style={styles.switchTitle}>{title}</Text>
          {modified ? <View style={styles.modifiedDot} /> : null}
          {modified && onRevert ? (
            <Pressable
              onPress={() => {
                haptic.light();
                onRevert();
              }}
              hitSlop={8}
              style={styles.revertChip}
              accessibilityLabel={`Revert ${title}`}
            >
              <RotateCcw size={11} color={colors.amber} />
              <Text style={styles.revertChipText}>Revert</Text>
            </Pressable>
          ) : null}
        </View>
        {description ? <Text style={styles.switchDesc}>{description}</Text> : null}
      </View>
      <Switch
        value={value}
        disabled={disabled}
        onValueChange={(next) => {
          haptic.selection();
          onValueChange(next);
        }}
        trackColor={{ false: colors.border, true: colors.sakuraBorder }}
        thumbColor={value ? colors.sakura : colors.textMuted}
      />
    </View>
  );
}

interface ChipOption<T extends string> {
  value: T;
  label: string;
}

interface ChipSelectorProps<T extends string> {
  label?: string;
  options: readonly (T | ChipOption<T>)[];
  value: T;
  onChange: (value: T) => void;
  modified?: boolean;
  onRevert?: () => void;
  containerStyle?: StyleProp<ViewStyle>;
}

export function ChipSelector<T extends string>({
  label,
  options,
  value,
  onChange,
  modified = false,
  onRevert,
  containerStyle,
}: ChipSelectorProps<T>): React.JSX.Element {
  return (
    <View style={[styles.fieldWrap, containerStyle]}>
      {label || (modified && onRevert) ? (
        <View style={styles.labelRow}>
          {label ? (
            <View style={styles.labelTitleGroup}>
              <Text style={styles.fieldLabel}>{label}</Text>
              {modified ? <View style={styles.modifiedDot} /> : null}
            </View>
          ) : (
            <View />
          )}
          {modified && onRevert ? (
            <Pressable
              onPress={() => {
                haptic.light();
                onRevert();
              }}
              hitSlop={8}
              style={styles.revertChip}
              accessibilityLabel={label ? `Revert ${label}` : 'Revert selection'}
            >
              <RotateCcw size={11} color={colors.amber} />
              <Text style={styles.revertChipText}>Revert</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      <View style={styles.chipGrid}>
        {options.map((opt) => {
          const item: ChipOption<T> =
            typeof opt === 'string' ? { value: opt, label: opt } : opt;
          const active = item.value === value;
          return (
            <Pressable
              key={item.value}
              onPress={() => {
                haptic.selection();
                onChange(item.value);
              }}
              style={[styles.chip, active && styles.chipActive]}
            >
              <Text style={[styles.chipLabel, active && styles.chipLabelActive]}>
                {item.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fieldWrap: {
    marginBottom: spacing.md,
  },
  labelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    marginBottom: 6,
  },
  labelTitleGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 1,
  },
  fieldLabel: {
    fontSize: 12.5,
    fontWeight: '600',
    color: colors.textSecondary,
  },
  modifiedDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.amber,
  },
  revertChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 2.5,
    borderRadius: radii.pill,
    backgroundColor: colors.amberSoft,
    borderWidth: 1,
    borderColor: 'rgba(251, 191, 36, 0.35)',
  },
  revertChipText: {
    fontSize: 11,
    fontWeight: '700',
    color: colors.amber,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.input,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: spacing.md,
    minHeight: 46,
  },
  inputRowModified: {
    borderColor: 'rgba(251, 191, 36, 0.45)',
  },
  inputRowMultiline: {
    alignItems: 'flex-start',
    paddingVertical: spacing.sm,
    minHeight: 88,
  },
  inputRowFocused: {
    borderColor: colors.sakura,
  },
  inputRowError: {
    borderColor: colors.coral,
  },
  input: {
    flex: 1,
    fontSize: 14,
    color: colors.textPrimary,
    paddingVertical: 10,
  },
  inputMono: {
    fontFamily: fontMono,
    fontSize: 13,
  },
  inputMultiline: {
    textAlignVertical: 'top',
    minHeight: 72,
  },
  eyeButton: {
    paddingLeft: spacing.sm,
    paddingVertical: 6,
  },
  hintText: {
    ...typography.caption,
    marginTop: 5,
  },
  errorText: {
    fontSize: 12,
    color: colors.coral,
    marginTop: 5,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    paddingVertical: spacing.xs,
  },
  switchTextWrap: {
    flex: 1,
  },
  switchTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  switchTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.textPrimary,
  },
  switchDesc: {
    ...typography.caption,
    marginTop: 2,
  },
  chipGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  chip: {
    paddingHorizontal: spacing.md,
    paddingVertical: 7,
    borderRadius: radii.pill,
    backgroundColor: colors.chip,
    borderWidth: 1,
    borderColor: colors.border,
  },
  chipActive: {
    backgroundColor: colors.sakuraSoft,
    borderColor: colors.sakura,
  },
  chipLabel: {
    fontSize: 12.5,
    fontWeight: '600',
    color: colors.textSecondary,
  },
  chipLabelActive: {
    color: colors.sakura,
  },
});
