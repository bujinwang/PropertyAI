import React, { useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  ButtonBase,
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
  TextField,
  Typography,
} from '@mui/material';
import {
  AutoFixHigh as AutoFixHighIcon,
  BrokenImage as BrokenImageIcon,
} from '@mui/icons-material';
import {
  fetchStagingImage,
  listSources,
  requestStaging,
  type StagedImage,
  type StagingRequestResult,
  type StagingRoomType,
  type StagingSourceImage,
  type StagingStyle,
  type StagingViolation,
} from '../../services/stagingService';
import { getErrorMessage, type ToastSeverity } from './utils';

interface StagingPanelProps {
  rentalId: string;
  showToast?: (message: string, severity?: ToastSeverity) => void;
}

const ROOM_OPTIONS: ReadonlyArray<{ value: StagingRoomType; label: string }> = [
  { value: 'LIVING_ROOM', label: 'Living room' },
  { value: 'BEDROOM', label: 'Bedroom' },
  { value: 'KITCHEN', label: 'Kitchen' },
  { value: 'DINING_ROOM', label: 'Dining room' },
  { value: 'BATHROOM', label: 'Bathroom' },
  { value: 'HOME_OFFICE', label: 'Home office' },
  { value: 'OUTDOOR', label: 'Outdoor' },
];

const STYLE_OPTIONS: ReadonlyArray<{ value: StagingStyle; label: string }> = [
  { value: 'MODERN', label: 'Modern' },
  { value: 'SCANDINAVIAN', label: 'Scandinavian' },
  { value: 'TRADITIONAL', label: 'Traditional' },
  { value: 'INDUSTRIAL', label: 'Industrial' },
  { value: 'MINIMAL', label: 'Minimal' },
];

const roomLabel = (value: StagingRoomType): string =>
  ROOM_OPTIONS.find((option) => option.value === value)?.label ?? value;

const styleLabel = (value: StagingStyle): string =>
  STYLE_OPTIONS.find((option) => option.value === value)?.label ?? value;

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

/**
 * Fetch one guarded image and expose it as an object URL.
 *
 * /uploads/* is behind the JWT guard, so an <img src="/uploads/..."> would
 * render a 401 body. The bytes come through the shared axios client instead,
 * and the object URL is revoked when the source changes or the component
 * unmounts so blobs do not accumulate across rentals.
 */
function useObjectUrl(url: string | null): { objectUrl: string | null; failed: boolean } {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let created: string | null = null;
    setObjectUrl(null);
    setFailed(false);

    if (url) {
      fetchStagingImage(url)
        .then((blob) => {
          if (cancelled) return;
          created = URL.createObjectURL(blob);
          setObjectUrl(created);
        })
        .catch(() => {
          if (!cancelled) setFailed(true);
        });
    }

    return () => {
      cancelled = true;
      if (created) URL.revokeObjectURL(created);
    };
  }, [url]);

  return { objectUrl, failed };
}

