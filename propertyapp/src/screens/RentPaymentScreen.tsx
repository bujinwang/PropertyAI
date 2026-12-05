import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  AppStateStatus,
  Linking,
  RefreshControl,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { COLORS, FONTS, SPACING } from '@/constants/theme';
import {
  RentCharge,
  RentLedger,
  RentPaymentNotConfiguredError,
  rentService,
} from '@/services/rentService';

type LoadMode = 'initial' | 'refresh' | 'silent';

const currencyFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
});

function formatCurrency(amount: number): string {
  return currencyFormatter.format(Number.isFinite(amount) ? amount : 0);
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function formatPeriod(period: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(period);
  if (!match) return period;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1));
  return date.toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function statusLabel(status: RentCharge['status']): string {
  switch (status) {
    case 'OPEN':
      return 'Open';
    case 'PARTIAL':
      return 'Partially paid';
    case 'PAID':
      return 'Paid';
    case 'WAIVED':
      return 'Waived';
    case 'VOID':
      return 'Void';
    default:
      return String(status);
  }
}

function badgeStatus(
  status: RentCharge['status']
): 'active' | 'pending' | 'inactive' {
  if (status === 'PAID') return 'active';
  if (status === 'OPEN' || status === 'PARTIAL') return 'pending';
  return 'inactive';
}

function isPayable(charge: RentCharge): boolean {
  return (
    charge.outstanding > 0 &&
    charge.status !== 'PAID' &&
    charge.status !== 'WAIVED' &&
    charge.status !== 'VOID'
  );
}

function messageFor(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return 'Something went wrong. Please try again.';
}

const PAYMENTS_UNAVAILABLE_NOTICE =
  'Online rent payment isn’t set up for this property yet. Please contact your property manager to arrange another way to pay.';

interface AmountProps {
  label: string;
  value: string;
  highlight?: boolean;
}

function Amount({ label, value, highlight = false }: AmountProps) {
  return (
    <View style={styles.amount}>
      <Text style={styles.amountLabel}>{label}</Text>
      <Text
        style={[styles.amountValue, highlight && styles.amountValueHighlight]}
        accessibilityLabel={`${label}: ${value}`}
      >
        {value}
      </Text>
    </View>
  );
}

