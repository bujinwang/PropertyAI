import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  AlertTitle,
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  Divider,
  FormControl,
  FormControlLabel,
  FormLabel,
  Paper,
  Radio,
  RadioGroup,
  Stack,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Tabs,
  TextField,
  Typography,
} from '@mui/material';
import {
  Assessment as AssessmentIcon,
  Refresh as RefreshIcon,
} from '@mui/icons-material';
import screeningService from '../../services/screeningService';
import { useAuth } from '../../contexts/AuthContext';
import type {
  ApplicationStatus,
  FairHousingReport,
  FairHousingReportRange,
  ScreeningCaseFile,
  ScreeningCaseSummary,
  ScreeningDecisionPayload,
  ScreeningDecisionValue,
  ScreeningFactorStatus,
  ScreeningReviewPayload,
  ScreeningRecommendation,
} from '../../types/screening';
import type { JsonValue } from '../../types/compliance';
import { formatDateTime, humanize, type ToastSeverity } from './utils';

interface ScreeningCasePanelProps {
  rentalId: string;
  showToast?: (message: string, severity?: ToastSeverity) => void;
}

type ChipColor = 'default' | 'primary' | 'secondary' | 'error' | 'info' | 'success' | 'warning';

const APPLICATION_STATUS_LABEL: Record<ApplicationStatus, string> = {
  PENDING: 'Pending',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  WITHDRAWN: 'Withdrawn',
};

const RECOMMENDATION_LABEL: Record<ScreeningRecommendation, string> = {
  MEETS_CRITERIA: 'Meets criteria',
  MANUAL_REVIEW: 'Manual review',
  INSUFFICIENT_DATA: 'Insufficient data',
  NO_WRITTEN_CRITERIA: 'No written criteria',
};

const RECOMMENDATION_COLOR: Record<ScreeningRecommendation, ChipColor> = {
  MEETS_CRITERIA: 'success',
  MANUAL_REVIEW: 'warning',
  INSUFFICIENT_DATA: 'default',
  NO_WRITTEN_CRITERIA: 'default',
};

const FACTOR_COLOR: Record<ScreeningFactorStatus, ChipColor> = {
  PASS: 'success',
  FAIL: 'error',
  REVIEW: 'warning',
  UNKNOWN: 'default',
  NOT_APPLICABLE: 'default',
};

const applicationStatusColor = (status: ApplicationStatus): ChipColor => {
  switch (status) {
    case 'APPROVED':
      return 'success';
    case 'REJECTED':
      return 'error';
    case 'PENDING':
      return 'info';
    default:
      return 'default';
  }
};

const noticeStageLabel = (stage: string): string => {
  switch (stage) {
    case 'PRE_ADVERSE':
      return 'Pre-adverse';
    case 'ADVERSE':
      return 'Adverse action';
    case 'RESCINDED':
      return 'Rescinded';
    default:
      return humanize(stage);
  }
};

const formatDate = (value: string | null | undefined): string => {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString();
};

const formatPercent = (value: number | null | undefined): string => {
  if (value === null || value === undefined) return '—';
  return (value * 100).toFixed(1) + '%';
};

const formatCurrency = (value: number | null | undefined): string => {
  if (value === null || value === undefined) return '—';
  return value.toLocaleString(undefined, { style: 'currency', currency: 'USD' });
};

const formatObserved = (value: string | number | boolean | null | undefined): string => {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return String(value);
};

/**
 * Count records in a provider payload without guessing at its schema. Arrays
 * are counted directly; known list wrappers are unwrapped; anything else is
 * treated as unknown (em dash) rather than invented as zero.
 */
const countRecords = (value: JsonValue | null | undefined): number | null => {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.length;
  if (typeof value === 'object') {
    const record = value as { [key: string]: JsonValue };
    for (const key of ['records', 'items', 'entries', 'results']) {
      if (Array.isArray(record[key])) return (record[key] as JsonValue[]).length;
    }
    return null;
  }
  return null;
};

const decidedByLabel = (decision: ScreeningCaseFile['decision']): string => {
  const actor = decision?.DecidedBy;
  if (!actor) return '—';
  const name = [actor.firstName, actor.lastName].filter(Boolean).join(' ');
  return name || actor.email || '—';
};