const SourcePhoto: React.FC<{
  source: StagingSourceImage;
  selected: boolean;
  disabled: boolean;
  onSelect: () => void;
}> = ({ source, selected, disabled, onSelect }) => {
  const { objectUrl, failed } = useObjectUrl(source.url);

  return (
    <ButtonBase
      onClick={onSelect}
      disabled={disabled}
      aria-pressed={selected}
      aria-label={selected ? 'Selected source photo' : 'Use this source photo'}
      sx={{
        width: 148,
        display: 'block',
        textAlign: 'left',
        border: 2,
        borderColor: selected ? 'primary.main' : 'divider',
        borderRadius: 1,
        overflow: 'hidden',
        bgcolor: 'background.paper',
      }}
    >
      <Box
        sx={{
          position: 'relative',
          height: 96,
          bgcolor: 'grey.100',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {objectUrl ? (
          <Box
            component="img"
            src={objectUrl}
            alt="Rental photo"
            sx={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
          />
        ) : failed ? (
          <BrokenImageIcon color="disabled" />
        ) : (
          <CircularProgress size={20} />
        )}
        {source.isFeatured && (
          <Chip
            size="small"
            label="Featured"
            sx={{ position: 'absolute', top: 6, left: 6, height: 20 }}
          />
        )}
      </Box>
      <Box sx={{ px: 1, py: 0.75 }}>
        <Typography variant="caption" color={selected ? 'primary' : 'text.secondary'}>
          {selected ? 'Selected' : 'Use this photo'}
        </Typography>
      </Box>
    </ButtonBase>
  );
};

const ViolationList: React.FC<{ violations: StagingViolation[] }> = ({ violations }) => (
  <Box component="ul" sx={{ mt: 1, mb: 0, pl: 2 }}>
    {violations.map((violation, index) => (
      <Box component="li" key={(violation.ruleId || 'violation') + '-' + index} sx={{ mb: 1.5 }}>
        <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap">
          <Chip size="small" label={violation.severity} color={severityColor(violation.severity)} />
          <Typography variant="subtitle2">{violation.ruleId}</Typography>
        </Stack>
        {violation.excerpt && (
          <Typography variant="body2" sx={{ mt: 0.5 }}>
            &ldquo;{violation.excerpt}&rdquo;
          </Typography>
        )}
      </Box>
    ))}
  </Box>
);

const StagedImageView: React.FC<{ staging: StagedImage }> = ({ staging }) => {
  const { objectUrl, failed } = useObjectUrl(staging.outputUrl);

  return (
    <Box
      sx={{
        position: 'relative',
        width: '100%',
        maxWidth: 760,
        borderRadius: 1,
        overflow: 'hidden',
        bgcolor: 'grey.100',
      }}
    >
      {objectUrl ? (
        <Box
          component="img"
          src={objectUrl}
          alt={'Virtually staged ' + roomLabel(staging.roomType) + ', ' + styleLabel(staging.style) + ' style'}
          sx={{ display: 'block', width: '100%', height: 'auto' }}
        />
      ) : (
        <Box
          sx={{
            height: 260,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 1,
            px: 2,
            textAlign: 'center',
          }}
        >
          {failed ? (
            <>
              <BrokenImageIcon color="disabled" />
              <Typography variant="body2" color="text.secondary">
                The staged image could not be loaded. Stage the room again to retry.
              </Typography>
            </>
          ) : (
            <>
              <CircularProgress size={22} />
              <Typography variant="body2" color="text.secondary">
                Loading the staged image...
              </Typography>
            </>
          )}
        </Box>
      )}

      {/* Always over the image: the badge is the disclosure, not an annotation. */}
      <Box
        sx={{
          position: 'absolute',
          top: 12,
          left: 12,
          bgcolor: 'rgba(0, 0, 0, 0.72)',
          color: 'common.white',
          px: 1.25,
          py: 0.5,
          borderRadius: 1,
        }}
      >
        <Typography variant="caption" sx={{ fontWeight: 600, letterSpacing: 0.5 }}>
          Virtually staged
        </Typography>
      </Box>
    </Box>
  );
};

const SuccessView: React.FC<{ staging: StagedImage }> = ({ staging }) => (
  <Card variant="outlined">
    <CardContent>
      <Stack direction="row" spacing={1.5} alignItems="center" flexWrap="wrap" sx={{ mb: 2 }}>
        <Chip size="small" label="Virtually staged" color="info" />
        <Typography variant="body2" color="text.secondary">
          {roomLabel(staging.roomType)} &middot; {styleLabel(staging.style)}
        </Typography>
        {staging.disclosureRequired && (
          <Chip size="small" label="Disclosure required" color="warning" variant="outlined" />
        )}
      </Stack>

      <StagedImageView staging={staging} />

      <Paper variant="outlined" sx={{ p: 1.5, mt: 2, bgcolor: 'grey.50' }}>
        <Typography variant="subtitle2">Disclosure label</Typography>
        <Typography variant="body2">{staging.disclosureLabel}</Typography>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
          Keep this label with the image wherever it is published, including the listing page and
          any syndicated copy.
        </Typography>
      </Paper>

      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 2 }}>
        Generated by {staging.provider} &middot; {staging.model}. This is a marketing rendering of
        a real photo, not a photograph of the furnished room.
      </Typography>
    </CardContent>
  </Card>
);

const BlockedView: React.FC<{
  result: Extract<StagingRequestResult, { outcome: 'blocked' }>;
}> = ({ result }) => (
  <Paper variant="outlined" sx={{ p: 3 }}>
    <Stack direction="row" spacing={1.5} alignItems="center" flexWrap="wrap" sx={{ mb: 1 }}>
      <Chip
        size="small"
        color="warning"
        label={result.code === 'STRUCTURAL_CLAIM' ? 'Structural change' : 'Fair-housing check'}
      />
      <Typography variant="subtitle1">
        {result.code === 'STRUCTURAL_CLAIM'
          ? 'That instruction changes the structure, not the furnishing'
          : 'That room description could not be staged as written'}
      </Typography>
    </Stack>

    <Typography variant="body2" color="text.secondary">
      {result.message}
    </Typography>

    <Alert severity="warning" sx={{ my: 2 }}>
      No image was generated. Edit the notes — furniture and decor only — and try again.
    </Alert>

    <Typography variant="subtitle2">What was flagged ({result.violations.length})</Typography>
    {result.violations.length === 0 ? (
      <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
        The server did not return violation details.
      </Typography>
    ) : (
      <ViolationList violations={result.violations} />
    )}
  </Paper>
);

const NoSourceView: React.FC<{
  result: Extract<StagingRequestResult, { outcome: 'noSource' }>;
}> = ({ result }) => (
  <Alert severity="warning">
    <Typography variant="subtitle2">Upload a photo to this rental first</Typography>
    <Typography variant="body2">{result.message}</Typography>
    <Typography variant="caption" sx={{ display: 'block', mt: 1 }}>
      Virtual staging re-renders a real photo of the room; it cannot invent a room from nothing.
    </Typography>
  </Alert>
);

const StagingPanel: React.FC<StagingPanelProps> = ({ rentalId, showToast }) => {
  const [sources, setSources] = useState<StagingSourceImage[]>([]);
  const [sourcesLoading, setSourcesLoading] = useState(false);
  const [sourcesError, setSourcesError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [sourceImageId, setSourceImageId] = useState<number | null>(null);
  const [roomType, setRoomType] = useState<StagingRoomType>('LIVING_ROOM');
  const [style, setStyle] = useState<StagingStyle>('MODERN');
  const [notes, setNotes] = useState('');
  const [staging, setStaging] = useState(false);
  const [result, setResult] = useState<StagingRequestResult | null>(null);

  // Read-only on tab visit. The POST only ever runs from the button below, so
  // switching tabs can never create a staging row (or bill a provider call).
  useEffect(() => {
    if (!rentalId) {
      setSources([]);
      setSourcesError(null);
      setSourceImageId(null);
      return undefined;
    }

    let cancelled = false;
    setSourcesLoading(true);
    setSourcesError(null);
    setSources([]);
    setSourceImageId(null);

    listSources(rentalId)
      .then((response) => {
        if (cancelled) return;
        if (response.outcome === 'success') {
          const featured =
            response.items.find((item) => item.isFeatured) ?? response.items[0] ?? null;
          setSources(response.items);
          setSourceImageId(featured ? featured.id : null);
        } else {
          setSourcesError(response.message);
        }
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setSourcesError(getErrorMessage(error, 'Could not load photos for this rental.'));
      })
      .finally(() => {
        if (!cancelled) setSourcesLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [rentalId, reloadToken]);

  const canStage = Boolean(rentalId) && !staging && !sourcesLoading && sources.length > 0;

  const handleStage = async () => {
    if (!canStage) return;

    setStaging(true);
    setResult(null);
    try {
      const response = await requestStaging(rentalId, {
        roomType,
        style,
        sourceImageId: sourceImageId ?? undefined,
        notes,
      });
      setResult(response);

      switch (response.outcome) {
        case 'success':
          showToast?.('Room staged. Keep the disclosure label with the image.', 'success');
          break;
        case 'blocked':
          showToast?.('No image was generated: the room notes were rejected.', 'warning');
          break;
        case 'noSource':
          showToast?.('Upload a photo to this rental first.', 'warning');
          break;
        case 'unconfigured':
          showToast?.('Virtual staging is not configured for this deployment.', 'info');
          break;
        case 'unavailable':
          showToast?.(response.message, 'warning');
          break;
        default:
          showToast?.(response.message, 'error');
      }
    } catch (error) {
      // requestStaging maps HTTP responses to outcomes; this only guards a
      // truly unexpected client-side failure.
      showToast?.(getErrorMessage(error, 'Failed to stage this room'), 'error');
    } finally {
      setStaging(false);
    }
  };

  return (
    <Box>
      <Typography variant="h6">Virtual staging</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        Re-render a real room photo with furniture and decor. Every staged image carries a
        disclosure label that must stay with it when published.
      </Typography>

      <Alert severity="info" sx={{ mb: 2 }}>
        Only furniture and decor may be added. Structural changes — walls, windows, doors, plumbing,
        or fixtures — are rejected and nothing is generated.
      </Alert>

      <Card variant="outlined" sx={{ mb: 3 }}>
        <CardContent>
          <Typography variant="subtitle2" sx={{ mb: 1 }}>
            Source photo
          </Typography>

          {sourcesLoading && (
            <Box display="flex" alignItems="center" gap={1} py={2} role="status">
              <CircularProgress size={22} />
              <Typography variant="body2" color="text.secondary">
                Loading photos for this rental...
              </Typography>
            </Box>
          )}

          {!sourcesLoading && sourcesError && (
            <Alert
              severity="warning"
              action={
                <Button color="inherit" size="small" onClick={() => setReloadToken((n) => n + 1)}>
                  Retry
                </Button>
              }
            >
              {sourcesError}
            </Alert>
          )}

          {!sourcesLoading && !sourcesError && sources.length === 0 && (
            <Alert severity="info">
              No photos are attached to this rental yet. Upload a room photo to the rental first.
            </Alert>
          )}

          {!sourcesLoading && !sourcesError && sources.length > 0 && (
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.5 }}>
              {sources.map((source) => (
                <SourcePhoto
                  key={source.id}
                  source={source}
                  selected={source.id === sourceImageId}
                  disabled={staging}
                  onSelect={() => setSourceImageId(source.id)}
                />
              ))}
            </Box>
          )}

          <Stack
            direction={{ xs: 'column', sm: 'row' }}
            spacing={2}
            alignItems={{ xs: 'stretch', sm: 'flex-end' }}
            flexWrap="wrap"
            sx={{ mt: 2 }}
          >
            <FormControl size="small" sx={{ minWidth: 180 }}>
              <InputLabel id="staging-room-label">Room</InputLabel>
              <Select
                labelId="staging-room-label"
                label="Room"
                value={roomType}
                onChange={(event) => setRoomType(event.target.value as StagingRoomType)}
                disabled={staging}
              >
                {ROOM_OPTIONS.map((option) => (
                  <MenuItem key={option.value} value={option.value}>
                    {option.label}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>

            <FormControl size="small" sx={{ minWidth: 180 }}>
              <InputLabel id="staging-style-label">Style</InputLabel>
              <Select
                labelId="staging-style-label"
                label="Style"
                value={style}
                onChange={(event) => setStyle(event.target.value as StagingStyle)}
                disabled={staging}
              >
                {STYLE_OPTIONS.map((option) => (
                  <MenuItem key={option.value} value={option.value}>
                    {option.label}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
          </Stack>

          <TextField
            label="Notes"
            placeholder="e.g. Add a light-grey sofa, a rug, and a floor lamp. Keep the window and walls as they are."
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            disabled={staging}
            fullWidth
            multiline
            minRows={2}
            sx={{ mt: 2 }}
            helperText="Furniture and decor only. Structural changes — walls, windows, doors, plumbing, or fixtures — are rejected."
          />

          <Stack direction="row" spacing={2} alignItems="center" flexWrap="wrap" sx={{ mt: 2 }}>
            <Button
              variant="contained"
              startIcon={<AutoFixHighIcon />}
              onClick={handleStage}
              disabled={!canStage}
            >
              {staging ? 'Staging...' : 'Stage this room'}
            </Button>
            <Typography variant="caption" color="text.secondary">
              Staging runs only when you press this button.
            </Typography>
          </Stack>
        </CardContent>
      </Card>

      {staging && (
        <Box display="flex" alignItems="center" gap={1} py={3} role="status">
          <CircularProgress size={22} />
          <Typography>Staging this room...</Typography>
        </Box>
      )}

      {!staging && !result && (
        <Paper variant="outlined" sx={{ p: 3, textAlign: 'center' }}>
          <Typography variant="body2" color="text.secondary">
            Pick a source photo, a room, and a style, then press Stage this room. The result is a
            marketing rendering and must keep its disclosure label.
          </Typography>
        </Paper>
      )}

      {!staging && result?.outcome === 'success' && <SuccessView staging={result.staging} />}

      {!staging && result?.outcome === 'blocked' && <BlockedView result={result} />}

      {!staging && result?.outcome === 'noSource' && <NoSourceView result={result} />}

      {!staging && result?.outcome === 'unconfigured' && (
        <Alert severity="info">
          <Typography variant="subtitle2">
            Virtual staging is not configured for this deployment
          </Typography>
          <Typography variant="body2">{result.message}</Typography>
          <Typography variant="caption" sx={{ display: 'block', mt: 1 }}>
            An administrator has to configure an image provider before rooms can be staged.
          </Typography>
        </Alert>
      )}

      {!staging && result?.outcome === 'unavailable' && (
        <Alert severity="warning">{result.message}</Alert>
      )}

      {!staging &&
        result &&
        (result.outcome === 'forbidden' ||
          result.outcome === 'notFound' ||
          result.outcome === 'invalid' ||
          result.outcome === 'error') && <Alert severity="error">{result.message}</Alert>}
    </Box>
  );
};

export default StagingPanel;