export function RentPaymentScreen() {
  const [ledger, setLedger] = useState<RentLedger | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [payingChargeId, setPayingChargeId] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const requestRef = useRef(0);

  useEffect(() => {
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(async (mode: LoadMode = 'initial') => {
    const requestId = ++requestRef.current;
    if (mode === 'initial') setLoading(true);
    if (mode === 'refresh') setRefreshing(true);

    try {
      const data = await rentService.getMyRent();
      if (!mountedRef.current || requestId !== requestRef.current) return;
      setLedger(data);
      setError(null);
    } catch (err) {
      if (!mountedRef.current || requestId !== requestRef.current) return;
      setError(messageFor(err));
    } finally {
      if (mountedRef.current && requestId === requestRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    void load('initial');
  }, [load]);

  // Returning from the hosted checkout page (or any other app) should show the
  // current balance without the tenant having to pull to refresh.
  useEffect(() => {
    const subscription = AppState.addEventListener(
      'change',
      (nextState: AppStateStatus) => {
        if (nextState === 'active') void load('silent');
      }
    );
    return () => subscription.remove();
  }, [load]);

  const handlePay = useCallback(
    async (charge: RentCharge) => {
      if (payingChargeId) return;
      setPayingChargeId(charge.id);
      setNotice(null);
      try {
        const session = await rentService.createCheckout(charge.id);
        await Linking.openURL(session.url);
      } catch (err) {
        if (!mountedRef.current) return;
        setNotice(
          err instanceof RentPaymentNotConfiguredError
            ? PAYMENTS_UNAVAILABLE_NOTICE
            : messageFor(err)
        );
      } finally {
        if (mountedRef.current) setPayingChargeId(null);
      }
    },
    [payingChargeId]
  );

  if (loading && !ledger) {
    return (
      <SafeAreaView style={styles.container}>
        <View style={styles.stateContainer}>
          <ActivityIndicator size="large" color={COLORS.primary} />
          <Text style={styles.stateText}>Loading your rent charges…</Text>
        </View>
      </SafeAreaView>
    );
  }

  if (error && !ledger) {
    return (
      <SafeAreaView style={styles.container}>
        <View style={styles.stateContainer}>
          <Ionicons
            name="cloud-offline-outline"
            size={48}
            color={COLORS.text.muted}
          />
          <Text style={styles.stateTitle}>We couldn’t load your rent</Text>
          <Text style={styles.stateText}>{error}</Text>
          <Button
            title="Try again"
            onPress={() => void load('initial')}
            style={styles.retryButton}
          />
        </View>
      </SafeAreaView>
    );
  }

  const totals = ledger?.totals ?? {
    amountDue: 0,
    amountPaid: 0,
    outstanding: 0,
    count: 0,
  };
  const charges = ledger?.charges ?? [];

  const renderCharge = (charge: RentCharge) => {
    const paying = payingChargeId === charge.id;
    return (
      <Card key={charge.id} style={styles.chargeCard}>
        <View style={styles.chargeHeader}>
          <View style={styles.chargeHeading}>
            <Text style={styles.chargePeriod}>{formatPeriod(charge.period)}</Text>
            <Text style={styles.chargeProperty} numberOfLines={2}>
              {charge.rentalTitle}
              {charge.unitNumber ? ` • Unit ${charge.unitNumber}` : ''}
            </Text>
          </View>
          <StatusBadge
            status={badgeStatus(charge.status)}
            text={statusLabel(charge.status)}
          />
        </View>

        <Text style={styles.chargeDue}>Due {formatDate(charge.dueDate)}</Text>

        <View style={styles.amountRow}>
          <Amount label="Amount" value={formatCurrency(charge.amountDue)} />
          <Amount label="Paid" value={formatCurrency(charge.amountPaid)} />
          <Amount
            label="Outstanding"
            value={formatCurrency(charge.outstanding)}
            highlight={charge.outstanding > 0}
          />
        </View>

        {isPayable(charge) && (
          <Button
            title="Pay online"
            onPress={() => void handlePay(charge)}
            loading={paying}
            disabled={payingChargeId !== null && !paying}
            style={styles.payButton}
          />
        )}
      </Card>
    );
  };

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void load('refresh')}
            tintColor={COLORS.primary}
          />
        }
      >
        <View style={styles.header}>
          <Text style={styles.title} accessibilityRole="header">
            Rent
          </Text>
          <Text style={styles.subtitle}>
            Your charges, payments, and current balance.
          </Text>
        </View>

        {notice && (
          <View
            style={styles.notice}
            accessibilityLiveRegion="polite"
          >
            <Ionicons
              name="information-circle-outline"
              size={22}
              color={COLORS.primary}
            />
            <Text style={styles.noticeText}>{notice}</Text>
            <TouchableOpacity
              onPress={() => setNotice(null)}
              accessibilityRole="button"
              accessibilityLabel="Dismiss message"
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Ionicons name="close" size={20} color={COLORS.text.secondary} />
            </TouchableOpacity>
          </View>
        )}

        {error && ledger && (
          <View style={styles.errorBanner}>
            <Ionicons
              name="alert-circle-outline"
              size={22}
              color={COLORS.error}
            />
            <Text style={styles.errorBannerText}>{error}</Text>
            <TouchableOpacity
              onPress={() => void load('refresh')}
              accessibilityRole="button"
              accessibilityLabel="Retry loading rent charges"
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Text style={styles.errorBannerAction}>Retry</Text>
            </TouchableOpacity>
          </View>
        )}

        <Card style={styles.totalCard}>
          <Text style={styles.totalLabel}>Outstanding balance</Text>
          <Text
            style={styles.totalAmount}
            accessibilityLabel={`Outstanding balance ${formatCurrency(
              totals.outstanding
            )}`}
          >
            {formatCurrency(totals.outstanding)}
          </Text>
          <View style={styles.totalMetaRow}>
            <View style={styles.totalMeta}>
              <Text style={styles.metaLabel}>Charged</Text>
              <Text style={styles.metaValue}>
                {formatCurrency(totals.amountDue)}
              </Text>
            </View>
            <View style={styles.totalMeta}>
              <Text style={styles.metaLabel}>Paid</Text>
              <Text style={styles.metaValue}>
                {formatCurrency(totals.amountPaid)}
              </Text>
            </View>
            <View style={styles.totalMeta}>
              <Text style={styles.metaLabel}>Charges</Text>
              <Text style={styles.metaValue}>{totals.count}</Text>
            </View>
          </View>
          {totals.outstanding <= 0 && charges.length > 0 && (
            <Text style={styles.caughtUp}>You’re all caught up.</Text>
          )}
        </Card>

        <Text style={styles.sectionTitle}>Charges</Text>

        {charges.length === 0 ? (
          <Card style={styles.emptyCard}>
            <Ionicons
              name="receipt-outline"
              size={40}
              color={COLORS.text.muted}
            />
            <Text style={styles.emptyTitle}>No rent charges yet</Text>
            <Text style={styles.emptyText}>
              When your property manager posts a charge, it will appear here.
            </Text>
          </Card>
        ) : (
          charges.map(renderCharge)
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.card,
  },
  scrollContent: {
    padding: SPACING.md,
    paddingBottom: SPACING.xl,
  },
  stateContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: SPACING.lg,
  },
  stateTitle: {
    marginTop: SPACING.md,
    fontSize: FONTS.sizes.lg,
    fontWeight: FONTS.weights.semiBold as '600',
    color: COLORS.text.primary,
    textAlign: 'center',
  },
  stateText: {
    marginTop: SPACING.sm,
    fontSize: FONTS.sizes.md,
    color: COLORS.text.secondary,
    textAlign: 'center',
  },
  retryButton: {
    marginTop: SPACING.lg,
    minWidth: 140,
  },
  header: {
    marginBottom: SPACING.md,
  },
  title: {
    fontSize: FONTS.sizes.xxxl,
    fontWeight: FONTS.weights.bold as '700',
    color: COLORS.text.primary,
  },
  subtitle: {
    marginTop: SPACING.xs,
    fontSize: FONTS.sizes.md,
    color: COLORS.text.secondary,
  },
  notice: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: SPACING.sm,
    padding: SPACING.md,
    marginBottom: SPACING.md,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#B9DDFF',
    backgroundColor: '#EEF6FF',
  },
  noticeText: {
    flex: 1,
    fontSize: FONTS.sizes.sm,
    lineHeight: 20,
    color: COLORS.text.primary,
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    padding: SPACING.md,
    marginBottom: SPACING.md,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#FFD0CC',
    backgroundColor: '#FFF1F0',
  },
  errorBannerText: {
    flex: 1,
    fontSize: FONTS.sizes.sm,
    color: COLORS.text.primary,
  },
  errorBannerAction: {
    fontSize: FONTS.sizes.sm,
    fontWeight: FONTS.weights.semiBold as '600',
    color: COLORS.primary,
  },
  totalCard: {
    marginTop: 0,
    backgroundColor: COLORS.background,
  },
  totalLabel: {
    fontSize: FONTS.sizes.sm,
    fontWeight: FONTS.weights.medium as '500',
    color: COLORS.text.secondary,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  totalAmount: {
    marginTop: SPACING.xs,
    fontSize: FONTS.sizes.xxxl,
    fontWeight: FONTS.weights.bold as '700',
    color: COLORS.primary,
  },
  totalMetaRow: {
    flexDirection: 'row',
    marginTop: SPACING.md,
    paddingTop: SPACING.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: COLORS.border,
  },
  totalMeta: {
    flex: 1,
  },
  metaLabel: {
    fontSize: FONTS.sizes.xs,
    color: COLORS.text.muted,
  },
  metaValue: {
    marginTop: 2,
    fontSize: FONTS.sizes.md,
    fontWeight: FONTS.weights.medium as '500',
    color: COLORS.text.primary,
  },
  caughtUp: {
    marginTop: SPACING.md,
    fontSize: FONTS.sizes.sm,
    color: COLORS.success,
    fontWeight: FONTS.weights.medium as '500',
  },
  sectionTitle: {
    marginTop: SPACING.md,
    marginBottom: SPACING.xs,
    fontSize: FONTS.sizes.lg,
    fontWeight: FONTS.weights.bold as '700',
    color: COLORS.text.primary,
  },
  chargeCard: {
    marginVertical: SPACING.sm,
    backgroundColor: COLORS.background,
  },
  chargeHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: SPACING.sm,
  },
  chargeHeading: {
    flex: 1,
  },
  chargePeriod: {
    fontSize: FONTS.sizes.lg,
    fontWeight: FONTS.weights.semiBold as '600',
    color: COLORS.text.primary,
  },
  chargeProperty: {
    marginTop: 2,
    fontSize: FONTS.sizes.sm,
    color: COLORS.text.secondary,
  },
  chargeDue: {
    marginTop: SPACING.sm,
    fontSize: FONTS.sizes.sm,
    color: COLORS.text.secondary,
  },
  amountRow: {
    flexDirection: 'row',
    marginTop: SPACING.md,
    paddingTop: SPACING.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: COLORS.border,
  },
  amount: {
    flex: 1,
  },
  amountLabel: {
    fontSize: FONTS.sizes.xs,
    color: COLORS.text.muted,
  },
  amountValue: {
    marginTop: 2,
    fontSize: FONTS.sizes.md,
    fontWeight: FONTS.weights.medium as '500',
    color: COLORS.text.primary,
  },
  amountValueHighlight: {
    color: COLORS.error,
  },
  payButton: {
    marginTop: SPACING.md,
  },
  emptyCard: {
    alignItems: 'center',
    paddingVertical: SPACING.xl,
    backgroundColor: COLORS.background,
  },
  emptyTitle: {
    marginTop: SPACING.md,
    fontSize: FONTS.sizes.md,
    fontWeight: FONTS.weights.semiBold as '600',
    color: COLORS.text.primary,
  },
  emptyText: {
    marginTop: SPACING.xs,
    fontSize: FONTS.sizes.sm,
    color: COLORS.text.secondary,
    textAlign: 'center',
  },
});

export default RentPaymentScreen;