const ScreeningCasePanel: React.FC<ScreeningCasePanelProps> = ({ rentalId, showToast }) => {
  const { user } = useAuth();
  const [queue, setQueue] = useState<ScreeningCaseSummary[]>([]);
  const [queueLoading, setQueueLoading] = useState(true);
  const [queueError, setQueueError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [caseFile, setCaseFile] = useState<ScreeningCaseFile | null>(null);
  const [caseLoading, setCaseLoading] = useState(false);
  const [caseError, setCaseError] = useState<string | null>(null);
  const [tab, setTab] = useState(0);

  const [decision, setDecision] = useState<ScreeningDecisionValue>('RECOMMENDED');
  const [rationale, setRationale] = useState('');
  const [assessment, setAssessment] = useState('');
  const [aiAssisted, setAiAssisted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [reviewNote, setReviewNote] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);

  const [report, setReport] = useState<FairHousingReport | null>(null);
  const [reportLoading, setReportLoading] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  const caseRequestRef = useRef(0);
  const caseRef = useRef<HTMLDivElement | null>(null);

  const notify = useCallback(
    (message: string, severity: ToastSeverity = 'info') => {
      if (showToast) showToast(message, severity);
    },
    [showToast]
  );

  const resetDecisionForm = useCallback(() => {
    setDecision('RECOMMENDED');
    setRationale('');
    setAssessment('');
    setAiAssisted(false);
    setDecisionError(null);
    setReviewNote('');
    setReviewError(null);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setQueueLoading(true);
    setQueue([]);
    setQueueError(null);
    setSelectedId(null);
    setCaseFile(null);
    setCaseError(null);
    resetDecisionForm();
    setReport(null);
    setReportError(null);
    setFromDate('');
    setToDate('');
    setTab(0);

    const load = async () => {
      const result = await screeningService.listCases(rentalId);
      if (cancelled) return;
      if (result.ok) {
        setQueue(result.data);
        setQueueError(null);
      } else {
        setQueue([]);
        setQueueError(result.message);
      }
      setQueueLoading(false);
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [rentalId, resetDecisionForm]);

  useEffect(() => {
    if (!caseFile) return;
    const node = caseRef.current;
    if (node && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [caseFile]);

  const reloadQueue = useCallback(async () => {
    setQueueLoading(true);
    const result = await screeningService.listCases(rentalId);
    if (result.ok) {
      setQueue(result.data);
      setQueueError(null);
    } else {
      setQueueError(result.message);
    }
    setQueueLoading(false);
  }, [rentalId]);

  const openCase = useCallback(
    async (applicationId: string) => {
      const requestId = caseRequestRef.current + 1;
      caseRequestRef.current = requestId;
      setSelectedId(applicationId);
      setCaseLoading(true);
      setCaseError(null);
      setCaseFile(null);
      resetDecisionForm();

      const result = await screeningService.getCase(applicationId);
      if (requestId !== caseRequestRef.current) return;
      if (result.ok) {
        setCaseFile(result.data);
      } else {
        setCaseError(result.message);
      }
      setCaseLoading(false);
    },
    [resetDecisionForm]
  );

  const closeCase = () => {
    caseRequestRef.current += 1;
    setSelectedId(null);
    setCaseFile(null);
    setCaseError(null);
    setCaseLoading(false);
    resetDecisionForm();
  };

  const pinnedCriteria = caseFile?.pinnedCriteria ?? null;
  const reportCriteria = caseFile?.report?.criteria ?? null;
  const evaluation = caseFile?.evaluation ?? null;
  const adverseReasons = evaluation?.adverseReasons ?? [];
  const criminalHistoryPresent = evaluation?.criminalHistoryPresent ?? false;
  const criteriaMismatch = Boolean(
    pinnedCriteria && reportCriteria && pinnedCriteria.id !== reportCriteria.id
  );
  const rationaleRequired =
    decision === 'REJECTED' || evaluation?.recommendation === 'MANUAL_REVIEW';
  const rationaleMissing = rationaleRequired && rationale.trim() === '';
  const assessmentRequired = decision === 'REJECTED' && criminalHistoryPresent;
  const assessmentMissing = assessmentRequired && assessment.trim() === '';
  const denialWithoutAdverseReason =
    decision === 'REJECTED' && adverseReasons.length === 0;
  const hasReport = Boolean(caseFile?.report);
  const hasWrittenCriteria = Boolean(reportCriteria);
  const canSubmit = Boolean(
    caseFile &&
      !caseFile.decision &&
      hasReport &&
      hasWrittenCriteria &&
      !criteriaMismatch &&
      !rationaleMissing &&
      !assessmentMissing &&
      !denialWithoutAdverseReason &&
      !submitting
  );

  const handleDecision = async () => {
    if (!caseFile || !canSubmit) return;
    setSubmitting(true);
    setDecisionError(null);

    const payload: ScreeningDecisionPayload = { decision, aiAssisted };
    if (rationale.trim()) payload.rationale = rationale.trim();
    if (assessment.trim()) payload.individualizedAssessment = assessment.trim();

    const result = await screeningService.recordDecision(caseFile.application.id, payload);
    if (result.ok) {
      setCaseFile(result.data.case);
      setRationale('');
      setAssessment('');
      setAiAssisted(false);
      notify('Decision recorded. The application status was not changed.', 'success');
      const queueResult = await screeningService.listCases(rentalId);
      if (queueResult.ok) {
        setQueue(queueResult.data);
        setQueueError(null);
      } else {
        setQueueError(queueResult.message);
      }
    } else {
      setDecisionError(result.message);
      notify(result.message, 'error');
    }
    setSubmitting(false);
  };

  const handleReview = async () => {
    if (!caseFile) return;
    setReviewing(true);
    setReviewError(null);

    const payload: ScreeningReviewPayload = {};
    if (reviewNote.trim()) payload.reviewNote = reviewNote.trim();

    const result = await screeningService.reviewDecision(caseFile.application.id, payload);
    if (result.ok) {
      setCaseFile(result.data.case);
      setReviewNote('');
      notify('Denial reviewed. An adverse-action notice can now be issued.', 'success');
      const queueResult = await screeningService.listCases(rentalId);
      if (queueResult.ok) {
        setQueue(queueResult.data);
        setQueueError(null);
      } else {
        setQueueError(queueResult.message);
      }
    } else {
      setReviewError(result.message);
      notify(result.message, 'error');
    }
    setReviewing(false);
  };

  const handleRunReport = async () => {
    const range: FairHousingReportRange = {};

    if (fromDate) {
      const parsed = new Date(fromDate + 'T00:00:00.000Z');
      if (Number.isNaN(parsed.getTime())) {
        setReportError('Enter a valid from date.');
        return;
      }
      range.from = parsed.toISOString();
    }
    if (toDate) {
      const parsed = new Date(toDate + 'T23:59:59.999Z');
      if (Number.isNaN(parsed.getTime())) {
        setReportError('Enter a valid to date.');
        return;
      }
      range.to = parsed.toISOString();
    }
    if (range.from && range.to && range.from > range.to) {
      setReportError('The from date must not be after the to date.');
      return;
    }

    setReportLoading(true);
    setReportError(null);
    setReport(null);
    const result = await screeningService.runFairHousingReport(rentalId, range);
    if (result.ok) {
      setReport(result.data);
      notify('Fair-housing report generated.', 'success');
    } else {
      setReportError(result.message);
      notify(result.message, 'error');
    }
    setReportLoading(false);
  };

  const renderQueue = () => {
    if (queueLoading && queue.length === 0) {
      return (
        <Box display="flex" alignItems="center" gap={1} py={3}>
          <CircularProgress size={22} />
          <Typography>Loading screening queue...</Typography>
        </Box>
      );
    }

    if (queueError) {
      return (
        <Alert
          severity="error"
          action={
            <Button color="inherit" size="small" onClick={() => void reloadQueue()}>
              Retry
            </Button>
          }
        >
          {queueError}
        </Alert>
      );
    }

    if (queue.length === 0) {
      return (
        <Paper variant="outlined" sx={{ p: 4, textAlign: 'center' }}>
          <Typography variant="subtitle1">No screening applications yet</Typography>
          <Typography variant="body2" color="text.secondary">
            Applications for this rental will appear here once a screening report has been
            requested.
          </Typography>
        </Paper>
      );
    }

    return (
      <TableContainer component={Paper} variant="outlined">
        <Table size="small" sx={{ minWidth: 960 }}>
          <TableHead>
            <TableRow>
              <TableCell>Applicant</TableCell>
              <TableCell>Application</TableCell>
              <TableCell>Applied</TableCell>
              <TableCell>Criteria</TableCell>
              <TableCell>Report</TableCell>
              <TableCell>Decision</TableCell>
              <TableCell align="right">Notices</TableCell>
              <TableCell align="right">Action</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {queue.map((row) => (
              <TableRow key={row.id} hover selected={row.id === selectedId}>
                <TableCell>
                  <Typography variant="subtitle2">{row.applicant.name || '—'}</Typography>
                  <Typography variant="body2" color="text.secondary">
                    {row.applicant.email || '—'}
                  </Typography>
                </TableCell>
                <TableCell>
                  <Chip
                    size="small"
                    label={APPLICATION_STATUS_LABEL[row.status]}
                    color={applicationStatusColor(row.status)}
                  />
                </TableCell>
                <TableCell>{formatDateTime(row.appliedDate)}</TableCell>
                <TableCell>
                  {row.criteria
                    ? 'v' + row.criteria.version + (row.criteria.isActive ? '' : ' (inactive)')
                    : '—'}
                </TableCell>
                <TableCell>
                  {row.report ? (
                    <>
                      <Typography variant="body2">{row.report.score ?? '—'}</Typography>
                      <Typography variant="caption" color="text.secondary">
                        {row.report.provider}
                      </Typography>
                    </>
                  ) : (
                    '—'
                  )}
                </TableCell>
                <TableCell>
                  {row.decision ? (
                    <>
                      <Chip
                        size="small"
                        label={row.decision.label}
                        color={row.decision.decision === 'RECOMMENDED' ? 'success' : 'error'}
                      />
                      <Typography
                        variant="caption"
                        color="text.secondary"
                        display="block"
                        sx={{ mt: 0.5 }}
                      >
                        {formatDateTime(row.decision.decidedAt)}
                      </Typography>
                    </>
                  ) : (
                    <Typography variant="body2" color="text.secondary">
                      Awaiting decision
                    </Typography>
                  )}
                </TableCell>
                <TableCell align="right">{row.notices.length}</TableCell>
                <TableCell align="right">
                  <Button
                    size="small"
                    variant={row.id === selectedId ? 'contained' : 'outlined'}
                    onClick={() => void openCase(row.id)}
                  >
                    Open
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
    );
  };

  const renderCaseHeader = (file: ScreeningCaseFile) => (
    <Paper variant="outlined" sx={{ p: 3 }}>
      <Box
        sx={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          gap: 2,
          flexWrap: 'wrap',
        }}
      >
        <Box>
          <Typography variant="h6">{file.application.applicant.name || '—'}</Typography>
          <Typography variant="body2" color="text.secondary">
            {file.application.applicant.email || '—'}
          </Typography>
          <Typography variant="body2" sx={{ mt: 1 }}>
            {file.application.rental.title}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {[file.application.rental.address, file.application.rental.city, file.application.rental.state]
              .filter(Boolean)
              .join(', ')}
          </Typography>
        </Box>
        <Stack direction="row" spacing={1} alignItems="center">
          <Chip
            label={'Application ' + APPLICATION_STATUS_LABEL[file.application.status]}
            color={applicationStatusColor(file.application.status)}
          />
          <Button size="small" variant="text" onClick={closeCase}>
            Back to queue
          </Button>
        </Stack>
      </Box>

      <Divider sx={{ my: 2 }} />

      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', md: 'repeat(4, minmax(0, 1fr))' },
          gap: 2,
        }}
      >
        <Box>
          <Typography variant="caption" color="text.secondary">
            Applied
          </Typography>
          <Typography variant="body2">{formatDateTime(file.application.appliedDate)}</Typography>
        </Box>
        <Box>
          <Typography variant="caption" color="text.secondary">
            Monthly rent
          </Typography>
          <Typography variant="body2">{formatCurrency(file.application.rental.rent)}</Typography>
        </Box>
        <Box>
          <Typography variant="caption" color="text.secondary">
            Application ID
          </Typography>
          <Typography variant="body2" sx={{ wordBreak: 'break-all' }}>
            {file.application.id}
          </Typography>
        </Box>
        <Box>
          <Typography variant="caption" color="text.secondary">
            Evaluation version
          </Typography>
          <Typography variant="body2">{file.evaluationVersion || '—'}</Typography>
        </Box>
      </Box>

      {file.application.notes && (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
          Applicant notes: {file.application.notes}
        </Typography>
      )}
    </Paper>
  );

  const renderCriteria = (file: ScreeningCaseFile) => {
    const criteria = file.pinnedCriteria;
    if (!criteria) {
      return (
        <Typography variant="body2" color="text.secondary">
          No written criteria version is pinned to this application.
        </Typography>
      );
    }

    const rows: Array<[string, string]> = [
      ['Version', 'v' + criteria.version + (criteria.isActive ? ' (active)' : ' (inactive)')],
      ['Minimum credit score', criteria.minCreditScore ?? '—'],
      ['Maximum rent-to-income', criteria.maxRentToIncome ?? '—'],
      ['Maximum evictions', criteria.maxEvictions ?? '—'],
      ['Income verification', criteria.incomeVerifiedBy || '—'],
      ['Criminal history policy', criteria.criminalPolicy || '—'],
    ].map(([label, value]) => [label, String(value)] as [string, string]);

    return (
      <Table size="small">
        <TableBody>
          {rows.map(([label, value]) => (
            <TableRow key={label}>
              <TableCell sx={{ width: '45%', color: 'text.secondary' }}>{label}</TableCell>
              <TableCell>{value}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    );
  };

  const renderReportSummary = (file: ScreeningCaseFile) => {
    const screeningReport = file.report;
    if (!screeningReport) {
      return (
        <Alert severity="info">
          No screening report is attached to this application, so there is nothing to evaluate
          yet.
        </Alert>
      );
    }

    const criminalCount = countRecords(screeningReport.criminalRecords);
    const evictionCount = countRecords(screeningReport.evictionRecords);
    const consent = screeningReport.consent
      ? humanize(screeningReport.consent.type) +
        ' · agreed ' +
        formatDateTime(screeningReport.consent.agreedAt)
      : 'No consent record attached';

    const rows: Array<[string, string]> = [
      ['Provider', screeningReport.provider || '—'],
      ['Score', screeningReport.score === null ? '—' : String(screeningReport.score)],
      ['Permissible purpose', screeningReport.permissiblePurpose || '—'],
      ['Report created', formatDateTime(screeningReport.createdAt)],
      [
        'Criteria attached to report',
        screeningReport.criteria ? 'v' + screeningReport.criteria.version : 'None',
      ],
      ['Consent', consent],
      ['Criminal records', criminalCount === null ? '—' : String(criminalCount)],
      ['Eviction records', evictionCount === null ? '—' : String(evictionCount)],
    ];

    return (
      <Stack spacing={2}>
        <Table size="small">
          <TableBody>
            {rows.map(([label, value]) => (
              <TableRow key={label}>
                <TableCell sx={{ width: '45%', color: 'text.secondary' }}>{label}</TableCell>
                <TableCell>{value}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {screeningReport.rawReportUrl && (
          <Box>
            <Button
              size="small"
              variant="outlined"
              href={screeningReport.rawReportUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              Open source report
            </Button>
          </Box>
        )}
      </Stack>
    );
  };

  const renderEvaluation = (file: ScreeningCaseFile) => {
    const worksheet = file.evaluation;
    if (!worksheet) {
      return (
        <Alert severity={file.evaluationIssue ? 'error' : 'info'}>
          {file.evaluationIssue
            ? 'The evaluation worksheet could not be generated: ' + file.evaluationIssue
            : 'No evaluation worksheet is available for this case.'}
        </Alert>
      );
    }

    return (
      <Stack spacing={2}>
        <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
          <Chip
            label={RECOMMENDATION_LABEL[worksheet.recommendation]}
            color={RECOMMENDATION_COLOR[worksheet.recommendation]}
          />
          <Chip variant="outlined" label={'Criteria v' + worksheet.criteria.version} />
          {worksheet.criminalHistoryPresent && (
            <Chip color="warning" label="Criminal history present" />
          )}
        </Box>

        <Typography variant="body2" color="text.secondary">
          Evaluated {formatDateTime(worksheet.evaluatedAt)} · Rent {formatCurrency(worksheet.rent)} ·
          Monthly income {formatCurrency(worksheet.monthlyIncome)}
        </Typography>

        {worksheet.missingFacts.length > 0 && (
          <Alert severity="warning">
            <AlertTitle>Missing facts</AlertTitle>
            <Box component="ul" sx={{ m: 0, pl: 2 }}>
              {worksheet.missingFacts.map((fact) => (
                <li key={fact}>{fact}</li>
              ))}
            </Box>
          </Alert>
        )}

        <TableContainer>
          <Table size="small" sx={{ minWidth: 760 }}>
            <TableHead>
              <TableRow>
                <TableCell>Factor</TableCell>
                <TableCell>Status</TableCell>
                <TableCell>Observed</TableCell>
                <TableCell>Threshold</TableCell>
                <TableCell>Detail</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {worksheet.factors.map((factor) => (
                <TableRow key={factor.code}>
                  <TableCell>
                    <Typography variant="body2">{factor.label}</Typography>
                    <Typography variant="caption" color="text.secondary">
                      {factor.code}
                    </Typography>
                  </TableCell>
                  <TableCell>
                    <Chip
                      size="small"
                      label={factor.status}
                      color={FACTOR_COLOR[factor.status]}
                    />
                  </TableCell>
                  <TableCell>{formatObserved(factor.observed)}</TableCell>
                  <TableCell>{formatObserved(factor.threshold)}</TableCell>
                  <TableCell>{factor.detail || '—'}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>

        {adverseReasons.length > 0 ? (
          <Alert severity="warning">
            <AlertTitle>Adverse reasons</AlertTitle>
            <Box component="ul" sx={{ m: 0, pl: 2 }}>
              {adverseReasons.map((reason) => (
                <li key={reason.code}>
                  <Typography variant="body2">
                    <strong>{reason.label}</strong> ({reason.code}) — {reason.detail}
                  </Typography>
                </li>
              ))}
            </Box>
          </Alert>
        ) : (
          <Typography variant="body2" color="text.secondary">
            The worksheet did not flag any adverse reasons.
          </Typography>
        )}

        {worksheet.note && (
          <Typography variant="caption" color="text.secondary">
            {worksheet.note}
          </Typography>
        )}
      </Stack>
    );
  };

  const renderDecision = (file: ScreeningCaseFile) => {
    if (file.decision) {
      const recorded = file.decision;
      return (
        <Stack spacing={2}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap' }}>
            <Chip
              label={recorded.label}
              color={recorded.decision === 'RECOMMENDED' ? 'success' : 'error'}
            />
            <Typography variant="body2" color="text.secondary">
              Recorded {formatDateTime(recorded.decidedAt)}
            </Typography>
          </Box>
          <Typography variant="body2">
            <strong>Decided by:</strong> {decidedByLabel(recorded)}
          </Typography>
          <Box>
            <Typography variant="subtitle2">Rationale</Typography>
            <Typography variant="body2">{recorded.rationale || '—'}</Typography>
          </Box>
          {recorded.individualizedAssessment && (
            <Box>
              <Typography variant="subtitle2">Individualized assessment</Typography>
              <Typography variant="body2">{recorded.individualizedAssessment}</Typography>
            </Box>
          )}
          <Box>
            <Typography variant="subtitle2" gutterBottom>
              Reason codes
            </Typography>
            {(recorded.reasonCodes ?? []).length > 0 ? (
              <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
                {recorded.reasonCodes.map((code) => (
                  <Chip key={code} size="small" variant="outlined" label={code} />
                ))}
              </Stack>
            ) : (
              <Typography variant="body2" color="text.secondary">
                No reason codes recorded.
              </Typography>
            )}
          </Box>
          <Typography variant="caption" color="text.secondary">
            Evaluation version {recorded.evaluationVersion || '—'}
          </Typography>
          {recorded.decision === 'REJECTED' && (
            <Box>
              <Divider sx={{ mb: 2 }} />
              <Typography variant="subtitle2" gutterBottom>
                Second-person review
              </Typography>
              {recorded.reviewedAt ? (
                <Stack spacing={1}>
                  <Alert severity="success">
                    Reviewed{' '}
                    {recorded.ReviewedBy
                      ? 'by ' +
                        ([recorded.ReviewedBy.firstName, recorded.ReviewedBy.lastName]
                          .filter(Boolean)
                          .join(' ') ||
                          recorded.ReviewedBy.email)
                      : ''}{' '}
                    on {formatDateTime(recorded.reviewedAt)}.
                  </Alert>
                  {recorded.reviewNote && (
                    <Typography variant="body2">
                      <strong>Review note:</strong> {recorded.reviewNote}
                    </Typography>
                  )}
                </Stack>
              ) : (
                <Stack spacing={1.5}>
                  <Alert severity="warning">
                    This denial must be reviewed by a different operator before an adverse-action
                    notice can be issued.
                  </Alert>
                  {user?.id === recorded.decidedById ? (
                    <Typography variant="body2" color="text.secondary">
                      You recorded this decision, so another operator must review it.
                    </Typography>
                  ) : (
                    <>
                      <TextField
                        label="Review note (optional)"
                        value={reviewNote}
                        onChange={(event) => setReviewNote(event.target.value)}
                        multiline
                        minRows={2}
                        inputProps={{ maxLength: 2000 }}
                      />
                      {reviewError && <Alert severity="error">{reviewError}</Alert>}
                      <Box>
                        <Button variant="contained" onClick={handleReview} disabled={reviewing}>
                          {reviewing ? 'Reviewing...' : 'Review denial'}
                        </Button>
                      </Box>
                    </>
                  )}
                </Stack>
              )}
            </Box>
          )}
          <Alert severity="info">
            Decision records are immutable. Recording a decision does not change the application
            status; update the application status separately as a distinct operator action.
          </Alert>
        </Stack>
      );
    }

    if (!file.report) {
      return (
        <Alert severity="info">
          A screening report must be attached before a decision can be recorded.
        </Alert>
      );
    }

    return (
      <Stack spacing={2}>
        <Alert severity="info">
          The worksheet is a decision aid. Recording a recommendation does not change the
          application status — the operator must update the application status separately.
        </Alert>

        {!hasWrittenCriteria && (
          <Alert severity="warning">
            The report is not attached to a written criteria version. Publish and attach criteria
            before recording a decision.
          </Alert>
        )}

        {criteriaMismatch && pinnedCriteria && reportCriteria && (
          <Alert severity="error">
            The application is pinned to criteria v{pinnedCriteria.version}, but the report uses
            v{reportCriteria.version}. Resolve the mismatch before deciding.
          </Alert>
        )}

        {denialWithoutAdverseReason && (
          <Alert severity="warning">
            A denial must cite at least one published criterion that was not met or flagged for
            review. The worksheet has no adverse reasons, so a denial cannot be recorded.
          </Alert>
        )}

        <FormControl>
          <FormLabel id="screening-decision-label">Decision</FormLabel>
          <RadioGroup
            row
            aria-labelledby="screening-decision-label"
            value={decision}
            onChange={(event) => setDecision(event.target.value as ScreeningDecisionValue)}
          >
            <FormControlLabel
              value="RECOMMENDED"
              control={<Radio />}
              label="Approve (recommended)"
              disabled={submitting}
            />
            <FormControlLabel
              value="REJECTED"
              control={<Radio color="error" />}
              label="Deny (adverse action)"
              disabled={submitting}
            />
          </RadioGroup>
        </FormControl>

        <TextField
          label="Rationale"
          required={rationaleRequired}
          fullWidth
          multiline
          minRows={3}
          value={rationale}
          onChange={(event) => setRationale(event.target.value)}
          disabled={submitting}
          helperText={
            decision === 'REJECTED'
              ? 'Required for a denial. Document the published criterion that was not met and the facts relied on.'
              : evaluation?.recommendation === 'MANUAL_REVIEW'
                ? 'Required because the worksheet flagged this application for manual review.'
                : 'Optional context stored with the decision record.'
          }
        />

        {criminalHistoryPresent && (
          <TextField
            label="Individualized assessment"
            required={decision === 'REJECTED'}
            fullWidth
            multiline
            minRows={3}
            value={assessment}
            onChange={(event) => setAssessment(event.target.value)}
            disabled={submitting}
            helperText="Required for a denial when the report contains criminal history. Record the nature, recency, and relevance of the record and any mitigating information."
          />
        )}

        <FormControlLabel
          control={
            <Checkbox
              checked={aiAssisted}
              onChange={(event) => setAiAssisted(event.target.checked)}
              disabled={submitting}
            />
          }
          label="AI-assisted decision support was used for this review"
        />

        {decisionError && <Alert severity="error">{decisionError}</Alert>}

        <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
          <Button
            variant="contained"
            color={decision === 'REJECTED' ? 'error' : 'primary'}
            onClick={() => void handleDecision()}
            disabled={!canSubmit}
          >
            {submitting
              ? 'Recording...'
              : decision === 'REJECTED'
                ? 'Record denial'
                : 'Record approval'}
          </Button>
        </Box>
      </Stack>
    );
  };

  const renderCaseFile = () => {
    if (caseLoading) {
      return (
        <Box display="flex" alignItems="center" gap={1} py={3}>
          <CircularProgress size={22} />
          <Typography>Loading case file...</Typography>
        </Box>
      );
    }

    if (caseError) {
      return (
        <Alert
          severity="error"
          action={
            selectedId ? (
              <Button color="inherit" size="small" onClick={() => void openCase(selectedId)}>
                Retry
              </Button>
            ) : undefined
          }
        >
          {caseError}
        </Alert>
      );
    }

    if (!caseFile) return null;

    return (
      <Box ref={caseRef}>
        <Stack spacing={2.5}>
          {renderCaseHeader(caseFile)}

          <Paper variant="outlined" sx={{ p: 3 }}>
            <Typography variant="h6" gutterBottom>
              Pinned criteria
            </Typography>
            {renderCriteria(caseFile)}
          </Paper>

          <Paper variant="outlined" sx={{ p: 3 }}>
            <Typography variant="h6" gutterBottom>
              Screening report
            </Typography>
            {renderReportSummary(caseFile)}
          </Paper>

          <Paper variant="outlined" sx={{ p: 3 }}>
            <Typography variant="h6" gutterBottom>
              Evaluation worksheet
            </Typography>
            {renderEvaluation(caseFile)}
          </Paper>

          {caseFile.notices.length > 0 && (
            <Paper variant="outlined" sx={{ p: 3 }}>
              <Typography variant="h6" gutterBottom>
                Adverse-action notices
              </Typography>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>Stage</TableCell>
                    <TableCell>Occurred</TableCell>
                    <TableCell>Dispute deadline</TableCell>
                    <TableCell>Reason codes</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {caseFile.notices.map((notice) => (
                    <TableRow key={notice.id}>
                      <TableCell>{noticeStageLabel(notice.stage)}</TableCell>
                      <TableCell>{formatDateTime(notice.occurredAt)}</TableCell>
                      <TableCell>{formatDateTime(notice.disputeDeadlineAt)}</TableCell>
                      <TableCell>{(notice.reasonCodes ?? []).join(', ') || '—'}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Paper>
          )}

          <Paper variant="outlined" sx={{ p: 3 }}>
            <Typography variant="h6" gutterBottom>
              Decision
            </Typography>
            {renderDecision(caseFile)}
          </Paper>
        </Stack>
      </Box>
    );
  };

  const renderReport = () => {
    if (reportLoading) {
      return (
        <Box display="flex" alignItems="center" gap={1} py={3}>
          <CircularProgress size={22} />
          <Typography>Generating fair-housing report...</Typography>
        </Box>
      );
    }

    if (!report) {
      if (reportError) return null;
      return (
        <Paper variant="outlined" sx={{ p: 4, textAlign: 'center' }}>
          <Typography variant="subtitle1">No report has been run yet</Typography>
          <Typography variant="body2" color="text.secondary">
            Reports are generated on demand for a rental and optional date range. Nothing is
            computed until you choose Run report.
          </Typography>
        </Paper>
      );
    }

    const methodology = report.methodology;
    const totals = report.totals;
    const latest = report.warnings;

    const periodLabel =
      report.period.from || report.period.to
        ? (report.period.from ? formatDate(report.period.from) : 'Beginning') +
          ' – ' +
          (report.period.to ? formatDate(report.period.to) : 'Now')
        : 'All time';

    const metrics: Array<{ label: string; value: string }> = [
      { label: 'Applications', value: String(totals.applications) },
      { label: 'Screening reports', value: String(totals.screeningReports) },
      { label: 'Decisions', value: String(totals.decisions) },
      { label: 'Approved', value: String(totals.approved) },
      { label: 'Denied', value: String(totals.denied) },
      { label: 'Denial rate', value: formatPercent(totals.denialRate) },
    ];

    const noticeRows: Array<[string, number]> = [
      ['Decisions without an evaluation', totals.decisionsWithoutEvaluation],
      ['Pre-adverse notices', totals.preAdverseNotices],
      ['Adverse notices', totals.adverseNotices],
      ['Rescinded notices', totals.rescindedNotices],
      ['Denied without a pre-adverse notice', totals.deniedWithoutPreAdverseNotice],
      ['Denied with an open dispute window', totals.deniedWithOpenDisputeWindow],
      ['Denied without a final notice', totals.deniedWithoutFinalNotice],
    ];

    return (
      <Stack spacing={2.5}>
        <Alert severity="info">
          <AlertTitle>Methodology</AlertTitle>
          <Typography variant="body2">
            This report does not collect protected-class data; it cannot establish disparate impact
            and is not a legal conclusion.
          </Typography>
          <Typography variant="caption" display="block" sx={{ mt: 1 }}>
            Evaluation version {methodology.evaluationVersion} · Minimum cohort{' '}
            {methodology.minimumCohort} · Protected-class data: not collected
          </Typography>
          {methodology.note && (
            <Typography variant="body2" sx={{ mt: 1 }}>
              {methodology.note}
            </Typography>
          )}
        </Alert>

        {latest.length > 0 && (
          <Alert severity="warning">
            <AlertTitle>Warnings</AlertTitle>
            <Box component="ul" sx={{ m: 0, pl: 2 }}>
              {latest.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </Box>
          </Alert>
        )}

        {totals.decisions === 0 ? (
          <Alert severity="info">
            No decisions were recorded in this period. Counts are shown without rates.
          </Alert>
        ) : totals.decisions < methodology.minimumCohort ? (
          <Alert severity="warning">
            Small sample: only {totals.decisions} decisions are in scope, below the minimum cohort
            of {methodology.minimumCohort}. Rates are unstable and should not be read as evidence of
            disparate treatment.
          </Alert>
        ) : null}

        <Paper variant="outlined" sx={{ p: 3 }}>
          <Box
            sx={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'baseline',
              gap: 2,
              flexWrap: 'wrap',
            }}
          >
            <Typography variant="h6">Summary</Typography>
            <Typography variant="caption" color="text.secondary">
              Generated {formatDateTime(report.generatedAt)} · Period {periodLabel}
            </Typography>
          </Box>

          <Box
            sx={{
              display: 'grid',
              gridTemplateColumns: {
                xs: 'repeat(2, minmax(0, 1fr))',
                md: 'repeat(3, minmax(0, 1fr))',
                lg: 'repeat(6, minmax(0, 1fr))',
              },
              gap: 2,
              mt: 2,
            }}
          >
            {metrics.map((metric) => (
              <Box key={metric.label} sx={{ p: 2, border: 1, borderColor: 'divider', borderRadius: 1 }}>
                <Typography variant="caption" color="text.secondary">
                  {metric.label}
                </Typography>
                <Typography variant="h5">{metric.value}</Typography>
              </Box>
            ))}
          </Box>
        </Paper>

        <Paper variant="outlined" sx={{ p: 3 }}>
          <Typography variant="h6" gutterBottom>
            Notice integrity
          </Typography>
          <Table size="small">
            <TableBody>
              {noticeRows.map(([label, value]) => (
                <TableRow key={label}>
                  <TableCell>{label}</TableCell>
                  <TableCell align="right">{value}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Paper>

        <Paper variant="outlined" sx={{ p: 3 }}>
          <Typography variant="h6" gutterBottom>
            Outcomes by factor
          </Typography>
          {report.byFactor.length === 0 ? (
            <Typography variant="body2" color="text.secondary">
              No evaluated factors are in scope for this period.
            </Typography>
          ) : (
            <TableContainer>
              <Table size="small" sx={{ minWidth: 900 }}>
                <TableHead>
                  <TableRow>
                    <TableCell>Factor</TableCell>
                    <TableCell align="right">Evaluated</TableCell>
                    <TableCell align="right">Passed</TableCell>
                    <TableCell align="right">Failed</TableCell>
                    <TableCell align="right">Review</TableCell>
                    <TableCell align="right">Unknown</TableCell>
                    <TableCell align="right">Denied after fail</TableCell>
                    <TableCell align="right">Failure rate</TableCell>
                    <TableCell align="right">Denial rate after fail</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {report.byFactor.map((row) => (
                    <TableRow key={row.code}>
                      <TableCell>
                        <Typography variant="body2">{row.label}</Typography>
                        <Typography variant="caption" color="text.secondary">
                          {row.code}
                        </Typography>
                      </TableCell>
                      <TableCell align="right">{row.evaluated}</TableCell>
                      <TableCell align="right">{row.passed}</TableCell>
                      <TableCell align="right">{row.failed}</TableCell>
                      <TableCell align="right">{row.review}</TableCell>
                      <TableCell align="right">{row.unknown}</TableCell>
                      <TableCell align="right">{row.deniedAfterFail}</TableCell>
                      <TableCell align="right">{formatPercent(row.failureRate)}</TableCell>
                      <TableCell align="right">{formatPercent(row.denialRateAfterFail)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          )}
        </Paper>

        <Paper variant="outlined" sx={{ p: 3 }}>
          <Typography variant="h6" gutterBottom>
            Outcomes by criteria version
          </Typography>
          {report.byCriteria.length === 0 ? (
            <Typography variant="body2" color="text.secondary">
              No criteria-version outcomes are in scope for this period.
            </Typography>
          ) : (
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>Criteria</TableCell>
                  <TableCell align="right">Decisions</TableCell>
                  <TableCell align="right">Approved</TableCell>
                  <TableCell align="right">Denied</TableCell>
                  <TableCell align="right">Denial rate</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {report.byCriteria.map((row) => (
                  <TableRow key={(row.criteriaId || 'none') + ':' + String(row.version)}>
                    <TableCell>{row.version === null ? 'Unversioned' : 'v' + row.version}</TableCell>
                    <TableCell align="right">{row.decisions}</TableCell>
                    <TableCell align="right">{row.approved}</TableCell>
                    <TableCell align="right">{row.denied}</TableCell>
                    <TableCell align="right">{formatPercent(row.denialRate)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Paper>

        <Paper variant="outlined" sx={{ p: 3 }}>
          <Typography variant="h6" gutterBottom>
            Denial reasons
          </Typography>
          {report.byReason.length === 0 ? (
            <Typography variant="body2" color="text.secondary">
              No coded denial reasons are in scope for this period.
            </Typography>
          ) : (
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>Reason</TableCell>
                  <TableCell align="right">Decisions</TableCell>
                  <TableCell align="right">Denials</TableCell>
                  <TableCell align="right">Share of denials</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {report.byReason.map((row) => (
                  <TableRow key={row.code}>
                    <TableCell>
                      <Typography variant="body2">{row.label}</Typography>
                      <Typography variant="caption" color="text.secondary">
                        {row.code}
                      </Typography>
                    </TableCell>
                    <TableCell align="right">{row.decisions}</TableCell>
                    <TableCell align="right">{row.denials}</TableCell>
                    <TableCell align="right">{formatPercent(row.shareOfDenials)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Paper>
      </Stack>
    );
  };

  return (
    <Box>
      <Box
        sx={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 2,
          flexWrap: 'wrap',
          mb: 2,
        }}
      >
        <Box>
          <Typography variant="h6">Screening decisions</Typography>
          <Typography variant="body2" color="text.secondary">
            Review the screening worksheet, record an immutable decision, and run fair-housing
            reports on demand.
          </Typography>
        </Box>
        <Button
          size="small"
          variant="outlined"
          startIcon={<RefreshIcon />}
          onClick={() => void reloadQueue()}
          disabled={queueLoading}
        >
          Refresh queue
        </Button>
      </Box>

      <Box sx={{ borderBottom: 1, borderColor: 'divider', mb: 3 }}>
        <Tabs value={tab} onChange={(_event, value: number) => setTab(value)}>
          <Tab label="Case review" />
          <Tab label="Fair-housing report" />
        </Tabs>
      </Box>

      {tab === 0 && (
        <Stack spacing={2.5}>
          {renderQueue()}
          {renderCaseFile()}
        </Stack>
      )}

      {tab === 1 && (
        <Stack spacing={2.5}>
          <Paper variant="outlined" sx={{ p: 3 }}>
            <Box
              sx={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'flex-start',
                gap: 2,
                flexWrap: 'wrap',
              }}
            >
              <Box>
                <Typography variant="h6">Fair-housing report</Typography>
                <Typography variant="body2" color="text.secondary">
                  Generated explicitly on demand from recorded decisions and notices for this
                  rental.
                </Typography>
              </Box>
              <Button
                variant="contained"
                startIcon={<AssessmentIcon />}
                onClick={() => void handleRunReport()}
                disabled={reportLoading}
              >
                {reportLoading ? 'Generating...' : 'Run report'}
              </Button>
            </Box>

            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ mt: 2 }}>
              <TextField
                label="From (UTC)"
                type="date"
                value={fromDate}
                onChange={(event) => setFromDate(event.target.value)}
                InputLabelProps={{ shrink: true }}
                size="small"
                sx={{ minWidth: 200 }}
                disabled={reportLoading}
              />
              <TextField
                label="To (UTC)"
                type="date"
                value={toDate}
                onChange={(event) => setToDate(event.target.value)}
                InputLabelProps={{ shrink: true }}
                size="small"
                sx={{ minWidth: 200 }}
                disabled={reportLoading}
              />
            </Stack>
            <Typography variant="caption" color="text.secondary" display="block" sx={{ mt: 1 }}>
              Dates are inclusive and interpreted in UTC. Leave both blank to report on all time.
            </Typography>

            {reportError && (
              <Alert severity="error" sx={{ mt: 2 }}>
                {reportError}
              </Alert>
            )}
          </Paper>

          {renderReport()}
        </Stack>
      )}
    </Box>
  );
};

export default ScreeningCasePanel;
