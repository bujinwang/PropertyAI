import React, { ReactNode } from 'react';
import { View, Text, StyleSheet, StyleProp, ViewStyle, TextStyle } from 'react-native';
import { COLORS, SPACING, FONTS } from '@/constants/theme';
import { shadows } from '@/utils/shadows';

interface CardProps {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}

interface CardTitleProps {
  title: string;
  subtitle?: string;
  /**
   * Optional trailing content rendered on the right-hand side of the title row.
   * Callers that previously passed a `right` render-prop (react-native-paper
   * API) can pass the element directly.
   */
  right?: ReactNode;
  style?: StyleProp<ViewStyle>;
  titleStyle?: StyleProp<TextStyle>;
  subtitleStyle?: StyleProp<TextStyle>;
}

interface CardContentProps {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}

interface CardActionsProps {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}

const CardTitle: React.FC<CardTitleProps> = ({
  title,
  subtitle,
  right,
  style,
  titleStyle,
  subtitleStyle,
}) => {
  const text = (
    <>
      <Text style={[styles.cardTitle, titleStyle]}>{title}</Text>
      {subtitle && <Text style={[styles.cardSubtitle, subtitleStyle]}>{subtitle}</Text>}
    </>
  );

  return (
    <View
      style={[
        styles.cardTitleContainer,
        right ? styles.cardTitleContainerRow : undefined,
        style,
      ]}
    >
      {right ? <View style={styles.cardTitleText}>{text}</View> : text}
      {right}
    </View>
  );
};

const CardContent: React.FC<CardContentProps> = ({ children, style }) => (
  <View style={[styles.cardContent, style]}>{children}</View>
);

const CardActions: React.FC<CardActionsProps> = ({ children, style }) => (
  <View style={[styles.cardActions, style]}>{children}</View>
);

const Card: React.FC<CardProps> & {
  Title: typeof CardTitle;
  Content: typeof CardContent;
  Actions: typeof CardActions;
} = ({ children, style }) => {
  return <View style={[styles.card, style]}>{children}</View>;
};

Card.Title = CardTitle;
Card.Content = CardContent;
Card.Actions = CardActions;

export { Card };

const styles = StyleSheet.create({
  card: {
    backgroundColor: COLORS.background,
    borderRadius: 12,
    ...shadows.card,
    padding: SPACING.lg,
    marginVertical: SPACING.md,
  },
  cardTitleContainer: {
    marginBottom: SPACING.md,
  },
  cardTitleContainerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
  },
  cardTitleText: {
    flex: 1,
  },
  cardTitle: {
    fontSize: FONTS.sizes.lg,
    fontWeight: FONTS.weights.bold as '700',
    color: COLORS.text.primary,
  },
  cardSubtitle: {
    fontSize: FONTS.sizes.sm,
    color: COLORS.text.muted,
    marginTop: SPACING.xs,
  },
  cardContent: {
    marginBottom: SPACING.md,
  },
  cardActions: {
    flexDirection: 'row',
    justifyContent: 'flex-start',
    alignItems: 'center',
    flexWrap: 'wrap',
    marginTop: SPACING.sm,
    gap: SPACING.md,
  },
}); 