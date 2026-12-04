import React, { useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  FormControl,
  InputLabel,
  MenuItem,
  Paper,
  Select,
  Stack,
  Typography,
} from '@mui/material';
import {
  AutoAwesome as AutoAwesomeIcon,
  ContentCopy as ContentCopyIcon,
} from '@mui/icons-material';
import {
  countGroundedFacts,
  generateGroundedListing,
  type GroundedListing,
  type ListingGenerationResult,
  type ListingLength,
  type ListingTone,
  type ListingViolation,
} from '../../services/listingService';
import type { Rental } from '../../services/rentalService';
import { getErrorMessage, type ToastSeverity } from './utils';

interface GroundedListingPanelProps {
  rentalId: string;
  /** The already-loaded rental from the page, used only for the empty state. */
  rental?: Rental;
  showToast: (message: string, severity?: ToastSeverity) => void;
}

type ChipColor = 'default' | 'error' | 'warning' | 'success' | 'info';

const severityColor = (severity: string): ChipColor => {
  switch (severity.toUpperCase()) {
    case 'HIGH':
      return 'error';
    case 'MEDIUM':
      return 'warning';
    case 'LOW':
      return 'info';
    default:
      return 'default';
  }
};

/** Rental.amenities is a Json column: it may be an array or a keyed object. */
const amenityCount = (amenities: unknown): number => {
  if (Array.isArray(amenities)) {
    return amenities.filter((item) =>
      typeof item === 'string' ? item.trim() !== '' : item !== null && item !== undefined
    ).length;
  }
  if (amenities && typeof amenities === 'object') {
    return Object.values(amenities as Record<string, unknown>).filter(
      (value) => value !== null && value !== undefined && value !== '' && value !== false
    ).length;
  }
  return 0;
};

/**
 * Client-side guard for the empty state. A rental that only has the fields the
 * schema requires (address/rent/property type) has nothing worth describing;
 * the generator itself still reads the authoritative facts from Postgres.
 */
const hasListingFacts = (rental: Rental | undefined): boolean => {
  if (!rental) return false;
  return Boolean(
    (rental.bedrooms ?? 0) > 0 ||
      (rental.bathrooms ?? 0) > 0 ||
      (rental.size ?? 0) > 0 ||
      (rental.yearBuilt ?? 0) > 0 ||
      (rental.unitNumber ?? '').trim() !== '' ||
      (rental.floorNumber ?? null) !== null ||
      Boolean(rental.availableDate) ||
      (rental.leaseTerms ?? '').trim() !== '' ||
      (rental.description ?? '').trim() !== '' ||
      amenityCount(rental.amenities) > 0
  );
};

const ViolationList: React.FC<{ violations: ListingViolation[] }> = ({ violations }) => (
  <Box component="ul" sx={{ mt: 1, mb: 0, pl: 2 }}>
    {violations.map((violation, index) => (
      <Box
        component="li"
        key={(violation.code || 'violation') + '-' + index}
        sx={{ mb: 1.5 }}
      >
        <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap">
          <Chip size="small" label={violation.severity} color={severityColor(violation.severity)} />
          <Typography variant="subtitle2">{violation.code}</Typography>
        </Stack>
        {violation.excerpt && (
          <Typography variant="body2" sx={{ mt: 0.5 }}>
            &ldquo;{violation.excerpt}&rdquo;
          </Typography>
        )}
        {violation.rationale && (
          <Typography variant="caption" color="text.secondary">
            {violation.rationale}
          </Typography>
        )}
      </Box>
    ))}
  </Box>
);

