import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Camera, ClipboardPaste, ImagePlus } from 'lucide-react-native';
import { useLanguage } from '../../context/LanguageContext';
import { useAppTheme } from '../../styles/theme';
import {
  ALLOWED_RECEIPT_MIME_TYPES,
  extractReceiptFromImage,
  MAX_RECEIPT_IMAGE_BYTES,
  type ReceiptVisionErrorCode,
  type ReceiptVisionSuccess,
} from '../../services/receiptVision';
import { compositeHex, ensureBadgeTextTone, hexToRgba } from '../../utils/color';
import { toDateKey } from '../../utils/dateKey';
import type { TelegramTransactionType } from '../../utils/telegramReceipt';

export interface ReceiptImageUploadButtonProps {
  defaultType?: TelegramTransactionType;
  tags?: { name: string }[];
  creditCards?: { name: string }[];
  caption?: string;
  disabled?: boolean;
  compact?: boolean;
  enableGlobalWebPaste?: boolean;
  onExtracted: (result: ReceiptVisionSuccess) => void;
  onError?: (code: ReceiptVisionErrorCode, message: string) => void;
}

const ALLOWED_MIME_SET = new Set<string>(ALLOWED_RECEIPT_MIME_TYPES);

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Invalid reader result'));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error('Read failed'));
    reader.readAsDataURL(blob);
  });
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!target || typeof HTMLElement === 'undefined') return false;
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  return tag === 'input' || tag === 'textarea' || target.isContentEditable;
}

