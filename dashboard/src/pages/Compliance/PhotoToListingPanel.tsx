import React, { useEffect, useState } from 'react';
import { Alert, Box, Button, ButtonBase, Card, CardContent, Checkbox, Chip, CircularProgress, FormControlLabel, Paper, Stack, Typography } from '@mui/material';
import { AutoAwesome as AutoAwesomeIcon, BrokenImage as BrokenImageIcon } from '@mui/icons-material';
import { fetchStagingImage, listSources, type StagingSourceImage } from '../../services/stagingService';
import {
  analyzePhoto, applyFacts, listAnalyses,
  type PhotoAnalysis, type PhotoAnalysisResult, type PhotoObservation, type PhotoViolation,
} from '../../services/photoListingService';
import { formatDateTime, getErrorMessage, humanize, type ToastSeverity } from './utils';

interface PhotoToListingPanelProps { rentalId: string; showToast: (message: string, severity?: ToastSeverity) => void; }

type ChipColor = 'default' | 'error' | 'warning' | 'success' | 'info';
const STATUS_COLOR: Record<PhotoAnalysis['status'], ChipColor> = {
  PENDING: 'default', COMPLETED: 'success', BLOCKED: 'warning', FAILED: 'error',
};
const CATEGORY_COLOR: Record<PhotoObservation['category'], ChipColor> = {
  FEATURE: 'default', APPLIANCE: 'info', CONDITION: 'warning', LIGHTING: 'info', ROOM: 'default',
};
const severityColor = (severity: string): ChipColor =>
  severity.toUpperCase() === 'HIGH' ? 'error'
    : severity.toUpperCase() === 'MEDIUM' ? 'warning'
      : severity.toUpperCase() === 'LOW' ? 'info' : 'default';
const confidenceLabel = (value: number): string =>
  !Number.isFinite(value) || value <= 0 ? '—' : String(Math.round(value <= 1 ? value * 100 : value)) + '%';
const LoadingRow = ({ label }: { label: string }) => (
  <Box display="flex" alignItems="center" gap={1} py={2} role="status">
    <CircularProgress size={20} /><Typography variant="body2" color="text.secondary">{label}</Typography>
  </Box>
);

/** /uploads/* is behind the JWT guard, so fetch the bytes through the shared client. */
function useAuthedImage(url: string): { objectUrl: string | null; failed: boolean } {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let created: string | null = null;
    setObjectUrl(null);
    setFailed(false);
    fetchStagingImage(url)
      .then((blob) => {
        if (cancelled) return;
        created = URL.createObjectURL(blob);
        setObjectUrl(created);
      })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => {
      cancelled = true;
      if (created) URL.revokeObjectURL(created);
    };
  }, [url]);

  return { objectUrl, failed };
}

