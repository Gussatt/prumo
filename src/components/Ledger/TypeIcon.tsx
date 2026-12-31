import React from 'react';
import { View } from 'react-native';
import { useAppTheme } from '../../styles/theme';
import { AppIcon, AppIconName } from '../AppIcon';

export type TransactionType = 'income' | 'expense' | 'daily' | 'savings' | 'credit';

export interface TypeIconProps {
  type: TransactionType;
  size?: number;
  muted?: boolean;
  isVirtual?: boolean;
}

export const TypeIcon = ({ type, size = 18, muted = false, isVirtual = false }: TypeIconProps) => {
  const { colors } = useAppTheme();

  if (isVirtual && type === 'daily') {
    return <AppIcon name="previsao_diario" size={size} />;
  }

  let iconName: AppIconName | null = null;

  switch (type) {
    case 'income': iconName = 'entradas'; break;
    case 'expense': iconName = 'saidas'; break;
    case 'daily': iconName = 'diario'; break;
    case 'savings': iconName = 'economia'; break;
    case 'credit': iconName = 'cartao'; break;
  }

  if (!iconName) {
    return <View style={{ width: size, height: size, backgroundColor: colors.textSecondary }} />;
  }

  return <AppIcon name={iconName} size={size} muted={muted} />;
};
