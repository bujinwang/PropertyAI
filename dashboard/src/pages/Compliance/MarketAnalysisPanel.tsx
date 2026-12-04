import React, { useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  Paper,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material';
import {
  Insights as InsightsIcon,
  Refresh as RefreshIcon,
} from '@mui/icons-material';
import {
  analyzeMarket,
  computeRentDelta,
  describeMarket,
  pickHeadline,
  type MarketAnalysis,
  type MarketAnalysisResult,
  type MarketAnalysisSubject,
  type RentStat,
} from '../../services/marketAnalysisService';
import { getErrorMessage, type ToastSeverity } from './utils';

interface MarketAnalysisPanelProps {
  rentalId: string;
  showToast: (message: string, severity?: ToastSeverity) => void;
}

const usd = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
});

const usdPrecise = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const formatUsd = (value: number | null | undefined): string =>
  typeof value === 'number' && Number.isFinite(value) ? usd.format(value) : '\u2014';

const formatUsdPrecise = (value: number | null | undefined): string =>
  typeof value === 'number' && Number.isFinite(value) ? usdPrecise.format(value) : '\u2014';

const formatCount = (value: number | null | undefined): string =>
  typeof value === 'number' && Number.isFinite(value) ? String(Math.round(value)) : '\u2014';

const formatDimension = (
  value: number | null | undefined,
  unit: string
): string | null =>
  typeof value === 'number' && Number.isFinite(value)
    ? String(value) + ' ' + unit
    : null;

const subjectHeadline = (subject: MarketAnalysisSubject): string => {
  const parts = [
    formatDimension(subject.bedrooms, 'bd'),
    formatDimension(subject.bathrooms, 'ba'),
    formatDimension(subject.size, 'sq ft'),
    typeof subject.rent === 'number' && Number.isFinite(subject.rent)
      ? formatUsd(subject.rent) + '/mo'
      : 'rent not set',
  ].filter((part): part is string => part !== null);
  return parts.join(' \u00b7 ');
};

const plural = (count: number, one: string, many: string): string =>
  count + ' ' + (count === 1 ? one : many);

const StatRow: React.FC<{ label: string; stat: RentStat | null }> = ({ label, stat }) => {
  if (!stat) return null;
  return (
    <TableRow hover>
      <TableCell>{label}</TableCell>
      <TableCell align="right">{formatCount(stat.sampleSize)}</TableCell>
      <TableCell align="right">{formatUsd(stat.median)}</TableCell>
      <TableCell align="right">{formatUsd(stat.p25)}</TableCell>
      <TableCell align="right">{formatUsd(stat.p75)}</TableCell>
      <TableCell align="right">
        {formatUsd(stat.min)} &ndash; {formatUsd(stat.max)}
      </TableCell>
    </TableRow>
  );
};

const RentComparison: React.FC<{ analysis: MarketAnalysis }> = ({ analysis }) => {
  const headline = pickHeadline(analysis);
  if (!headline) return null;

  const delta = computeRentDelta(analysis.subject.rent, headline.stat.median);
  const sample = formatCount(headline.stat.sampleSize);

  return (
    <Paper variant="outlined" sx={{ p: 2, mb: 3 }}>
      <Typography variant="subtitle1" gutterBottom>
        Rent comparison
      </Typography>

      {delta ? (
        <Typography variant="body1">
          {delta.direction === 'at'
            ? 'Current rent is at the ' +
              headline.label +
              ' of ' +
              formatUsd(headline.stat.median) +
              '.'
            : 'Current rent is ' +
              formatUsd(Math.abs(delta.absolute)) +
              ' (' +
              Math.abs(delta.percent).toFixed(1) +
              '%) ' +
              delta.direction +
              ' the ' +
              headline.label +
              ' of ' +
              formatUsd(headline.stat.median) +
              '.'}
        </Typography>
      ) : (
        <Typography variant="body2" color="text.secondary">
          Set a current rent on this rental, or wait for a comparable sample, to see the gap to
          the median.
        </Typography>
      )}

      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
        {headline.basis === 'ACHIEVED'
          ? 'No comparable asking rents were available, so the headline is signed leases (' +
            sample +
            ').'
          : 'Median of ' +
            sample +
            ' comparable asking ' +
            (headline.stat.sampleSize === 1 ? 'rent' : 'rents') +
            '.'}
      </Typography>
    </Paper>
  );
};

