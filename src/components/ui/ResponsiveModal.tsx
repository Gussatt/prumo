import React, { useEffect, useRef, useState } from 'react';
import {
  Animated,
  DimensionValue,
  Easing,
  Modal,
  Pressable,
  View,
  StyleSheet,
  useWindowDimensions,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  type ViewProps,
  type ViewStyle,
  type StyleProp,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAppTheme } from '../../styles/theme';
import { MOTION, SPRING } from '../../utils/motionConfig';

const DESKTOP_BREAKPOINT = 900;
const IS_WEB = Platform.OS === 'web';

type WebViewStyle = ViewStyle & {
  transition?: string;
};

type WebDialogProps = Partial<ViewProps> & {
  role?: string;
  'aria-modal'?: boolean;
  tabIndex?: number;
  onClick?: (e: { stopPropagation: () => void }) => void;
};

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

type WebModalOverlayId = symbol | string;

const openWebModalStack: WebModalOverlayId[] = [];

export function isAnyWebModalOpen(): boolean {
  return openWebModalStack.length > 0;
}

export function registerWebModalOverlay(id: string): () => void {
  const existingIdx = openWebModalStack.indexOf(id);
  if (existingIdx !== -1) {
    openWebModalStack.splice(existingIdx, 1);
  }
  openWebModalStack.push(id);
  return () => {
    const removeIdx = openWebModalStack.indexOf(id);
    if (removeIdx !== -1) {
      openWebModalStack.splice(removeIdx, 1);
    }
  };
}

export function isTopWebModalOverlay(id: string): boolean {
  return (
    openWebModalStack.length > 0 &&
    openWebModalStack[openWebModalStack.length - 1] === id
  );
}

interface ResponsiveModalProps {
  visible: boolean;
  onClose: () => void;
  children: React.ReactNode;
  maxWidth?: number;
  maxHeight?: ViewStyle['maxHeight'];
  sheetStyle?: StyleProp<ViewStyle>;
}

/**
 * Adaptive modal container:
 * - Desktop (>= 900px): Centered floating dialog with rounded corners, hairline border & elevation.
 * - Mobile (< 900px): Native bottom sheet with top grabber handle and safe bottom padding.
 */
