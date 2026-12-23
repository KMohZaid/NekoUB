import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  KeyRound,
  Lock,
  Monitor,
  Phone,
  RefreshCw,
  ShieldCheck,
  Sliders,
  Sparkles,
  Terminal,
} from 'lucide-react-native';
import type {
  AuthPasswordInfo,
  AuthSentCodeInfo,
  CredentialPresetId,
  CustomApiConfig,
  INekoAuthClient,
  ResolvedCredentials,
  TelegramUserProfile,
} from '../../engine/types';
import { CREDENTIAL_PRESETS, getPresetOption } from '../constants/presets';
import { useEngine } from '../context/EngineContext';
import { Button, Card, FieldInput, StatusPill } from '../components';
import {
  colors,
  fontMono,
  formatTelegramError,
  haptic,
  radii,
  spacing,
  typography,
} from '../theme';

type WizardStep = 'credentials' | 'phone' | 'otp' | 'password';
type PhoneMode = 'phone' | 'session';

const QUICK_COUNTRY_CODES = ['+1', '+44', '+91', '+62', '+49', '+81', '+7', '+65'] as const;

const STEP_LABELS: readonly { key: WizardStep; num: number; label: string }[] = [
  { key: 'credentials', num: 1, label: 'API' },
  { key: 'phone', num: 2, label: 'Phone' },
  { key: 'otp', num: 3, label: 'Code' },
  { key: 'password', num: 4, label: '2FA' },
];

function formatCodeDeliveryType(type?: AuthSentCodeInfo['type']): string {
  switch (type) {
    case 'app':
      return 'Sent via Telegram App message';
    case 'sms':
    case 'sms_word':
    case 'sms_phrase':
      return 'Sent via SMS text message';
    case 'call':
    case 'flash_call':
    case 'missed_call':
      return 'Delivered via phone call';
    case 'email':
      return 'Sent to your verified email';
    case 'fragment':
      return 'Delivered via Fragment';
    default:
      return 'Verification code sent by Telegram';
  }
}

function isPasswordNeededError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return msg.toUpperCase().includes('SESSION_PASSWORD_NEEDED');
}