export const ReceiptImageUploadButton: React.FC<ReceiptImageUploadButtonProps> = ({
  defaultType = 'daily',
  tags = [],
  creditCards = [],
  caption,
  disabled = false,
  compact = false,
  enableGlobalWebPaste = false,
  onExtracted,
  onError,
}) => {
  const { colors, isDark } = useAppTheme();
  const { t } = useLanguage();
  const [extracting, setExtracting] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const busyRef = useRef(false);

  const errorMessageForCode = useCallback(
    (code: ReceiptVisionErrorCode, fallback?: string): string => {
      switch (code) {
        case 'auth_required':
          return t('import_vis_err_auth_required');
        case 'invalid_endpoint':
          return t('import_vis_err_invalid_endpoint');
        case 'invalid_type':
          return t('import_vis_err_invalid_type');
        case 'invalid_image':
          return t('import_vis_err_invalid_image');
        case 'too_large':
          return t('import_vis_err_too_large');
        case 'offline':
          return t('import_vis_err_offline');
        case 'timeout':
          return t('import_vis_err_timeout');
        case 'not_configured':
          return t('import_vis_err_not_configured');
        case 'provider_error':
          return t('import_vis_err_provider_error');
        case 'empty_result':
          return fallback?.trim() || t('import_vis_err_empty_result');
      }
    },
    [t],
  );

  const processBlob = useCallback(
    async (blob: Blob) => {
      if (busyRef.current || disabled) return;
      const rawMime = (blob.type || '').trim().toLowerCase();
      const normalizedMime = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;

      if (!ALLOWED_MIME_SET.has(normalizedMime)) {
        const msg = errorMessageForCode('invalid_type');
        setStatusError(msg);
        onError?.('invalid_type', msg);
        return;
      }

      if (blob.size <= 0) {
        const msg = errorMessageForCode('invalid_image');
        setStatusError(msg);
        onError?.('invalid_image', msg);
        return;
      }

      if (blob.size > MAX_RECEIPT_IMAGE_BYTES) {
        const msg = errorMessageForCode('too_large');
        setStatusError(msg);
        onError?.('too_large', msg);
        return;
      }

      busyRef.current = true;
      setExtracting(true);
      setStatusError(null);
      try {
        const dataUrl = await readBlobAsDataUrl(blob);
        const result = await extractReceiptFromImage({
          imageBase64: dataUrl,
          mimeType: normalizedMime,
          caption,
          defaultType,
          todayYmd: toDateKey(new Date()),
          tags,
          creditCards,
        });

        if (result.ok) {
          onExtracted(result);
        } else {
          const msg = errorMessageForCode(
            result.errorCode,
            result.errorCode === 'empty_result' ? result.message : undefined,
          );
          setStatusError(msg);
          onError?.(result.errorCode, msg);
        }
      } catch {
        const msg = errorMessageForCode('invalid_image');
        setStatusError(msg);
        onError?.('invalid_image', msg);
      } finally {
        busyRef.current = false;
        setExtracting(false);
      }
    },
    [caption, creditCards, defaultType, disabled, errorMessageForCode, onError, onExtracted, tags],
  );

  const handleChooseImage = useCallback(() => {
    if (disabled || extracting) return;

    if (Platform.OS !== 'web' || typeof document === 'undefined') {
      const msg = t('import_vis_native_unsupported');
      setStatusError(msg);
      onError?.('invalid_image', msg);
      return;
    }

    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/jpeg,image/png,image/webp';
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return;
      void processBlob(file);
    };
    input.click();
  }, [disabled, extracting, onError, processBlob, t]);

  const handlePasteFromClipboard = useCallback(async () => {
    if (disabled || extracting || Platform.OS !== 'web') return;
    if (
      typeof navigator === 'undefined' ||
      !navigator.clipboard ||
      typeof navigator.clipboard.read !== 'function'
    ) {
      setStatusError(t('import_vis_clipboard_unsupported'));
      return;
    }

    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const matchedType = item.types.find((type) =>
          ALLOWED_MIME_SET.has(type.trim().toLowerCase() === 'image/jpg' ? 'image/jpeg' : type.trim().toLowerCase()),
        );
        if (matchedType) {
          const blob = await item.getType(matchedType);
          await processBlob(blob);
          return;
        }
      }
      setStatusError(t('import_vis_clipboard_empty'));
    } catch {
      setStatusError(t('import_vis_clipboard_unsupported'));
    }
  }, [disabled, extracting, processBlob, t]);

  useEffect(() => {
    if (!enableGlobalWebPaste || Platform.OS !== 'web' || typeof window === 'undefined') {
      return;
    }

    const handlePasteEvent = (event: ClipboardEvent) => {
      if (disabled || busyRef.current) return;
      const items = event.clipboardData?.items;
      if (!items || items.length === 0) return;

      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            if (!isEditableElement(event.target)) {
              event.preventDefault();
            }
            void processBlob(file);
            return;
          }
        }
      }
    };

    window.addEventListener('paste', handlePasteEvent);
    return () => {
      window.removeEventListener('paste', handlePasteEvent);
    };
  }, [disabled, enableGlobalWebPaste, processBlob]);

  const dangerColor = isDark ? colors.redDark : colors.red;
  const errorTextColor = ensureBadgeTextTone(
    dangerColor,
    compositeHex(dangerColor, colors.bg, 0.08),
    isDark,
  );

  if (compact) {
    return (
      <View style={styles.compactWrap}>
        <Pressable
          onPress={handleChooseImage}
          disabled={disabled || extracting}
          accessibilityRole="button"
          accessibilityLabel={t('import_vis_a11y_upload')}
          style={({ pressed }) => [
            styles.compactBtn,
            {
              backgroundColor: colors.surface,
              borderColor: colors.border,
              opacity: disabled || extracting ? 0.6 : pressed ? 0.8 : 1,
            },
          ]}
        >
          {extracting ? (
            <ActivityIndicator size="small" color={colors.brandText} />
          ) : (
            <Camera size={16} color={colors.textPrimary} />
          )}
          <Text style={[styles.compactBtnText, { color: colors.textPrimary }]}>
            {extracting ? t('import_vis_extracting') : t('import_vis_pick_btn_compact')}
          </Text>
        </Pressable>
        {statusError && (
          <Text style={[styles.errorText, { color: errorTextColor }]} accessibilityLiveRegion="polite">
            {statusError}
          </Text>
        )}
      </View>
    );
  }

  return (
    <View style={styles.wrap}>
      <View style={styles.btnRow}>
        <Pressable
          onPress={handleChooseImage}
          disabled={disabled || extracting}
          accessibilityRole="button"
          accessibilityLabel={t('import_vis_a11y_upload')}
          style={({ pressed }) => [
            styles.primaryBtn,
            {
              backgroundColor: colors.bg,
              borderColor: colors.border,
              opacity: disabled || extracting ? 0.6 : pressed ? 0.8 : 1,
            },
          ]}
        >
          {extracting ? (
            <ActivityIndicator size="small" color={colors.brandText} />
          ) : (
            <ImagePlus size={18} color={colors.textPrimary} />
          )}
          <Text style={[styles.primaryBtnText, { color: colors.textPrimary }]}>
            {extracting ? t('import_vis_extracting') : t('import_vis_pick_btn')}
          </Text>
        </Pressable>

        {Platform.OS === 'web' && (
          <Pressable
            onPress={() => void handlePasteFromClipboard()}
            disabled={disabled || extracting}
            accessibilityRole="button"
            accessibilityLabel={t('import_vis_a11y_paste')}
            style={({ pressed }) => [
              styles.pasteBtn,
              {
                backgroundColor: colors.bg,
                borderColor: colors.border,
                opacity: disabled || extracting ? 0.6 : pressed ? 0.8 : 1,
              },
            ]}
          >
            <ClipboardPaste size={17} color={colors.textSecondary} />
            <Text style={[styles.pasteBtnText, { color: colors.textPrimary }]}>
              {t('import_vis_paste_btn')}
            </Text>
          </Pressable>
        )}
      </View>

      {Platform.OS === 'web' && (
        <Text style={[styles.hintText, { color: colors.textMuted }]}>
          {t('import_vis_drop_hint')}
        </Text>
      )}

      {statusError && (
        <View
          style={[
            styles.errorBox,
            { backgroundColor: hexToRgba(dangerColor, 0.08) },
          ]}
          accessibilityLiveRegion="polite"
        >
          <Text style={[styles.errorText, { color: errorTextColor }]}>{statusError}</Text>
        </View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  wrap: {
    gap: 8,
  },
  compactWrap: {
    gap: 6,
    flexShrink: 1,
    maxWidth: '100%',
  },
  btnRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  primaryBtn: {
    flexGrow: 1,
    flexBasis: 190,
    minHeight: 44,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  primaryBtnText: {
    fontSize: 13,
    fontWeight: '700',
  },
  pasteBtn: {
    flexGrow: 0,
    minHeight: 44,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  pasteBtnText: {
    fontSize: 13,
    fontWeight: '600',
  },
  compactBtn: {
    minHeight: 44,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    alignSelf: 'flex-start',
  },
  compactBtnText: {
    fontSize: 13,
    fontWeight: '600',
  },
  hintText: {
    fontSize: 11,
    lineHeight: 16,
  },
  errorBox: {
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  errorText: {
    fontSize: 12,
    lineHeight: 17,
  },
});
