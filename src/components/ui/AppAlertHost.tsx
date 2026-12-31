import React, { useEffect, useState } from 'react';
import { Alert, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { ResponsiveModal } from './ResponsiveModal';
import { useAppTheme } from '../../styles/theme';

export interface AppAlertButton {
  text: string;
  style?: 'default' | 'cancel' | 'destructive';
  onPress?: () => void;
}

interface AlertPayload {
  title: string;
  message?: string;
  buttons: AppAlertButton[];
}

type AlertListener = (payload: AlertPayload) => void;
let activeListener: AlertListener | null = null;

/**
 * Cross-platform alert & confirmation helper.
 * Delegates to native `Alert.alert` on iOS/Android, and renders a themed
 * `ResponsiveModal` via `<AppAlertHost />` on Web (where RNW `Alert.alert` is a no-op).
 */
export function appAlert(
  title: string,
  message?: string,
  buttons?: AppAlertButton[],
): void {
  const resolvedButtons: AppAlertButton[] =
    buttons && buttons.length > 0 ? buttons : [{ text: 'OK', style: 'default' }];

  if (
    Platform.OS === 'ios' ||
    (Platform.OS === 'android' && resolvedButtons.length <= 3)
  ) {
    Alert.alert(title, message, resolvedButtons);
    return;
  }

  if (activeListener) {
    activeListener({ title, message, buttons: resolvedButtons });
    return;
  }

  if (Platform.OS !== 'web') {
    Alert.alert(title, message, resolvedButtons.slice(0, 3));
    return;
  }

  if (typeof window !== 'undefined') {
    const fullText = message ? `${title}\n\n${message}` : title;
    const actionBtn = resolvedButtons.find((b) => b.style !== 'cancel');
    if (resolvedButtons.length > 1 && actionBtn) {
      if (window.confirm(fullText)) {
        actionBtn.onPress?.();
      } else {
        resolvedButtons.find((b) => b.style === 'cancel')?.onPress?.();
      }
    } else {
      window.alert(fullText);
      resolvedButtons[0]?.onPress?.();
    }
  }
}

export const AppAlertHost: React.FC = () => {
  const { colors, isDark } = useAppTheme();
  const [queue, setQueue] = useState<AlertPayload[]>([]);

  useEffect(() => {
    const listener: AlertListener = (payload) => {
      setQueue((prev) => [...prev, payload]);
    };
    activeListener = listener;
    return () => {
      if (activeListener === listener) activeListener = null;
    };
  }, []);

  const current = queue[0] ?? null;

  const dismissWith = (onPress?: () => void) => {
    setQueue((prev) => prev.slice(1));
    onPress?.();
  };

  const handleBackdropClose = () => {
    const fallbackBtn =
      current?.buttons.find((b) => b.style === 'cancel') ??
      (current?.buttons.length === 1 ? current.buttons[0] : undefined);
    dismissWith(fallbackBtn?.onPress);
  };

  return (
    <ResponsiveModal
      visible={Boolean(current)}
      onClose={handleBackdropClose}
      maxWidth={420}
    >
      {current && (
        <View style={styles.body}>
          <Text style={[styles.title, { color: colors.textPrimary }]}>{current.title}</Text>
          {Boolean(current.message) && (
            <Text style={[styles.message, { color: colors.textSecondary }]}>
              {current.message}
            </Text>
          )}

          <View
            style={[
              styles.actions,
              current.buttons.length >= 3 && styles.actionsStacked,
            ]}
          >
            {current.buttons.map((btn, idx) => {
              const isCancel = btn.style === 'cancel';
              const isDestructive = btn.style === 'destructive';
              const bg = isDestructive
                ? colors.red
                : isCancel
                  ? colors.surface
                  : colors.primary;
              const textColor = isDestructive
                ? '#FFFFFF'
                : isCancel
                  ? colors.textPrimary
                  : isDark
                    ? colors.bg
                    : '#FFFFFF';

              return (
                <Pressable
                  key={`${btn.text}-${idx}`}
                  accessibilityRole="button"
                  accessibilityLabel={btn.text}
                  onPress={() => dismissWith(btn.onPress)}
                  style={({ pressed }) => [
                    styles.btn,
                    current.buttons.length < 3 && styles.btnFlex,
                    {
                      backgroundColor: bg,
                      borderColor: isCancel ? colors.border : 'transparent',
                      borderWidth: isCancel ? StyleSheet.hairlineWidth : 0,
                      opacity: pressed ? 0.8 : 1,
                    },
                  ]}
                >
                  <Text style={[styles.btnText, { color: textColor }]}>{btn.text}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      )}
    </ResponsiveModal>
  );
};

const styles = StyleSheet.create({
  body: {
    paddingHorizontal: 22,
    paddingTop: 22,
    paddingBottom: 20,
    gap: 10,
  },
  title: {
    fontSize: 18,
    fontWeight: '700',
  },
  message: {
    fontSize: 14,
    lineHeight: 20,
  },
  actions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 10,
  },
  actionsStacked: {
    flexDirection: 'column',
  },
  btn: {
    minHeight: 44,
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnFlex: {
    flex: 1,
  },
  btnText: {
    fontSize: 15,
    fontWeight: '700',
    textAlign: 'center',
  },
});