export const ResponsiveModal: React.FC<ResponsiveModalProps> = ({
  visible,
  onClose,
  children,
  maxWidth = 480,
  maxHeight = '88%',
  sheetStyle,
}) => {
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const { colors, isDark } = useAppTheme();
  const isDesktop = width >= DESKTOP_BREAKPOINT;

  const [prevVisible, setPrevVisible] = useState(visible);
  const [rendered, setRendered] = useState(visible);
  const [entered, setEntered] = useState(() => (IS_WEB ? false : visible));
  const [androidKeyboardHeight, setAndroidKeyboardHeight] = useState(0);

  if (visible !== prevVisible) {
    setPrevVisible(visible);
    if (visible) {
      setRendered(true);
      setEntered(false);
    } else {
      setEntered(false);
      setAndroidKeyboardHeight(0);
    }
  }

  const backdropOpacity = useRef(new Animated.Value(0)).current;
  const cardProgress = useRef(new Animated.Value(0)).current;
  const wasVisibleRef = useRef(visible);
  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const raf1Ref = useRef<number | undefined>(undefined);
  const raf2Ref = useRef<number | undefined>(undefined);
  const animRef = useRef<Animated.CompositeAnimation | null>(null);
  const dialogRef = useRef<View>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const [modalId] = useState(() => Symbol('ResponsiveModal'));
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (Platform.OS !== 'android' || !visible) return;
    const showSub = Keyboard.addListener('keyboardDidShow', (e) => {
      setAndroidKeyboardHeight(Math.max(0, e.endCoordinates.height));
    });
    const hideSub = Keyboard.addListener('keyboardDidHide', () => {
      setAndroidKeyboardHeight(0);
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, [visible]);

  useEffect(() => {
    if (exitTimerRef.current) clearTimeout(exitTimerRef.current);
    if (raf1Ref.current !== undefined && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(raf1Ref.current);
    }
    if (raf2Ref.current !== undefined && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(raf2Ref.current);
    }
    animRef.current?.stop();

    if (IS_WEB) {
      if (visible) {
        wasVisibleRef.current = true;
        raf1Ref.current = requestAnimationFrame(() => {
          raf2Ref.current = requestAnimationFrame(() => {
            setEntered(true);
          });
        });
      } else if (wasVisibleRef.current) {
        wasVisibleRef.current = false;
        exitTimerRef.current = setTimeout(() => {
          setRendered(false);
        }, MOTION.modalExit);
      }
    } else {
      if (visible) {
        wasVisibleRef.current = true;
        backdropOpacity.setValue(0);
        cardProgress.setValue(0);
        animRef.current = Animated.parallel([
          Animated.timing(backdropOpacity, {
            toValue: 1,
            duration: MOTION.fast,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: true,
          }),
          Animated.spring(cardProgress, {
            toValue: 1,
            ...SPRING.snappy,
            useNativeDriver: true,
          }),
        ]);
        animRef.current.start();
      } else if (wasVisibleRef.current) {
        wasVisibleRef.current = false;
        exitTimerRef.current = setTimeout(() => {
          setRendered(false);
        }, MOTION.modalExit + 45);

        animRef.current = Animated.parallel([
          Animated.timing(backdropOpacity, {
            toValue: 0,
            duration: MOTION.modalExit,
            easing: Easing.in(Easing.cubic),
            useNativeDriver: true,
          }),
          Animated.timing(cardProgress, {
            toValue: 0,
            duration: MOTION.modalExit,
            easing: Easing.in(Easing.cubic),
            useNativeDriver: true,
          }),
        ]);
        animRef.current.start(({ finished }) => {
          if (finished) {
            if (exitTimerRef.current) clearTimeout(exitTimerRef.current);
            setRendered(false);
          }
        });
      }
    }

    return () => {
      if (exitTimerRef.current) clearTimeout(exitTimerRef.current);
      if (raf1Ref.current !== undefined && typeof cancelAnimationFrame !== 'undefined') {
        cancelAnimationFrame(raf1Ref.current);
      }
      if (raf2Ref.current !== undefined && typeof cancelAnimationFrame !== 'undefined') {
        cancelAnimationFrame(raf2Ref.current);
      }
      animRef.current?.stop();
    };
  }, [visible, backdropOpacity, cardProgress]);

  useEffect(() => {
    if (!IS_WEB || typeof document === 'undefined' || typeof window === 'undefined') return;

    if (!visible) {
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && prev.isConnected && typeof prev.focus === 'function') {
        prev.focus();
      }
      return;
    }

    const existingIdx = openWebModalStack.indexOf(modalId);
    if (existingIdx !== -1) {
      openWebModalStack.splice(existingIdx, 1);
    }
    openWebModalStack.push(modalId);

    previousFocusRef.current = document.activeElement as HTMLElement | null;

    const focusRaf = requestAnimationFrame(() => {
      if (openWebModalStack[openWebModalStack.length - 1] !== modalId) return;
      const dialogEl = dialogRef.current as unknown as HTMLElement | null;
      if (!dialogEl) return;
      if (dialogEl.contains(document.activeElement)) return;
      const focusables = Array.from(
        dialogEl.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      ).filter((el) => el.getAttribute('aria-hidden') !== 'true');
      if (focusables.length > 0) {
        focusables[0].focus();
      } else {
        dialogEl.focus();
      }
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (openWebModalStack[openWebModalStack.length - 1] !== modalId) return;

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        onCloseRef.current();
        return;
      }

      if (e.key === 'Tab') {
        const dialogEl = dialogRef.current as unknown as HTMLElement | null;
        if (!dialogEl) return;
        const focusables = Array.from(
          dialogEl.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        ).filter((el) => el.getAttribute('aria-hidden') !== 'true');

        if (focusables.length === 0) {
          e.preventDefault();
          dialogEl.focus();
          return;
        }

        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;

        if (e.shiftKey) {
          if (active === first || !dialogEl.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (active === last || !dialogEl.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      cancelAnimationFrame(focusRaf);
      window.removeEventListener('keydown', onKeyDown);
      const removeIdx = openWebModalStack.indexOf(modalId);
      if (removeIdx !== -1) {
        openWebModalStack.splice(removeIdx, 1);
      }
    };
  }, [visible, modalId]);

  const resolvedMaxHeight: DimensionValue | undefined = isDesktop
    ? IS_WEB
      ? ('85vh' as unknown as DimensionValue)
      : maxHeight
    : IS_WEB
      ? ('82vh' as unknown as DimensionValue)
      : maxHeight;

  const webDialogProps: WebDialogProps = IS_WEB
    ? {
        role: 'dialog',
        'aria-modal': true,
        tabIndex: -1,
        onClick: (e) => e.stopPropagation(),
      }
    : {};

  const cardInner = (
    <View
      ref={dialogRef}
      accessibilityViewIsModal
      onStartShouldSetResponder={() => true}
      {...webDialogProps}
      style={[
        styles.baseCard,
        {
          backgroundColor: colors.bg,
          borderColor: colors.border,
          maxHeight: '100%',
          flexShrink: 1,
        },
        isDesktop
          ? [
              styles.desktopDialog,
              {
                maxWidth,
                shadowOpacity: isDark ? 0.35 : 0.12,
              },
            ]
          : [
              styles.mobileSheet,
              {
                paddingBottom:
                  Platform.OS === 'android' && androidKeyboardHeight > 0
                    ? 12
                    : Math.max(insets.bottom, 20),
              },
            ],
        sheetStyle,
      ]}
    >
      {!isDesktop && (
        <View style={styles.grabberRow}>
          <View style={[styles.grabber, { backgroundColor: colors.textGhost }]} />
        </View>
      )}
      {children}
    </View>
  );

  if (IS_WEB) {
    return (
      <Modal
        visible={rendered}
        transparent
        animationType="none"
        onRequestClose={onClose}
      >
        <View
          style={[
            styles.overlay,
            isDesktop ? styles.overlayDesktop : styles.overlayMobile,
            {
              opacity: entered ? 1 : 0,
              transition: 'opacity 160ms ease-out',
            } as WebViewStyle,
          ]}
        >
          <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
          <View
            style={[
              {
                width: '100%',
                maxHeight: resolvedMaxHeight,
                flexShrink: 1,
                alignItems: isDesktop ? 'center' : 'stretch',
                transform: isDesktop
                  ? [
                      { scale: entered ? 1 : 0.96 },
                      { translateY: entered ? 0 : 8 },
                    ]
                  : [{ translateY: entered ? 0 : 28 }],
                transition: 'transform 200ms cubic-bezier(0.22, 1, 0.36, 1)',
              } as WebViewStyle,
            ]}
          >
            {cardInner}
          </View>
        </View>
      </Modal>
    );
  }

  const cardAnimatedStyle = isDesktop
    ? {
        opacity: cardProgress,
        transform: [
          {
            scale: cardProgress.interpolate({
              inputRange: [0, 1],
              outputRange: [0.95, 1],
            }),
          },
          {
            translateY: cardProgress.interpolate({
              inputRange: [0, 1],
              outputRange: [10, 0],
            }),
          },
        ],
      }
    : {
        opacity: cardProgress,
        transform: [
          {
            translateY: cardProgress.interpolate({
              inputRange: [0, 1],
              outputRange: [36, 0],
            }),
          },
        ],
      };

  return (
    <Modal
      visible={rendered}
      transparent
      animationType="none"
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <Animated.View
          style={[
            styles.overlay,
            isDesktop ? styles.overlayDesktop : styles.overlayMobile,
            {
              opacity: backdropOpacity,
              paddingBottom: Platform.OS === 'android' ? androidKeyboardHeight : 0,
            },
          ]}
        >
          <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
          <Animated.View
            style={[
              {
                width: '100%',
                maxHeight: resolvedMaxHeight,
                flexShrink: 1,
                alignItems: isDesktop ? 'center' : 'stretch',
              },
              cardAnimatedStyle,
            ]}
          >
            {cardInner}
          </Animated.View>
        </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.58)',
  },
  overlayDesktop: {
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  overlayMobile: {
    justifyContent: 'flex-end',
    alignItems: 'center',
  },
  baseCard: {
    width: '100%',
    overflow: 'hidden',
  },
  desktopDialog: {
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 8 },
    shadowRadius: 16,
    elevation: 8,
  },
  mobileSheet: {
    maxWidth: 540,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  grabberRow: {
    alignItems: 'center',
    paddingTop: 10,
    paddingBottom: 2,
  },
  grabber: {
    width: 38,
    height: 4,
    borderRadius: 2,
  },
});