const PhotoThumb: React.FC<{
  source: StagingSourceImage; selected: boolean; disabled: boolean; onSelect: () => void;
}> = ({ source, selected, disabled, onSelect }) => {
  const { objectUrl, failed } = useAuthedImage(source.url);
  return (
    <ButtonBase
      onClick={onSelect} disabled={disabled} aria-pressed={selected}
      aria-label={selected ? 'Selected photo' : 'Analyze this photo'}
      sx={{ width: 148, display: 'block', textAlign: 'left', border: 2,
        borderColor: selected ? 'primary.main' : 'divider', borderRadius: 1,
        overflow: 'hidden', bgcolor: 'background.paper' }}
    >
      <Box sx={{ position: 'relative', height: 96, bgcolor: 'grey.100',
        display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        {objectUrl ? (
          <Box component="img" src={objectUrl} alt="Rental photo"
            sx={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
        ) : failed ? <BrokenImageIcon color="disabled" /> : <CircularProgress size={20} />}
        {source.isFeatured && (
          <Chip size="small" label="Featured" sx={{ position: 'absolute', top: 6, left: 6, height: 20 }} />
        )}
      </Box>
      <Box sx={{ px: 1, py: 0.75 }}>
        <Typography variant="caption" color={selected ? 'primary' : 'text.secondary'}>{selected ? 'Selected' : 'Use this photo'}</Typography>
      </Box>
    </ButtonBase>
  );
};

const ViolationList: React.FC<{ violations: PhotoViolation[] }> = ({ violations }) => (
  <Box component="ul" sx={{ mt: 1, mb: 0, pl: 2 }}>
    {violations.map((violation, index) => (
      <Box component="li" key={(violation.ruleId || violation.code || 'rule') + '-' + index} sx={{ mb: 1.5 }}>
        <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap">
          <Chip size="small" label={violation.severity} color={severityColor(violation.severity)} />
          <Typography variant="subtitle2">{violation.ruleId || violation.code || 'Fair-housing rule'}</Typography>
        </Stack>
        {violation.excerpt && <Typography variant="body2" sx={{ mt: 0.5 }}>&ldquo;{violation.excerpt}&rdquo;</Typography>}
        {violation.rationale && (
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
            {violation.rationale}
          </Typography>
        )}
      </Box>
    ))}
  </Box>
);

interface SuccessViewProps {
  analysis: PhotoAnalysis; checkedAmenities: string[]; checkedAppliances: string[]; applying: boolean;
  onToggleAmenity: (value: string) => void; onToggleAppliance: (value: string) => void; onApply: () => void;
}

const FactChecklist: React.FC<{
  title: string; values: string[]; checked: string[]; onToggle: (value: string) => void;
}> = ({ title, values, checked, onToggle }) => (
  <Box sx={{ flex: 1 }}>
    <Typography variant="subtitle2" sx={{ mb: 1 }}>{title}</Typography>
    {values.length === 0 ? (
      <Typography variant="body2" color="text.secondary">None proposed.</Typography>
    ) : values.map((value) => (
      <Box key={value} sx={{ display: 'block' }}>
        <FormControlLabel
          control={<Checkbox size="small" checked={checked.includes(value)} onChange={() => onToggle(value)} />}
          label={value}
        />
      </Box>
    ))}
  </Box>
);

const AppliedFacts = ({ title, values }: { title: string; values: string[] }) => (
  <Box sx={{ mt: 1.5 }}>
    <Typography variant="subtitle2">{title}</Typography>
    {values.length === 0 ? (
      <Typography variant="body2" color="text.secondary">None selected.</Typography>
    ) : (
      <Stack direction="row" spacing={1} flexWrap="wrap" sx={{ mt: 0.5 }}>
        {values.map((value) => <Chip key={value} size="small" label={value} />)}
      </Stack>
    )}
  </Box>
);

const SuccessView: React.FC<SuccessViewProps> = ({
  analysis, checkedAmenities, checkedAppliances, applying,
  onToggleAmenity, onToggleAppliance, onApply,
}) => {
  const applied = Boolean(analysis.appliedAt);
  const selectedCount = checkedAmenities.length + checkedAppliances.length;

  return (
    <Card variant="outlined">
      <CardContent>
        <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" sx={{ mb: 2 }}>
          <Chip size="small" variant="outlined" color="info"
            label={analysis.roomType ? humanize(analysis.roomType) : 'Room not classified'} />
          {analysis.condition && <Chip size="small" label={'Condition: ' + humanize(analysis.condition)} />}
          {analysis.lighting && <Chip size="small" label={'Lighting: ' + humanize(analysis.lighting)} />}
          <Chip size="small" label={analysis.status} color={STATUS_COLOR[analysis.status]} />
          {analysis.disclosureRequired && (
            <Chip size="small" variant="outlined" color="warning" label={analysis.disclosureLabel} />
          )}
        </Stack>

        <Typography variant="subtitle2">What the model observed</Typography>
        {analysis.observations.length === 0 ? (
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
            The model returned no observations for this photo.
          </Typography>
        ) : (
          <Box component="ul" sx={{ mt: 1, mb: 2, pl: 2 }}>
            {analysis.observations.map((observation, index) => (
              <Box component="li" key={observation.label + '-' + index} sx={{ mb: 0.75 }}>
                <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap">
                  <Typography variant="body2">{observation.label}</Typography>
                  <Chip size="small" variant="outlined" label={observation.category}
                    color={CATEGORY_COLOR[observation.category]} />
                  <Typography variant="caption" color="text.secondary">
                    {confidenceLabel(observation.confidence)} confidence
                  </Typography>
                </Stack>
              </Box>
            ))}
          </Box>
        )}

        {applied ? (
          <Paper variant="outlined" sx={{ p: 2, bgcolor: 'grey.50' }}>
            <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap">
              <Chip size="small" label="Applied" color="success" />
              <Typography variant="caption" color="text.secondary">{formatDateTime(analysis.appliedAt)}</Typography>
            </Stack>
            <AppliedFacts title="Amenities in the rental record" values={analysis.appliedAmenities} />
            <AppliedFacts title="Appliances in the rental record" values={analysis.appliedAppliances} />
          </Paper>
        ) : (
          <>
            <Stack direction={{ xs: 'column', md: 'row' }} spacing={3}>
              <FactChecklist title="Proposed amenities" values={analysis.proposedAmenities}
                checked={checkedAmenities} onToggle={onToggleAmenity} />
              <FactChecklist title="Proposed appliances" values={analysis.proposedAppliances}
                checked={checkedAppliances} onToggle={onToggleAppliance} />
            </Stack>
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 2 }}>
              Only the facts you check are written to the rental record. A person, not the model, decides.
            </Typography>
            <Stack direction="row" spacing={2} alignItems="center" flexWrap="wrap" sx={{ mt: 1.5 }}>
              <Button variant="contained" onClick={onApply} disabled={applying || selectedCount === 0}>
                {applying ? 'Applying...' : 'Apply selected facts'}
              </Button>
              <Typography variant="caption" color="text.secondary">
                {selectedCount === 0 ? 'Select at least one fact to apply.' : selectedCount + ' selected.'}
              </Typography>
            </Stack>
          </>
        )}
      </CardContent>
    </Card>
  );
};

const BlockedView: React.FC<{ result: Extract<PhotoAnalysisResult, { outcome: 'blocked' }> }> = ({ result }) => (
  <Paper variant="outlined" sx={{ p: 3 }}>
    <Stack direction="row" spacing={1.5} alignItems="center" flexWrap="wrap" sx={{ mb: 1 }}>
      <Chip size="small" color="warning" label="Photo not used" />
      <Typography variant="subtitle1">This photo cannot be used for listing facts</Typography>
    </Stack>
    <Typography variant="body2" color="text.secondary">{result.message}</Typography>
    <Alert severity="warning" sx={{ my: 2 }}>
      No facts were extracted from this photo and nothing was written to the rental record.
    </Alert>
    <Typography variant="subtitle2">What the fair-housing check flagged ({result.violations.length})</Typography>
    {result.violations.length === 0 ? (
      <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
        The server did not return violation details.
      </Typography>
    ) : <ViolationList violations={result.violations} />}
  </Paper>
);

const HistorySection: React.FC<{
  items: PhotoAnalysis[]; loading: boolean; error: string | null; onRetry: () => void;
}> = ({ items, loading, error, onRetry }) => (
  <Box>
    <Typography variant="h6" sx={{ mt: 3 }}>Recent analyses</Typography>
    {loading && <LoadingRow label="Loading analysis history..." />}
    {!loading && error && (
      <Alert severity="warning" action={<Button color="inherit" size="small" onClick={onRetry}>Retry</Button>}>{error}</Alert>
    )}
    {!loading && !error && items.length === 0 && (
      <Paper variant="outlined" sx={{ p: 2 }}><Typography variant="body2" color="text.secondary">No photo has been analyzed for this rental yet.</Typography></Paper>
    )}
    {!loading && !error && items.length > 0 && (
      <Paper variant="outlined" sx={{ px: 2, py: 1 }}>
        {items.map((item) => (
          <Box key={item.id} sx={{ py: 1.25, borderBottom: '1px solid', borderColor: 'divider',
            '&:last-of-type': { borderBottom: 0 } }}>
            <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap">
              <Chip size="small" label={item.status} color={STATUS_COLOR[item.status]} />
              <Typography variant="body2">Photo #{item.imageId}</Typography>
              <Typography variant="caption" color="text.secondary">{formatDateTime(item.createdAt)}</Typography>
              <Chip size="small" variant="outlined"
                label={item.roomType ? humanize(item.roomType) : 'Unclassified'} />
              {item.appliedAt ? (
                <Chip size="small" color="success" label={'Applied ' + formatDateTime(item.appliedAt)} />
              ) : (
                <Typography variant="caption" color="text.secondary">Not applied</Typography>
              )}
            </Stack>
          </Box>
        ))}
      </Paper>
    )}
  </Box>
);

const PhotoToListingPanel: React.FC<PhotoToListingPanelProps> = ({ rentalId, showToast }) => {
  const [sources, setSources] = useState<StagingSourceImage[]>([]);
  const [sourcesLoading, setSourcesLoading] = useState(false);
  const [sourcesError, setSourcesError] = useState<string | null>(null);
  const [sourcesToken, setSourcesToken] = useState(0);
  const [selectedImageId, setSelectedImageId] = useState<number | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [result, setResult] = useState<PhotoAnalysisResult | null>(null);
  const [checkedAmenities, setCheckedAmenities] = useState<string[]>([]);
  const [checkedAppliances, setCheckedAppliances] = useState<string[]>([]);
  const [applying, setApplying] = useState(false);
  const [history, setHistory] = useState<PhotoAnalysis[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyToken, setHistoryToken] = useState(0);

  useEffect(() => {
    if (!rentalId) { setSources([]); setSourcesError(null); setSelectedImageId(null); return undefined; }
    let cancelled = false;
    setSourcesLoading(true); setSourcesError(null); setSources([]); setSelectedImageId(null); setResult(null);
    listSources(rentalId)
      .then((response) => {
        if (cancelled) return;
        if (response.outcome !== 'success') { setSourcesError(response.message); return; }
        setSources(response.items);
        setSelectedImageId((response.items.find((item) => item.isFeatured) ?? response.items[0])?.id ?? null);
      })
      .catch((error: unknown) => {
        if (!cancelled) setSourcesError(getErrorMessage(error, 'Could not load photos for this rental.'));
      })
      .finally(() => { if (!cancelled) setSourcesLoading(false); });
    return () => { cancelled = true; };
  }, [rentalId, sourcesToken]);

  useEffect(() => {
    if (!rentalId) { setHistory([]); setHistoryError(null); return undefined; }
    let cancelled = false;
    setHistoryLoading(true); setHistoryError(null);
    listAnalyses(rentalId)
      .then((response) => {
        if (cancelled) return;
        if (response.outcome === 'success') setHistory(response.items);
        else setHistoryError(response.message);
      })
      .catch((error: unknown) => {
        if (!cancelled) setHistoryError(getErrorMessage(error, 'Could not load photo analysis history.'));
      })
      .finally(() => { if (!cancelled) setHistoryLoading(false); });
    return () => { cancelled = true; };
  }, [rentalId, historyToken]);

  useEffect(() => {
    if (result?.outcome === 'success' && !result.analysis.appliedAt) {
      setCheckedAmenities(result.analysis.proposedAmenities);
      setCheckedAppliances(result.analysis.proposedAppliances);
    } else {
      setCheckedAmenities([]); setCheckedAppliances([]);
    }
  }, [result]);

  const canAnalyze = Boolean(rentalId) && selectedImageId !== null && !analyzing && !sourcesLoading;
  const canApply = result?.outcome === 'success' && !result.analysis.appliedAt && !applying
    && checkedAmenities.length + checkedAppliances.length > 0;

  const handleAnalyze = async () => {
    if (!canAnalyze || selectedImageId === null) return;
    setAnalyzing(true);
    setResult(null);
    try {
      const response = await analyzePhoto(rentalId, selectedImageId);
      setResult(response);
      switch (response.outcome) {
        case 'success':
          showToast('Photo analyzed. Review the proposed facts before applying them.', 'success');
          setHistoryToken((value) => value + 1);
          break;
        case 'blocked':
          showToast('The photo was not used: the fair-housing check flagged it.', 'warning');
          break;
        case 'unconfigured':
          showToast('Photo fact extraction is not configured for this deployment.', 'info');
          break;
        case 'unavailable':
          showToast(response.message, 'warning');
          break;
        default:
          showToast(response.message, 'error');
      }
    } catch (error) {
      showToast(getErrorMessage(error, 'Failed to analyze this photo'), 'error');
    } finally {
      setAnalyzing(false);
    }
  };

  const handleApply = async () => {
    if (!canApply || result?.outcome !== 'success') return;
    const current = result;
    setApplying(true);
    try {
      const response = await applyFacts(rentalId, current.analysis.id, {
        amenities: checkedAmenities, appliances: checkedAppliances,
      });
      if (response.outcome === 'success') {
        setResult({ outcome: 'success', analysis: response.analysis, image: current.image });
        setHistoryToken((value) => value + 1);
        showToast('Selected facts applied to the rental record.', 'success');
      } else if (response.outcome === 'conflict' || response.outcome === 'invalid') {
        showToast(response.message, 'warning');
      } else {
        showToast(response.message, 'error');
      }
    } catch (error) {
      showToast(getErrorMessage(error, 'Failed to apply the selected facts'), 'error');
    } finally {
      setApplying(false);
    }
  };

  const toggle = (setter: React.Dispatch<React.SetStateAction<string[]>>) => (value: string) =>
    setter((current) => current.includes(value) ? current.filter((entry) => entry !== value) : [...current, value]);

  return (
    <Box>
      <Typography variant="h6">Photo facts</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        Extract proposed amenities and appliances from a real rental photo. The model only proposes;
        you decide which facts are written to the rental record.
      </Typography>

      <Card variant="outlined" sx={{ mb: 3 }}>
        <CardContent>
          <Typography variant="subtitle2" sx={{ mb: 1 }}>Choose a photo</Typography>
          {sourcesLoading && <LoadingRow label="Loading photos for this rental..." />}
          {!sourcesLoading && sourcesError && (
            <Alert severity="warning" action={<Button color="inherit" size="small" onClick={() => setSourcesToken((v) => v + 1)}>Retry</Button>}>{sourcesError}</Alert>
          )}
          {!sourcesLoading && !sourcesError && sources.length === 0 && (
            <Alert severity="info">No photos are attached to this rental yet. Upload a room photo to the rental first.</Alert>
          )}
          {!sourcesLoading && !sourcesError && sources.length > 0 && (
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.5 }}>
              {sources.map((source) => (
                <PhotoThumb key={source.id} source={source} selected={source.id === selectedImageId}
                  disabled={analyzing} onSelect={() => setSelectedImageId(source.id)} />
              ))}
            </Box>
          )}
          <Stack direction="row" spacing={2} alignItems="center" flexWrap="wrap" sx={{ mt: 2 }}>
            <Button variant="contained" startIcon={<AutoAwesomeIcon />} onClick={handleAnalyze} disabled={!canAnalyze}>
              {analyzing ? 'Analyzing...' : 'Analyze selected photo'}
            </Button>
            <Typography variant="caption" color="text.secondary">Analysis runs only when you press this button.</Typography>
          </Stack>
        </CardContent>
      </Card>

      {analyzing && <LoadingRow label="Reading the photo..." />}

      {!analyzing && result?.outcome === 'success' && (
        <SuccessView analysis={result.analysis} checkedAmenities={checkedAmenities}
          checkedAppliances={checkedAppliances} applying={applying}
          onToggleAmenity={toggle(setCheckedAmenities)} onToggleAppliance={toggle(setCheckedAppliances)}
          onApply={handleApply} />
      )}
      {!analyzing && result?.outcome === 'blocked' && <BlockedView result={result} />}
      {!analyzing && result?.outcome === 'unconfigured' && (
        <Paper variant="outlined" sx={{ p: 3 }}>
          <Typography variant="subtitle1">Photo fact extraction is not configured for this deployment.</Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>{result.message}</Typography>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>An administrator has to configure a vision provider before photos can be read.</Typography>
        </Paper>
      )}
      {!analyzing && result?.outcome === 'unavailable' && (
        <Alert severity="warning">
          <Typography variant="subtitle2">Photo fact extraction is unavailable right now.</Typography>
          <Typography variant="body2">{result.message}</Typography>
        </Alert>
      )}
      {!analyzing && result && (result.outcome === 'forbidden' || result.outcome === 'notFound'
        || result.outcome === 'invalid' || result.outcome === 'error') && (
        <Alert severity="error">{result.message}</Alert>
      )}

      <HistorySection items={history} loading={historyLoading} error={historyError}
        onRetry={() => setHistoryToken((value) => value + 1)} />
    </Box>
  );
};

export default PhotoToListingPanel;