const SummaryCard: React.FC<{ analysis: MarketAnalysis }> = ({ analysis }) => {
  const { summary } = analysis;
  const notes = Array.isArray(analysis.notes) ? analysis.notes : [];
  const modelWritten = summary.source === 'MODEL';

  return (
    <Card variant="outlined">
      <CardContent>
        <Stack direction="row" spacing={1.5} alignItems="center" flexWrap="wrap" sx={{ mb: 2 }}>
          <Chip
            size="small"
            label={modelWritten ? 'Model-written' : 'Computed summary'}
            color={modelWritten ? 'info' : 'default'}
            variant="outlined"
          />
          <Typography variant="body2" color="text.secondary">
            {modelWritten
              ? 'A language model wrote this text from the figures below.'
              : 'This summary was assembled directly from the figures below.'}
          </Typography>
        </Stack>

        {!summary.grounding.passed && (
          <Alert severity="warning" sx={{ mb: 2 }}>
            The summary did not pass its grounding check. Use the table figures, not the text,
            for pricing decisions.
          </Alert>
        )}

        <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>
          {summary.text}
        </Typography>

        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 2 }}>
          These figures come from this operator&apos;s own listings and signed leases, not from an
          external market feed.
        </Typography>

        {notes.length > 0 && (
          <Box sx={{ mt: 2 }}>
            <Typography variant="subtitle2">Notes</Typography>
            <Box component="ul" sx={{ mt: 1, mb: 0, pl: 2 }}>
              {notes.map((note, index) => (
                <Box component="li" key={'market-note-' + index}>
                  <Typography variant="body2" color="text.secondary">
                    {note}
                  </Typography>
                </Box>
              ))}
            </Box>
          </Box>
        )}
      </CardContent>
    </Card>
  );
};

const SuccessView: React.FC<{ analysis: MarketAnalysis }> = ({ analysis }) => {
  const market = describeMarket(analysis.filters);
  const hasStats = Boolean(analysis.asking || analysis.achieved);

  return (
    <Box>
      <Card variant="outlined" sx={{ mb: 3 }}>
        <CardContent>
          <Typography variant="subtitle1" gutterBottom>
            Subject rental
          </Typography>
          <Typography variant="body1">{subjectHeadline(analysis.subject)}</Typography>
          {market && (
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
              Comparable set: {market}
            </Typography>
          )}
        </CardContent>
      </Card>

      <Typography variant="subtitle1" gutterBottom>
        Comparable rentals
      </Typography>

      {hasStats ? (
        <TableContainer component={Paper} variant="outlined" sx={{ mb: 1 }}>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Series</TableCell>
                <TableCell align="right">Sample size</TableCell>
                <TableCell align="right">Median</TableCell>
                <TableCell align="right">P25</TableCell>
                <TableCell align="right">P75</TableCell>
                <TableCell align="right">Range</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              <StatRow label="Asking rents" stat={analysis.asking} />
              <StatRow label="Signed leases" stat={analysis.achieved} />
            </TableBody>
          </Table>
        </TableContainer>
      ) : (
        <Paper variant="outlined" sx={{ p: 3, mb: 1, textAlign: 'center' }}>
          <Typography variant="body2" color="text.secondary">
            No comparable statistics were returned for this market.
          </Typography>
        </Paper>
      )}

      {analysis.rentPerSqft && (
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 3 }}>
          Median asking rent per square foot: {formatUsdPrecise(analysis.rentPerSqft.median)}{' '}
          across {plural(analysis.rentPerSqft.sampleSize, 'comparable', 'comparables')}.
        </Typography>
      )}

      <RentComparison analysis={analysis} />

      <SummaryCard analysis={analysis} />
    </Box>
  );
};