const SuccessResult: React.FC<{
  listing: GroundedListing;
  onCopy: () => void;
}> = ({ listing, onCopy }) => {
  const factCount = countGroundedFacts(listing.facts);
  const attempts = listing.grounding.attempts;
  const scanFailed = listing.scan.status === 'FAILED';

  return (
    <Card variant="outlined">
      <CardContent>
        <Stack direction="row" spacing={1.5} alignItems="center" flexWrap="wrap" sx={{ mb: 2 }}>
          <Chip size="small" label="Grounded" color="success" />
          <Typography variant="body2" color="text.secondary">
            Grounded in {factCount} fact{factCount === 1 ? '' : 's'}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            &middot; {attempts} grounding attempt{attempts === 1 ? '' : 's'}
          </Typography>
          <Chip
            size="small"
            label={'Scan ' + listing.scan.status}
            color={scanFailed ? 'error' : 'success'}
            variant={scanFailed ? 'filled' : 'outlined'}
          />
        </Stack>

        <Paper
          variant="outlined"
          sx={{ p: 2, bgcolor: 'grey.50', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
        >
          <Typography variant="body2" component="div">
            {listing.text}
          </Typography>
        </Paper>

        <Stack direction="row" spacing={2} alignItems="center" sx={{ mt: 2 }}>
          <Button size="small" startIcon={<ContentCopyIcon />} onClick={onCopy}>
            Copy
          </Button>
          {listing.disclosureId && (
            <Typography variant="caption" color="text.secondary">
              AI disclosure: {listing.disclosureId}
            </Typography>
          )}
        </Stack>

        {listing.scan.issues.length > 0 && (
          <Box sx={{ mt: 2 }}>
            <Typography variant="subtitle2">
              Fair-housing scan issues ({listing.scan.issues.length})
            </Typography>
            <ViolationList violations={listing.scan.issues} />
          </Box>
        )}

        {listing.grounding.warnings.length > 0 && (
          <Box sx={{ mt: 2 }}>
            <Typography variant="subtitle2">Grounding warnings</Typography>
            <Box component="ul" sx={{ mt: 1, mb: 0, pl: 2 }}>
              {listing.grounding.warnings.map((warning, index) => (
                <Box component="li" key={'warning-' + index}>
                  <Typography variant="body2" color="text.secondary">
                    {warning}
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

const RejectedResult: React.FC<{
  result: Extract<ListingGenerationResult, { outcome: 'rejected' }>;
}> = ({ result }) => (
  <Box>
    <Alert severity="error" sx={{ mb: 2 }}>
      <Typography variant="subtitle2">
        {result.code === 'FAIR_HOUSING_VIOLATION'
          ? 'Fair-housing check failed'
          : 'Copy could not be grounded'}
      </Typography>
      <Typography variant="body2">{result.message}</Typography>
    </Alert>

    <Paper variant="outlined" sx={{ p: 2 }}>
      <Typography variant="body2" sx={{ mb: 1 }}>
        No copy was returned because the generated text did not match the property&apos;s facts or
        failed the fair-housing check.
      </Typography>
      <Typography variant="caption" color="text.secondary">
        {result.attempts} generation attempt{result.attempts === 1 ? '' : 's'} (one repair attempt is
        allowed).
      </Typography>

      <Typography variant="subtitle2" sx={{ mt: 2 }}>
        Violations ({result.violations.length})
      </Typography>
      {result.violations.length === 0 ? (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
          The server did not return violation details.
        </Typography>
      ) : (
        <ViolationList violations={result.violations} />
      )}
    </Paper>
  </Box>
);

const GroundedListingPanel: React.FC<GroundedListingPanelProps> = ({
  rentalId,
  rental,
  showToast,
}) => {
  const [tone, setTone] = useState<ListingTone>('PROFESSIONAL');
  const [length, setLength] = useState<ListingLength>('STANDARD');
  const [generating, setGenerating] = useState(false);
  const [result, setResult] = useState<ListingGenerationResult | null>(null);

  const factsAvailable = hasListingFacts(rental);

  const handleGenerate = async () => {
    if (generating || !rentalId || !factsAvailable) return;

    setGenerating(true);
    setResult(null);
    try {
      const response = await generateGroundedListing(rentalId, { tone, length });
      setResult(response);

      if (response.outcome === 'success') {
        showToast('Listing copy generated.', 'success');
      } else if (response.outcome === 'rejected') {
        showToast('Listing copy was withheld because it failed verification.', 'warning');
      } else {
        showToast(response.message, 'error');
      }
    } catch (error) {
      // The service maps HTTP failures to outcomes; this only guards a truly
      // unexpected client-side failure.
      showToast(getErrorMessage(error, 'Failed to generate listing copy'), 'error');
    } finally {
      setGenerating(false);
    }
  };

  const handleCopy = async () => {
    if (!result || result.outcome !== 'success') return;
    try {
      await navigator.clipboard.writeText(result.data.text);
      showToast('Listing copy copied to the clipboard.', 'success');
    } catch {
      showToast('Could not copy to the clipboard. Select the text and copy it manually.', 'error');
    }
  };

  return (
    <Box>
      <Typography variant="h6">Listing copy</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        Generate marketing copy grounded in this rental&apos;s saved facts. Every draft is checked
        for fair-housing issues before it is returned.
      </Typography>

      <Alert severity="info" sx={{ mb: 2 }}>
        AI-generated copy must be reviewed before publishing.
      </Alert>

      {!factsAvailable ? (
        <Paper variant="outlined" sx={{ p: 3, textAlign: 'center' }}>
          <Typography variant="subtitle1" gutterBottom>
            Not enough facts to generate from
          </Typography>
          <Typography variant="body2" color="text.secondary">
            Add bedrooms, bathrooms, size, amenities, lease terms, or a description to this rental
            before generating listing copy.
          </Typography>
        </Paper>
      ) : (
        <Box>
          <Card variant="outlined" sx={{ mb: 3 }}>
            <CardContent>
              <Stack
                direction={{ xs: 'column', sm: 'row' }}
                spacing={2}
                alignItems={{ xs: 'stretch', sm: 'flex-end' }}
                flexWrap="wrap"
              >
                <FormControl size="small" sx={{ minWidth: 180 }}>
                  <InputLabel id="listing-tone-label">Tone</InputLabel>
                  <Select
                    labelId="listing-tone-label"
                    label="Tone"
                    value={tone}
                    onChange={(event) => setTone(event.target.value as ListingTone)}
                    disabled={generating}
                  >
                    <MenuItem value="PROFESSIONAL">Professional</MenuItem>
                    <MenuItem value="WARM">Warm</MenuItem>
                    <MenuItem value="CONCISE">Concise</MenuItem>
                  </Select>
                </FormControl>

                <FormControl size="small" sx={{ minWidth: 180 }}>
                  <InputLabel id="listing-length-label">Length</InputLabel>
                  <Select
                    labelId="listing-length-label"
                    label="Length"
                    value={length}
                    onChange={(event) => setLength(event.target.value as ListingLength)}
                    disabled={generating}
                  >
                    <MenuItem value="SHORT">Short</MenuItem>
                    <MenuItem value="STANDARD">Standard</MenuItem>
                  </Select>
                </FormControl>

                <Button
                  variant="contained"
                  startIcon={<AutoAwesomeIcon />}
                  onClick={handleGenerate}
                  disabled={generating}
                >
                  {generating ? 'Generating...' : 'Generate'}
                </Button>
              </Stack>

              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 2 }}>
                Copy is generated from the rental record only. Facts sent in a request are ignored
                by the server.
              </Typography>
            </CardContent>
          </Card>

          {generating && (
            <Box display="flex" alignItems="center" gap={1} py={2} role="status">
              <CircularProgress size={22} />
              <Typography>Generating listing copy...</Typography>
            </Box>
          )}

          {!generating && result?.outcome === 'success' && (
            <SuccessResult listing={result.data} onCopy={handleCopy} />
          )}

          {!generating && result?.outcome === 'rejected' && <RejectedResult result={result} />}

          {!generating &&
            result &&
            result.outcome !== 'success' &&
            result.outcome !== 'rejected' && (
              <Alert severity="error">{result.message}</Alert>
            )}
        </Box>
      )}
    </Box>
  );
};

export default GroundedListingPanel;
