import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAppTheme } from '../../styles/theme';

export interface ToastPayload {
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  durationMs?: number;
}

interface ActiveToast extends ToastPayload {
  id: number;
}

type ToastListener = (payload: ToastPayload) => void;

let activeToastListener: ToastListener | null = null;
let nextToastId = 1;

export function showToast(payload: ToastPayload): void {
  activeToastListener?.(payload);
}

const DEFAULT_DURATION_MS = 5000;

export const ToastHost: React.FC = () => {
  const { colors, isDark } = useAppTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const [toast, setToast] = useState<ActiveToast | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const dismiss = useCallback(() => {
    clearTimer();
    setToast(null);
  }, [clearTimer]);

  useEffect(() => {
    const listener: ToastListener = (payload) => {
      clearTimer();
      const id = nextToastId++;
      const duration =
        typeof payload.durationMs === 'number' && payload.durationMs > 0
          ? payload.durationMs
          : DEFAULT_DURATION_MS;

      setToast({ ...payload, id });
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        setToast((current) => (current?.id === id ? null : current));
      }, duration);
    };

    activeToastListener = listener;
    return () => {
      if (activeToastListener === listener) {
        activeToastListener = null;
      }
      clearTimer();
    };
  }, [clearTimer]);

  const handleActionPress = () => {
    if (!toast) return;
    const action = toast.onAction;
    dismiss();
    action?.();
  };

  if (!toast) {
    return null;
  }

  const isDesktop = width >= 900;
  const bottomOffset = isDesktop ? 24 : insets.bottom + 76;
  const bgColor = isDark ? colors.surface : colors.primary;
  const textColor = isDark ? colors.textPrimary : '#FFFFFF';

  return (
    <View
      pointerEvents="box-none"
      style={[
        styles.overlay,
        {
          bottom: bottomOffset,
        },
      ]}
    >
      <View
        accessible
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        style={[
          styles.snackbar,
          {
            backgroundColor: bgColor,
            borderColor: isDark ? colors.border : 'transparent',
            borderWidth: isDark ? StyleSheet.hairlineWidth : 0,
          },
          Platform.OS === 'web' ? styles.snackbarWeb : styles.snackbarNative,
        ]}
      >
        <Text
          style={[styles.message, { color: textColor }]}
          numberOfLines={2}
        >
          {toast.message}
        </Text>

        {Boolean(toast.actionLabel && toast.onAction) && (
          <Pressable
            onPress={handleActionPress}
            accessibilityRole="button"
            hitSlop={8}
            style={({ pressed }) => [
              styles.actionBtn,
              {
                backgroundColor: colors.brand,
                opacity: pressed ? 0.8 : 1,
              },
            ]}
          >
            <Text style={[styles.actionText, { color: colors.brandOn }]}>
              {toast.actionLabel}
            </Text>
          </Pressable>
        )}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  overlay: {
    position: 'absolute',
    left: 16,
    right: 16,
    alignItems: 'center',
    zIndex: 9999,
  },
  snackbar: {
    width: '100%',
    maxWidth: 420,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 12,
  },
  snackbarWeb: {
    boxShadow: '0 4px 12px rgba(0, 0, 0, 0.14)',
  },
  snackbarNative: {
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.16,
    shadowRadius: 8,
    elevation: 6,
  },
  message: {
    flex: 1,
    fontSize: 14,
    fontWeight: '500',
    lineHeight: 20,
  },
  actionBtn: {
    minHeight: 28,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    justifyContent: 'center',
    flexShrink: 0,
  },
  actionText: {
    fontSize: 14,
    fontWeight: '700',
  },
});