const InsufficientView: React.FC<{
  result: Extract<MarketAnalysisResult, { outcome: 'insufficient' }>;
}> = ({ result }) => {
  const market = describeMarket(result.filters);

  return (
    <Paper variant="outlined" sx={{ p: 3 }}>
      <Typography variant="subtitle1" gutterBottom>
        Not enough comparable rentals in this market yet
      </Typography>
      <Typography variant="body2" color="text.secondary">
        {formatCount(result.sampleSize)} found, {formatCount(result.minimum)} required. We will
        not estimate from a sample this small.
      </Typography>
      {market && (
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 2 }}>
          Comparable set: {market}
        </Typography>
      )}
      <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
        A market estimate appears once enough of your own listings and signed leases fall inside
        the comparable set.
      </Typography>
    </Paper>
  );
};

const MarketAnalysisPanel: React.FC<MarketAnalysisPanelProps> = ({ rentalId, showToast }) => {
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<MarketAnalysisResult | null>(null);

  const handleAnalyze = async () => {
    if (running || !rentalId) return;

    setRunning(true);
    try {
      const next = await analyzeMarket(rentalId);
      setResult(next);

      if (next.outcome === 'success') {
        showToast('Market analysis ready.', 'success');
      } else if (next.outcome === 'insufficient') {
        // A 409 is a designed answer, not a failure: keep it informational and
        // let the inline panel do the explaining.
        showToast('Not enough comparable rentals to analyze yet.', 'info');
      } else {
        showToast(next.message, next.outcome === 'unavailable' ? 'warning' : 'error');
      }
    } catch (error) {
      // analyzeMarket maps HTTP responses to outcomes; this only guards a truly
      // unexpected client-side failure.
      showToast(getErrorMessage(error, 'Failed to run market analysis'), 'error');
    } finally {
      setRunning(false);
    }
  };

  const buttonLabel = running
    ? 'Analyzing...'
    : result
      ? 'Refresh analysis'
      : 'Run market analysis';

  return (
    <Box>
      <Stack
        direction={{ xs: 'column', sm: 'row' }}
        spacing={2}
        alignItems={{ xs: 'stretch', sm: 'center' }}
        justifyContent="space-between"
        sx={{ mb: 2 }}
      >
        <Box>
          <Typography variant="h6">Market analysis</Typography>
          <Typography variant="body2" color="text.secondary">
            Estimate a market rent for this rental from comparable units you already manage.
          </Typography>
        </Box>
        <Button
          variant="contained"
          startIcon={result ? <RefreshIcon /> : <InsightsIcon />}
          onClick={handleAnalyze}
          disabled={running || !rentalId}
        >
          {buttonLabel}
        </Button>
      </Stack>

      {running && (
        <Box display="flex" alignItems="center" gap={1} py={3} role="status">
          <CircularProgress size={22} />
          <Typography>Analyzing comparable rentals...</Typography>
        </Box>
      )}

      {!running && !result && (
        <Paper variant="outlined" sx={{ p: 3, textAlign: 'center' }}>
          <Typography variant="body2" color="text.secondary">
            Run a market analysis to compare this rental with your own comparable listings and
            signed leases.
          </Typography>
        </Paper>
      )}

      {!running && result?.outcome === 'success' && <SuccessView analysis={result.data} />}

      {!running && result?.outcome === 'insufficient' && <InsufficientView result={result} />}

      {!running &&
        result &&
        result.outcome !== 'success' &&
        result.outcome !== 'insufficient' && (
          <Alert severity={result.outcome === 'unavailable' ? 'warning' : 'error'}>
            {result.message}
          </Alert>
        )}
    </Box>
  );
};

export default MarketAnalysisPanel;