export function AuthWizardScreen(): React.JSX.Element {
  const { config, createAuthClient, completeAuthLogin, loginWithSessionString } = useEngine();

  const [step, setStep] = useState<WizardStep>('credentials');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Step 1: API Credentials
  const [presetId, setPresetId] = useState<CredentialPresetId>(config.presetId || 'telegram-desktop');
  const [customApiId, setCustomApiId] = useState(config.customApi?.apiId ?? '');
  const [customApiHash, setCustomApiHash] = useState(config.customApi?.apiHash ?? '');
  const [customDeviceModel, setCustomDeviceModel] = useState(config.customApi?.deviceModel ?? '');
  const [customAppVersion, setCustomAppVersion] = useState(config.customApi?.appVersion ?? '');
  const [showAdvancedCustom, setShowAdvancedCustom] = useState(false);

  // Step 2: Phone / Session Import
  const [phoneMode, setPhoneMode] = useState<PhoneMode>('phone');
  const [countryCode, setCountryCode] = useState('+1');
  const [phoneLocal, setPhoneLocal] = useState('');
  const [sessionInput, setSessionInput] = useState('');

  // Step 3: OTP
  const [sentCode, setSentCode] = useState<AuthSentCodeInfo | null>(null);
  const [otpCode, setOtpCode] = useState('');
  const [resendCountdown, setResendCountdown] = useState(0);

  // Step 4: 2FA Password
  const [passwordInfo, setPasswordInfo] = useState<AuthPasswordInfo | null>(null);
  const [password, setPassword] = useState('');

  // Active temporary MTProto auth client
  const authClientRef = useRef<INekoAuthClient | null>(null);
  const prewarmPromiseRef = useRef<Promise<void> | null>(null);
  const prewarmKeyRef = useRef<string | null>(null);
  const scrollViewRef = useRef<ScrollView | null>(null);
  const otpInputRef = useRef<TextInput | null>(null);

  const destroyAuthClient = useCallback(async () => {
    const existing = authClientRef.current;
    authClientRef.current = null;
    prewarmPromiseRef.current = null;
    prewarmKeyRef.current = null;
    if (existing) {
      try {
        await existing.destroy();
      } catch {
        // Ignore cleanup errors
      }
    }
  }, []);

  useEffect(() => {
    return () => {
      void destroyAuthClient();
    };
  }, [destroyAuthClient]);

  // Countdown timer for OTP resend
  useEffect(() => {
    if (step !== 'otp' || resendCountdown <= 0) return;
    const timer = setInterval(() => {
      setResendCountdown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [step, resendCountdown]);

  const resolveCredentials = useCallback((): {
    resolved: ResolvedCredentials;
    customApi?: CustomApiConfig;
  } | null => {
    if (presetId === 'custom') {
      const parsedId = Number(customApiId.trim());
      const hash = customApiHash.trim();
      if (!Number.isInteger(parsedId) || parsedId <= 0) {
        setError('Please enter a valid numeric API ID from my.telegram.org.');
        return null;
      }
      if (!/^[a-fA-F0-9]{16,64}$/.test(hash)) {
        setError('Please enter a valid hexadecimal API Hash from my.telegram.org.');
        return null;
      }
      const customApi: CustomApiConfig = {
        apiId: String(parsedId),
        apiHash: hash,
        deviceModel: customDeviceModel.trim() || undefined,
        appVersion: customAppVersion.trim() || undefined,
      };
      return {
        resolved: {
          apiId: parsedId,
          apiHash: hash,
          initConnectionOptions: {
            deviceModel: customApi.deviceModel || 'Android',
            appVersion: customApi.appVersion || '2.0.0',
            langPack: '',
            langCode: 'en',
            systemLangCode: 'en',
          },
        },
        customApi,
      };
    }

    const preset = getPresetOption(presetId);
    return {
      resolved: {
        apiId: preset.apiId ?? 2040,
        apiHash: preset.apiHash ?? 'b18441a1ff607e10a989891a5462e627',
        initConnectionOptions: preset.initConnectionOptions,
      },
    };
  }, [presetId, customApiId, customApiHash, customDeviceModel, customAppVersion]);

  const fullPhoneNumber = useMemo(() => {
    const cleanCode = countryCode.trim().startsWith('+')
      ? countryCode.trim()
      : `+${countryCode.trim().replace(/[^\d]/g, '')}`;
    const digits = phoneLocal.replace(/[^\d]/g, '');
    return `${cleanCode}${digits}`;
  }, [countryCode, phoneLocal]);

  const finalizeAuthorizedClient = useCallback(
    async (client: INekoAuthClient, profile: TelegramUserProfile) => {
      const credsResult = resolveCredentials();
      if (!credsResult) return;
      const exportedSession = await client.exportSession();
      await destroyAuthClient();
      await completeAuthLogin({
        presetId,
        apiId: credsResult.resolved.apiId,
        apiHash: credsResult.resolved.apiHash,
        customApi: credsResult.customApi,
        sessionString: exportedSession,
        profile,
      });
      haptic.success();
    },
    [completeAuthLogin, destroyAuthClient, presetId, resolveCredentials],
  );

  // Step 1 -> Step 2 (pre-warm MTProto WebSocket + DH auth key while user types phone number)
  const handleContinueCredentials = () => {
    setError(null);
    const creds = resolveCredentials();
    if (!creds) {
      haptic.warning();
      return;
    }
    haptic.selection();
    setStep('phone');

    const credKey = `${presetId}:${creds.resolved.apiId}:${creds.resolved.apiHash}`;
    void (async () => {
      try {
        await destroyAuthClient();
        const client = createAuthClient(creds.resolved);
        authClientRef.current = client;
        prewarmKeyRef.current = credKey;
        const p = client.connect();
        prewarmPromiseRef.current = p;
        await p;
      } catch {
        // If pre-warm fails, handleSendCode will cleanly create & connect a fresh client
        if (prewarmKeyRef.current === credKey) {
          prewarmPromiseRef.current = null;
          prewarmKeyRef.current = null;
        }
      }
    })();
  };

  // Step 2: Send verification code
  const handleSendCode = async () => {
    setError(null);
    const creds = resolveCredentials();
    if (!creds) return;

    const digitsOnly = fullPhoneNumber.replace(/[^\d]/g, '');
    if (digitsOnly.length < 7 || digitsOnly.length > 16) {
      setError('Please enter a complete phone number with country code.');
      haptic.warning();
      return;
    }

    setBusy(true);
    try {
      const credKey = `${presetId}:${creds.resolved.apiId}:${creds.resolved.apiHash}`;
      let client: INekoAuthClient | null = null;
      if (authClientRef.current && prewarmKeyRef.current === credKey) {
        try {
          if (prewarmPromiseRef.current) {
            await prewarmPromiseRef.current;
          }
          client = authClientRef.current;
        } catch {
          client = null;
        }
      }
      if (!client) {
        await destroyAuthClient();
        client = createAuthClient(creds.resolved);
        authClientRef.current = client;
        prewarmKeyRef.current = credKey;
        await client.connect();
      }
      const result = await client.sendCode(fullPhoneNumber);

      if (result.kind === 'authorized') {
        await finalizeAuthorizedClient(client, result.user);
        return;
      }

      setSentCode(result.sentCode);
      setOtpCode('');
      setResendCountdown(Math.max(15, result.sentCode.timeout || 60));
      setStep('otp');
      haptic.success();
      setTimeout(() => otpInputRef.current?.focus(), 200);
    } catch (err) {
      haptic.error();
      setError(formatTelegramError(err));
    } finally {
      setBusy(false);
    }
  };

  // Step 2 (Alt): Import existing session string
  const handleSessionImport = async () => {
    setError(null);
    const creds = resolveCredentials();
    if (!creds) return;
    const trimmed = sessionInput.trim();
    if (trimmed.length < 20) {
      setError('Please paste a valid NekoUB session string.');
      haptic.warning();
      return;
    }
    setBusy(true);
    try {
      await destroyAuthClient();
      await loginWithSessionString({
        presetId,
        resolved: creds.resolved,
        customApi: creds.customApi,
        sessionString: trimmed,
      });
      haptic.success();
    } catch (err) {
      haptic.error();
      setError(formatTelegramError(err));
    } finally {
      setBusy(false);
    }
  };

  // Step 3: Resend OTP
  const handleResendOtp = async () => {
    if (!authClientRef.current || !sentCode || resendCountdown > 0) return;
    setError(null);
    setBusy(true);
    try {
      const next = await authClientRef.current.resendCode(sentCode.phone, sentCode.phoneCodeHash);
      setSentCode(next);
      setResendCountdown(Math.max(15, next.timeout || 60));
      haptic.success();
    } catch (err) {
      haptic.error();
      setError(formatTelegramError(err));
    } finally {
      setBusy(false);
    }
  };

  // Step 3: Verify OTP
  const handleVerifyOtp = async () => {
    const client = authClientRef.current;
    if (!client || !sentCode) {
      setError('Auth session expired. Please request a new code.');
      setStep('phone');
      return;
    }
    const cleanCode = otpCode.replace(/\s+/g, '');
    if (cleanCode.length < 4) {
      setError('Enter the verification code sent by Telegram.');
      haptic.warning();
      return;
    }

    setError(null);
    setBusy(true);
    try {
      const profile = await client.signIn({
        phone: sentCode.phone,
        phoneCodeHash: sentCode.phoneCodeHash,
        phoneCode: cleanCode,
      });
      await finalizeAuthorizedClient(client, profile);
    } catch (err) {
      if (isPasswordNeededError(err)) {
        // Immediately fetch 2FA password hint & SRP parameters!
        try {
          const info = await client.getPasswordInfo();
          setPasswordInfo(info);
        } catch {
          setPasswordInfo({ hasPassword: true, hint: null });
        }
        setPassword('');
        setError(null);
        setStep('password');
        haptic.medium();
      } else {
        haptic.error();
        setError(formatTelegramError(err));
      }
    } finally {
      setBusy(false);
    }
  };

  // Step 4: Verify 2FA Cloud Password
  const handleVerifyPassword = async () => {
    const client = authClientRef.current;
    if (!client) {
      setError('Auth session expired. Please start again.');
      setStep('phone');
      return;
    }
    if (!password) {
      setError('Please enter your two-step verification password.');
      haptic.warning();
      return;
    }

    setError(null);
    setBusy(true);
    try {
      const profile = await client.checkPassword(password, passwordInfo);
      await finalizeAuthorizedClient(client, profile);
    } catch (err) {
      haptic.error();
      setError(formatTelegramError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleBack = () => {
    setError(null);
    haptic.light();
    if (step === 'phone') {
      void destroyAuthClient();
      setStep('credentials');
    } else if (step === 'otp') {
      setStep('phone');
    } else if (step === 'password') {
      setStep('phone');
    }
  };

  const currentStepIndex = STEP_LABELS.findIndex((s) => s.key === step);
  const passwordHint = passwordInfo?.hint?.trim() || null;

  return (
    <SafeAreaView style={styles.safeArea}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior="padding"
        keyboardVerticalOffset={Platform.OS === 'android' ? 24 : 0}
      >
        <ScrollView
          ref={scrollViewRef}
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {/* Branding Hero */}
          <View style={styles.hero}>
            <View style={styles.logoGlowWrap}>
              <Image
                source={require('../../../assets/splash-icon.png')}
                style={styles.logoImage}
                resizeMode="contain"
              />
            </View>
            <Text style={styles.brandTitle}>NekoUB</Text>
            <Text style={styles.brandTagline}>
              Nya~ Connect your Telegram account to launch your mobile userbot
            </Text>
          </View>

          {/* Stepper Bar */}
          <View style={styles.stepper}>
            {STEP_LABELS.map((item, idx) => {
              const isDone = idx < currentStepIndex;
              const isActive = idx === currentStepIndex;
              return (
                <React.Fragment key={item.key}>
                  <View style={styles.stepNode}>
                    <View
                      style={[
                        styles.stepCircle,
                        isActive && styles.stepCircleActive,
                        isDone && styles.stepCircleDone,
                      ]}
                    >
                      {isDone ? (
                        <CheckCircle2 size={14} color={colors.textInverse} />
                      ) : (
                        <Text
                          style={[
                            styles.stepNum,
                            (isActive || isDone) && styles.stepNumActive,
                          ]}
                        >
                          {item.num}
                        </Text>
                      )}
                    </View>
                    <Text
                      style={[
                        styles.stepLabel,
                        isActive && styles.stepLabelActive,
                      ]}
                    >
                      {item.label}
                    </Text>
                  </View>
                  {idx < STEP_LABELS.length - 1 ? (
                    <View
                      style={[
                        styles.stepLine,
                        idx < currentStepIndex && styles.stepLineDone,
                      ]}
                    />
                  ) : null}
                </React.Fragment>
              );
            })}
          </View>

          {/* Error Banner */}
          {error ? (
            <View style={styles.errorBanner}>
              <AlertCircle size={18} color={colors.coral} style={{ marginTop: 1 }} />
              <Text style={styles.errorBannerText}>{error}</Text>
            </View>
          ) : null}

          {/* STEP 1: API Credentials */}
          {step === 'credentials' ? (
            <Card style={styles.card}>
              <View style={styles.cardHeaderRow}>
                <Sparkles size={18} color={colors.sakura} />
                <Text style={styles.cardTitle}>Choose API Credentials</Text>
              </View>
              <Text style={styles.cardDesc}>
                Pick a pre-configured official Telegram client preset or supply your own API keys from my.telegram.org.
              </Text>

              <View style={styles.presetList}>
                {CREDENTIAL_PRESETS.map((preset) => {
                  const selected = presetId === preset.id;
                  return (
                    <Pressable
                      key={preset.id}
                      onPress={() => {
                        haptic.selection();
                        setPresetId(preset.id);
                        setError(null);
                      }}
                      style={[styles.presetCard, selected && styles.presetCardSelected]}
                    >
                      <View style={styles.presetTopRow}>
                        <View style={styles.presetTitleRow}>
                          {preset.id === 'telegram-desktop' ? (
                            <Monitor
                              size={17}
                              color={selected ? colors.sakura : colors.textSecondary}
                            />
                          ) : preset.id === 'telegram-web' ? (
                            <Terminal
                              size={17}
                              color={selected ? colors.sakura : colors.textSecondary}
                            />
                          ) : (
                            <Sliders
                              size={17}
                              color={selected ? colors.sakura : colors.textSecondary}
                            />
                          )}
                          <Text
                            style={[
                              styles.presetLabel,
                              selected && styles.presetLabelSelected,
                            ]}
                          >
                            {preset.label}
                          </Text>
                        </View>
                        {preset.recommended ? (
                          <StatusPill label="Recommended" tone="mint" compact />
                        ) : preset.apiId ? (
                          <StatusPill label={`ID ${preset.apiId}`} tone="muted" compact />
                        ) : null}
                      </View>
                      <Text style={styles.presetDesc}>{preset.description}</Text>
                    </Pressable>
                  );
                })}
              </View>

              {presetId === 'custom' ? (
                <View style={styles.customBox}>
                  <FieldInput
                    label="API ID"
                    value={customApiId}
                    onChangeText={setCustomApiId}
                    placeholder="e.g. 12345678"
                    keyboardType="number-pad"
                    mono
                  />
                  <FieldInput
                    label="API Hash"
                    value={customApiHash}
                    onChangeText={setCustomApiHash}
                    placeholder="32-character hex hash"
                    autoCapitalize="none"
                    autoCorrect={false}
                    mono
                    secret
                  />
                  <Pressable
                    onPress={() => {
                      haptic.selection();
                      setShowAdvancedCustom((v) => !v);
                    }}
                    style={styles.advancedToggle}
                  >
                    <Text style={styles.advancedToggleText}>
                      {showAdvancedCustom ? 'Hide' : 'Show'} optional device overrides
                    </Text>
                  </Pressable>
                  {showAdvancedCustom ? (
                    <View style={{ marginTop: spacing.sm }}>
                      <FieldInput
                        label="Device Model (optional)"
                        value={customDeviceModel}
                        onChangeText={setCustomDeviceModel}
                        placeholder="Android"
                      />
                      <FieldInput
                        label="App Version (optional)"
                        value={customAppVersion}
                        onChangeText={setCustomAppVersion}
                        placeholder="2.0.0"
                      />
                    </View>
                  ) : null}
                </View>
              ) : null}

              <Button
                label="Continue"
                onPress={handleContinueCredentials}
                fullWidth
                style={{ marginTop: spacing.sm }}
              />
            </Card>
          ) : null}

          {/* STEP 2: Phone Number or Session String */}
          {step === 'phone' ? (
            <Card style={styles.card}>
              <View style={styles.cardHeaderRow}>
                <Phone size={18} color={colors.sakura} />
                <Text style={styles.cardTitle}>Sign In to Telegram</Text>
              </View>

              {/* Mode Switcher */}
              <View style={styles.segmentWrap}>
                <Pressable
                  onPress={() => {
                    haptic.selection();
                    setPhoneMode('phone');
                    setError(null);
                  }}
                  style={[
                    styles.segmentBtn,
                    phoneMode === 'phone' && styles.segmentBtnActive,
                  ]}
                >
                  <Text
                    style={[
                      styles.segmentText,
                      phoneMode === 'phone' && styles.segmentTextActive,
                    ]}
                  >
                    Phone Number
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => {
                    haptic.selection();
                    setPhoneMode('session');
                    setError(null);
                  }}
                  style={[
                    styles.segmentBtn,
                    phoneMode === 'session' && styles.segmentBtnActive,
                  ]}
                >
                  <Text
                    style={[
                      styles.segmentText,
                      phoneMode === 'session' && styles.segmentTextActive,
                    ]}
                  >
                    Paste Session String
                  </Text>
                </Pressable>
              </View>

              {phoneMode === 'phone' ? (
                <>
                  <Text style={styles.cardDesc}>
                    Enter your Telegram phone number. Telegram will send a verification code directly to your app or SMS.
                  </Text>

                  {/* Quick country code chips */}
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={styles.countryChips}
                  >
                    {QUICK_COUNTRY_CODES.map((code) => {
                      const active = countryCode.trim() === code;
                      return (
                        <Pressable
                          key={code}
                          onPress={() => {
                            haptic.selection();
                            setCountryCode(code);
                          }}
                          style={[
                            styles.countryChip,
                            active && styles.countryChipActive,
                          ]}
                        >
                          <Text
                            style={[
                              styles.countryChipText,
                              active && styles.countryChipTextActive,
                            ]}
                          >
                            {code}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </ScrollView>

                  <View style={styles.phoneRow}>
                    <FieldInput
                      label="Code"
                      value={countryCode}
                      onChangeText={setCountryCode}
                      placeholder="+1"
                      keyboardType="phone-pad"
                      mono
                      containerStyle={styles.countryInputWrap}
                    />
                    <FieldInput
                      label="Phone Number"
                      value={phoneLocal}
                      onChangeText={setPhoneLocal}
                      placeholder="555 123 4567"
                      keyboardType="phone-pad"
                      mono
                      containerStyle={styles.phoneInputWrap}
                    />
                  </View>

                  <Button
                    label="Send Verification Code"
                    onPress={handleSendCode}
                    loading={busy}
                    fullWidth
                  />
                </>
              ) : (
                <>
                  <Text style={styles.cardDesc}>
                    Already exported a NekoUB session string? Paste it below to connect immediately without an OTP code.
                  </Text>
                  <FieldInput
                    label="Session String"
                    value={sessionInput}
                    onChangeText={setSessionInput}
                    placeholder="Paste base64 session string here..."
                    multiline
                    autoCapitalize="none"
                    autoCorrect={false}
                    mono
                  />
                  <Button
                    label="Sign In with Session"
                    onPress={handleSessionImport}
                    loading={busy}
                    fullWidth
                  />
                </>
              )}

              <Button
                label="Back to API Presets"
                variant="ghost"
                icon={<ArrowLeft size={16} color={colors.textSecondary} />}
                onPress={handleBack}
                disabled={busy}
                style={{ marginTop: spacing.sm }}
              />
            </Card>
          ) : null}

          {/* STEP 3: OTP Code */}
          {step === 'otp' ? (
            <Card style={styles.card}>
              <View style={styles.cardHeaderRow}>
                <ShieldCheck size={18} color={colors.sakura} />
                <Text style={styles.cardTitle}>Enter Verification Code</Text>
              </View>

              <View style={styles.deliveryInfoBox}>
                <Text style={styles.deliveryPhone}>{sentCode?.phone ?? fullPhoneNumber}</Text>
                <StatusPill
                  label={formatCodeDeliveryType(sentCode?.type)}
                  tone="sky"
                  dot
                  compact
                />
              </View>

              <View style={styles.otpContainer}>
                <TextInput
                  ref={otpInputRef}
                  value={otpCode}
                  onChangeText={(val) => setOtpCode(val.replace(/[^\d]/g, ''))}
                  placeholder={'•'.repeat(sentCode?.length || 5)}
                  placeholderTextColor={colors.textMuted}
                  keyboardType="number-pad"
                  maxLength={Math.max(sentCode?.length || 5, 6)}
                  selectionColor={colors.sakura}
                  style={styles.otpInput}
                  autoFocus
                />
                <Text style={styles.otpSubHint}>
                  Enter the {sentCode?.length || 5}-digit code from Telegram
                </Text>
              </View>

              <Button
                label="Verify Code"
                onPress={handleVerifyOtp}
                loading={busy}
                fullWidth
              />

              <View style={styles.otpFooterActions}>
                <Button
                  label={
                    resendCountdown > 0
                      ? `Resend in ${resendCountdown}s`
                      : 'Resend Code'
                  }
                  variant="secondary"
                  compact
                  icon={<RefreshCw size={14} color={colors.lavender} />}
                  disabled={busy || resendCountdown > 0}
                  onPress={handleResendOtp}
                />
                <Button
                  label="Change Number"
                  variant="ghost"
                  compact
                  disabled={busy}
                  onPress={handleBack}
                />
              </View>
            </Card>
          ) : null}

          {/* STEP 4: 2FA Cloud Password with PROMINENT Hint Card */}
          {step === 'password' ? (
            <Card style={styles.card}>
              <View style={styles.cardHeaderRow}>
                <Lock size={18} color={colors.sakura} />
                <Text style={styles.cardTitle}>Two-Step Verification</Text>
              </View>
              <Text style={styles.cardDesc}>
                Your account is protected with a Telegram cloud password. Enter it below to complete sign-in.
              </Text>

              {/* PROMINENT 2FA Password Hint Card */}
              <View
                style={[
                  styles.hintCard,
                  passwordHint ? styles.hintCardActive : styles.hintCardMuted,
                ]}
              >
                <View style={styles.hintCardHeader}>
                  <KeyRound
                    size={16}
                    color={passwordHint ? colors.sakura : colors.textMuted}
                  />
                  <Text
                    style={[
                      styles.hintCardLabel,
                      !passwordHint && { color: colors.textMuted },
                    ]}
                  >
                    Password Hint from Telegram
                  </Text>
                </View>
                <Text
                  style={[
                    styles.hintCardValue,
                    !passwordHint && styles.hintCardEmpty,
                  ]}
                >
                  {passwordHint ? `Hint: ${passwordHint}` : 'No password hint configured on this account.'}
                </Text>
              </View>

              <FieldInput
                label="2FA Cloud Password"
                value={password}
                onChangeText={setPassword}
                placeholder="Enter your Telegram 2FA password"
                secret
                autoCapitalize="none"
                autoCorrect={false}
                onFocus={() => {
                  setTimeout(() => scrollViewRef.current?.scrollToEnd({ animated: true }), 180);
                }}
                onSubmitEditing={handleVerifyPassword}
                returnKeyType="done"
              />

              <Button
                label="Verify & Launch NekoUB"
                onPress={handleVerifyPassword}
                loading={busy}
                fullWidth
              />

              <Button
                label="Start Over"
                variant="ghost"
                icon={<ArrowLeft size={16} color={colors.textSecondary} />}
                onPress={handleBack}
                disabled={busy}
                style={{ marginTop: spacing.sm }}
              />
            </Card>
          ) : null}

          <Text style={styles.footerPrivacy}>
            Your session and API credentials stay encrypted on this device inside Android Keystore.
          </Text>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.canvas,
  },
  flex: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.xl,
    paddingBottom: spacing.xxxl,
  },
  hero: {
    alignItems: 'center',
    marginBottom: spacing.xl,
  },
  logoGlowWrap: {
    width: 92,
    height: 92,
    borderRadius: 26,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.sakuraBorder,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.md,
    overflow: 'hidden',
  },
  logoImage: {
    width: 88,
    height: 88,
  },
  brandTitle: {
    ...typography.h1,
    fontSize: 28,
    color: colors.textPrimary,
  },
  brandTagline: {
    ...typography.bodySecondary,
    textAlign: 'center',
    marginTop: 6,
    maxWidth: 300,
  },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.xl,
    paddingHorizontal: spacing.sm,
  },
  stepNode: {
    alignItems: 'center',
    gap: 5,
  },
  stepCircle: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: colors.input,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepCircleActive: {
    backgroundColor: colors.sakuraSoft,
    borderColor: colors.sakura,
  },
  stepCircleDone: {
    backgroundColor: colors.mint,
    borderColor: colors.mint,
  },
  stepNum: {
    fontSize: 12,
    fontWeight: '700',
    color: colors.textMuted,
  },
  stepNumActive: {
    color: colors.sakura,
  },
  stepLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: colors.textMuted,
  },
  stepLabelActive: {
    color: colors.textPrimary,
  },
  stepLine: {
    flex: 1,
    height: 2,
    backgroundColor: colors.border,
    marginHorizontal: spacing.xs,
    marginBottom: 18,
    borderRadius: 1,
  },
  stepLineDone: {
    backgroundColor: colors.mint,
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    backgroundColor: colors.coralSoft,
    borderWidth: 1,
    borderColor: colors.coralBorder,
    borderRadius: radii.md,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  errorBannerText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    color: colors.coral,
    fontWeight: '500',
  },
  card: {
    marginBottom: spacing.lg,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginBottom: 6,
  },
  cardTitle: {
    ...typography.h3,
    fontSize: 17,
  },
  cardDesc: {
    ...typography.bodySecondary,
    marginBottom: spacing.lg,
  },
  presetList: {
    gap: spacing.sm + 2,
    marginBottom: spacing.md,
  },
  presetCard: {
    backgroundColor: colors.input,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
  },
  presetCardSelected: {
    backgroundColor: colors.sakuraSoft,
    borderColor: colors.sakura,
  },
  presetTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    marginBottom: 5,
  },
  presetTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    flex: 1,
  },
  presetLabel: {
    fontSize: 14.5,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  presetLabelSelected: {
    color: colors.sakura,
  },
  presetDesc: {
    fontSize: 12.5,
    lineHeight: 18,
    color: colors.textSecondary,
  },
  customBox: {
    marginTop: spacing.xs,
    paddingTop: spacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  advancedToggle: {
    alignSelf: 'flex-start',
    paddingVertical: 4,
    marginBottom: spacing.xs,
  },
  advancedToggleText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: colors.lavender,
  },
  segmentWrap: {
    flexDirection: 'row',
    backgroundColor: colors.input,
    borderRadius: radii.md,
    padding: 4,
    marginTop: spacing.sm,
    marginBottom: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  segmentBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: radii.sm + 2,
    alignItems: 'center',
  },
  segmentBtnActive: {
    backgroundColor: colors.cardElevated,
    borderWidth: 1,
    borderColor: colors.sakuraBorder,
  },
  segmentText: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.textMuted,
  },
  segmentTextActive: {
    color: colors.sakura,
  },
  countryChips: {
    gap: spacing.sm,
    paddingBottom: spacing.md,
  },
  countryChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radii.pill,
    backgroundColor: colors.input,
    borderWidth: 1,
    borderColor: colors.border,
  },
  countryChipActive: {
    backgroundColor: colors.lavenderSoft,
    borderColor: colors.lavender,
  },
  countryChipText: {
    fontFamily: fontMono,
    fontSize: 12.5,
    fontWeight: '600',
    color: colors.textSecondary,
  },
  countryChipTextActive: {
    color: colors.lavender,
  },
  phoneRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  countryInputWrap: {
    width: 86,
  },
  phoneInputWrap: {
    flex: 1,
  },
  deliveryInfoBox: {
    backgroundColor: colors.input,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    gap: spacing.sm,
    marginTop: spacing.sm,
    marginBottom: spacing.lg,
  },
  deliveryPhone: {
    fontFamily: fontMono,
    fontSize: 15,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  otpContainer: {
    alignItems: 'center',
    marginBottom: spacing.lg,
  },
  otpInput: {
    width: '100%',
    backgroundColor: colors.input,
    borderWidth: 1.5,
    borderColor: colors.sakuraBorder,
    borderRadius: radii.lg,
    paddingVertical: 16,
    paddingHorizontal: spacing.lg,
    fontFamily: fontMono,
    fontSize: 28,
    fontWeight: '700',
    letterSpacing: 14,
    textAlign: 'center',
    color: colors.textPrimary,
  },
  otpSubHint: {
    ...typography.caption,
    marginTop: spacing.sm,
  },
  otpFooterActions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: spacing.md,
    gap: spacing.sm,
  },
  hintCard: {
    borderRadius: radii.md,
    borderWidth: 1.5,
    padding: spacing.md + 2,
    marginBottom: spacing.lg,
  },
  hintCardActive: {
    backgroundColor: colors.lavenderSoft,
    borderColor: colors.lavender,
  },
  hintCardMuted: {
    backgroundColor: colors.input,
    borderColor: colors.border,
  },
  hintCardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginBottom: 6,
  },
  hintCardLabel: {
    fontSize: 11.5,
    fontWeight: '700',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    color: colors.sakura,
  },
  hintCardValue: {
    fontSize: 16,
    fontWeight: '700',
    color: colors.textPrimary,
    lineHeight: 22,
  },
  hintCardEmpty: {
    fontSize: 13,
    fontWeight: '400',
    color: colors.textMuted,
  },
  footerPrivacy: {
    ...typography.caption,
    textAlign: 'center',
    paddingHorizontal: spacing.md,
  },
});
