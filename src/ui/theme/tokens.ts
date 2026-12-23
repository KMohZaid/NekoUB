/**
 * Twilight Neko Design System — Dark-first OLED tokens for NekoUB Android.
 */
import { Platform } from 'react-native';

export const colors = {
  // Surfaces
  canvas: '#0E0C16',
  card: '#171424',
  cardElevated: '#1D182E',
  input: '#221D35',
  chip: '#221D35',
  border: '#2E2747',
  borderSubtle: '#241E38',
  borderFocused: '#F472B6',
  overlay: 'rgba(8, 6, 14, 0.78)',

  // Brand Accents
  sakura: '#F472B6',
  sakuraPressed: '#EC4899',
  sakuraSoft: 'rgba(244, 114, 182, 0.14)',
  sakuraBorder: 'rgba(244, 114, 182, 0.35)',

  lavender: '#A78BFA',
  lavenderPressed: '#8B5CF6',
  lavenderSoft: 'rgba(167, 139, 250, 0.14)',
  lavenderBorder: 'rgba(167, 139, 250, 0.35)',

  // Semantic
  mint: '#34D399',
  mintSoft: 'rgba(52, 211, 153, 0.14)',
  mintBorder: 'rgba(52, 211, 153, 0.35)',

  amber: '#FBBF24',
  amberSoft: 'rgba(251, 191, 36, 0.14)',
  amberBorder: 'rgba(251, 191, 36, 0.35)',

  coral: '#FB7185',
  coralSoft: 'rgba(251, 113, 133, 0.14)',
  coralBorder: 'rgba(251, 113, 133, 0.35)',

  sky: '#38BDF8',
  skySoft: 'rgba(56, 189, 248, 0.14)',
  skyBorder: 'rgba(56, 189, 248, 0.35)',

  // Text hierarchy
  textPrimary: '#F8F7FC',
  textSecondary: '#B8B0CF',
  textMuted: '#7E7599',
  textInverse: '#120D1D',
} as const;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
} as const;

export const radii = {
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  pill: 999,
} as const;

export const fontMono = Platform.select({
  android: 'monospace',
  ios: 'Menlo',
  default: 'monospace',
});

export const typography = {
  h1: {
    fontSize: 26,
    fontWeight: '700' as const,
    letterSpacing: -0.4,
    color: colors.textPrimary,
  },
  h2: {
    fontSize: 20,
    fontWeight: '700' as const,
    letterSpacing: -0.2,
    color: colors.textPrimary,
  },
  h3: {
    fontSize: 16,
    fontWeight: '600' as const,
    color: colors.textPrimary,
  },
  body: {
    fontSize: 14,
    lineHeight: 20,
    color: colors.textPrimary,
  },
  bodySecondary: {
    fontSize: 13,
    lineHeight: 19,
    color: colors.textSecondary,
  },
  caption: {
    fontSize: 12,
    lineHeight: 16,
    color: colors.textMuted,
  },
  label: {
    fontSize: 12,
    fontWeight: '600' as const,
    letterSpacing: 0.4,
    textTransform: 'uppercase' as const,
    color: colors.textSecondary,
  },
  mono: {
    fontFamily: fontMono,
    fontSize: 13,
    color: colors.textPrimary,
  },
  monoSmall: {
    fontFamily: fontMono,
    fontSize: 11.5,
    color: colors.textSecondary,
  },
} as const;

export const shadows = {
  card: {
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.28,
    shadowRadius: 12,
    elevation: 4,
  },
  glowSakura: {
    shadowColor: '#F472B6',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.24,
    shadowRadius: 14,
    elevation: 6,
  },
} as const;
