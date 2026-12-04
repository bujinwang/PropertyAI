import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  FormControl,
  FormControlLabel,
  InputLabel,
  MenuItem,
  Paper,
  Select,
  Snackbar,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@mui/material';
import type { SnackbarCloseReason } from '@mui/material/Snackbar';
import AddIcon from '@mui/icons-material/Add';
import { getRentals, type Rental } from '../../services/rentalService';
import smsService, {
  describeBlockReason,
  type SendSmsCampaignData,
  type SmsCampaign,
  type SmsContact,
  type SmsFailure,
} from '../../services/smsService';

type ToastSeverity = 'success' | 'error' | 'warning' | 'info';

interface ToastState {
  open: boolean;
  message: string;
  severity: ToastSeverity;
}

interface AddContactForm {
  phone: string;
  name: string;
  timeZone: string;
  consentSource: string;
  consentText: string;
}

interface SegmentInfo {
  encoding: 'GSM-7' | 'Unicode';
  characters: number;
  units: number;
  segments: number;
}

const TIME_ZONES = [
  'America/Edmonton',
  'America/Toronto',
  'America/Vancouver',
  'America/New_York',
  'America/Chicago',
  'America/Los_Angeles',
  'America/Denver',
  'Europe/London',
];

const EMPTY_ADD_CONTACT: AddContactForm = {
  phone: '',
  name: '',
  timeZone: 'America/Edmonton',
  consentSource: '',
  consentText: '',
};

const CONSENT_SOURCE_MANUAL = 'MANAGER_MANUAL_ENTRY';

/**
 * GSM 03.38 basic character set. Messages made only of these characters get
 * the 160-character single-segment budget; anything else is Unicode (UCS-2)
 * and gets 70 characters per segment.
 */
const GSM7_BASIC =
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞ\x1BÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà\f";
const GSM7_EXTENSION = '^{}[]|~€';

const rentalLabel = (rental: Rental): string => {
  const location = [rental.address, rental.city, rental.state].filter(Boolean).join(', ');
  if (rental.title && location) return rental.title + ' — ' + location;
  return rental.title || location || rental.id;
};

const contactName = (contact: SmsContact): string => contact.name || contact.phone;

const contactOptionLabel = (contact: SmsContact): string => {
  const status = contact.consentStatus.replace('_', ' ').toLowerCase();
  if (contact.name) return contact.name + ' — ' + contact.phone + ' (' + status + ')';
  return contact.phone + ' (' + status + ')';
};

const formatDateTime = (value: string | null): string => {
  if (!value) return '—';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleString();
};

const septetCost = (character: string): number => {
  if (GSM7_BASIC.indexOf(character) >= 0) return 1;
  if (GSM7_EXTENSION.indexOf(character) >= 0) return 2;
  return -1;
};

/**
 * The 160 / 70 rule: single-segment limits are 160 septets (GSM-7) or 70
 * characters (Unicode); concatenated segments carry a 7-septet / 3-character
 * header, so their real limits are 153 and 67.
 */
const getSegmentInfo = (text: string): SegmentInfo => {
  const characters = Array.from(text);
  if (characters.length === 0) {
    return { encoding: 'GSM-7', characters: 0, units: 0, segments: 0 };
  }

  let septets = 0;
  let isUnicode = false;
  for (const character of characters) {
    const cost = septetCost(character);
    if (cost < 0) {
      isUnicode = true;
      break;
    }
    septets += cost;
  }

  if (!isUnicode) {
    return {
      encoding: 'GSM-7',
      characters: characters.length,
      units: septets,
      segments: septets <= 160 ? 1 : Math.ceil(septets / 153),
    };
  }

  return {
    encoding: 'Unicode',
    characters: characters.length,
    units: characters.length,
    segments: characters.length <= 70 ? 1 : Math.ceil(characters.length / 67),
  };
};

const BLOCK_REASON_CODES = [
  'NO_CONSENT',
  'OPTED_OUT',
  'QUIET_HOURS',
  'RATE_LIMITED',
  'NO_TIME_ZONE',
  'PROVIDER_NOT_CONFIGURED',
];

/**
 * Campaign result reasons are free-form in the contract. Only describe the
 * ones that are known quiet-hours/consent codes; a provider message is shown
 * verbatim rather than mislabelled as an unspecified block.
 */
const describeResultReason = (reason: string): string =>
  BLOCK_REASON_CODES.indexOf(reason) >= 0 ? describeBlockReason(reason) : reason;

const failureMessage = (result: SmsFailure, fallback: string): string => {
  switch (result.kind) {
    case 'blocked':
      return describeBlockReason(result.reason);
    case 'conflict':
      return 'A record with these details already exists.';
    case 'invalid':
      return result.message;
    case 'forbidden':
      return 'You do not have permission to perform this action.';
    case 'notFound':
      return 'The requested SMS record was not found.';
    case 'unavailable':
      return 'The SMS provider is unavailable right now. The message was not sent.';
    case 'error':
      return result.message;
    default:
      return fallback;
  }
};

const ConsentBadge: React.FC<{ status: SmsContact['consentStatus'] }> = ({ status }) => {
  if (status === 'OPTED_IN') {
    return <Chip size="small" color="success" label="Opted in" />;
  }
  if (status === 'OPTED_OUT') {
    return <Chip size="small" color="error" label="Opted out" />;
  }
  return <Chip size="small" label="Unknown" sx={{ bgcolor: 'grey.300', color: 'text.primary' }} />;
};

const resultChipColor = (status: string): 'success' | 'warning' | 'error' | 'default' => {
  const normalized = status.toUpperCase();
  if (normalized === 'SENT') return 'success';
  if (normalized === 'BLOCKED') return 'warning';
  if (normalized === 'FAILED') return 'error';
  return 'default';
};

const campaignChipColor = (status: string): 'success' | 'warning' | 'error' | 'info' | 'default' => {
  const normalized = status.toUpperCase();
  if (normalized === 'COMPLETED') return 'success';
  if (normalized === 'FAILED') return 'error';
  if (normalized === 'RUNNING' || normalized === 'PENDING') return 'info';
  return 'default';
};

const BulkSmsPage: React.FC = () => {
  const [rentals, setRentals] = useState<Rental[]>([]);
  const [rentalsLoading, setRentalsLoading] = useState(true);
  const [rentalsError, setRentalsError] = useState<string | null>(null);
  const [rentalId, setRentalId] = useState('');

  const [contacts, setContacts] = useState<SmsContact[]>([]);
  const [contactsLoading, setContactsLoading] = useState(false);
  const [contactsError, setContactsError] = useState<string | null>(null);
  const [consentBusyId, setConsentBusyId] = useState<string | null>(null);

  const [selectedContactId, setSelectedContactId] = useState('');
  const [messageBody, setMessageBody] = useState('');
  const [sending, setSending] = useState(false);
  const [sendFailure, setSendFailure] = useState<SmsFailure | null>(null);

  const [addOpen, setAddOpen] = useState(false);
  const [addForm, setAddForm] = useState<AddContactForm>(EMPTY_ADD_CONTACT);
  const [addSubmitting, setAddSubmitting] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  const [campaignName, setCampaignName] = useState('');
  const [campaignBody, setCampaignBody] = useState('');
  const [campaignSelection, setCampaignSelection] = useState<string[]>([]);
  const [campaignSubmitting, setCampaignSubmitting] = useState(false);
  const [campaignFailure, setCampaignFailure] = useState<string | null>(null);
  const [campaignResult, setCampaignResult] = useState<SendSmsCampaignData | null>(null);

  const [campaigns, setCampaigns] = useState<SmsCampaign[]>([]);
  const [campaignsLoading, setCampaignsLoading] = useState(false);
  const [campaignsError, setCampaignsError] = useState<string | null>(null);

  const [toast, setToast] = useState<ToastState>({
    open: false,
    message: '',
    severity: 'info',
  });

  const showToast = useCallback((message: string, severity: ToastSeverity = 'info') => {
    setToast({ open: true, message, severity });
  }, []);

  const closeToast = (_event?: React.SyntheticEvent | Event, reason?: SnackbarCloseReason) => {
    if (reason === 'clickaway') return;
    setToast((current) => ({ ...current, open: false }));
  };

  const loadContacts = useCallback(async (id: string) => {
    if (!id) {
      setContacts([]);
      return;
    }
    setContactsLoading(true);
    const result = await smsService.listContacts(id);
    if (result.kind === 'ok') {
      setContacts(result.data);
      setContactsError(null);
    } else {
      setContactsError(failureMessage(result, 'Failed to load SMS contacts.'));
    }
    setContactsLoading(false);
  }, []);

  const loadCampaigns = useCallback(async () => {
    setCampaignsLoading(true);
    const result = await smsService.listCampaigns();
    if (result.kind === 'ok') {
      setCampaigns(result.data.items);
      setCampaignsError(null);
    } else {
      setCampaignsError(failureMessage(result, 'Failed to load SMS campaigns.'));
    }
    setCampaignsLoading(false);
  }, []);

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      setRentalsLoading(true);
      try {
        const response = await getRentals();
        if (!cancelled) {
          const list = response.data ?? [];
          setRentals(list);
          setRentalsError(null);
          setRentalId((current) => current || (list[0]?.id ?? ''));
        }
      } catch (error) {
        if (!cancelled) {
          const message = error instanceof Error ? error.message : 'Failed to load rentals';
          setRentalsError(message);
          showToast(message, 'error');
        }
      } finally {
        if (!cancelled) setRentalsLoading(false);
      }
    };

    load();
    return () => {
      cancelled = true;
    };
  }, [showToast]);

  useEffect(() => {
    setSelectedContactId('');
    setSendFailure(null);
    setCampaignSelection([]);
    setCampaignResult(null);
    setCampaignFailure(null);
    if (!rentalId) {
      setContacts([]);
      return;
    }
    void loadContacts(rentalId);
  }, [rentalId, loadContacts]);

  useEffect(() => {
    void loadCampaigns();
  }, [loadCampaigns]);

  const selectedContact = useMemo(
    () => contacts.find((contact) => contact.id === selectedContactId) || null,
    [contacts, selectedContactId]
  );

  const optedInContacts = useMemo(
    () => contacts.filter((contact) => contact.consentStatus === 'OPTED_IN'),
    [contacts]
  );

  const contactById = useMemo(() => {
    const map = new Map<string, SmsContact>();
    contacts.forEach((contact) => map.set(contact.id, contact));
    return map;
  }, [contacts]);

  const optedInSelection = useMemo(
    () =>
      campaignSelection.filter(
        (contactId) => contactById.get(contactId)?.consentStatus === 'OPTED_IN'
      ),
    [campaignSelection, contactById]
  );

  const segmentInfo = useMemo(() => getSegmentInfo(messageBody), [messageBody]);

  const handleConsent = async (contact: SmsContact, action: 'OPT_IN' | 'OPT_OUT') => {
    setConsentBusyId(contact.id);
    const result = await smsService.recordConsent(contact.id, {
      action,
      source: CONSENT_SOURCE_MANUAL,
    });
    setConsentBusyId(null);

    if (result.kind === 'ok') {
      showToast(
        action === 'OPT_IN'
          ? 'Opt-in recorded. The contact can now receive messages during permitted hours.'
          : 'Opt-out recorded. This contact will not receive further messages.',
        'success'
      );
      void loadContacts(rentalId);
      return;
    }

    showToast(failureMessage(result, 'Failed to record the consent change.'), 'error');
  };

  const handleAddContact = async () => {
    if (!addForm.phone.trim() || !addForm.timeZone) return;
    setAddSubmitting(true);
    setAddError(null);

    const result = await smsService.createContact({
      phone: addForm.phone.trim(),
      name: addForm.name.trim() || undefined,
      timeZone: addForm.timeZone,
      rentalId: rentalId || undefined,
      consentSource: addForm.consentSource.trim() || undefined,
      consentText: addForm.consentText.trim() || undefined,
    });
    setAddSubmitting(false);

    if (result.kind === 'ok') {
      setAddOpen(false);
      setAddForm(EMPTY_ADD_CONTACT);
      showToast(
        'Contact added. Record an opt-in only when you can produce the documented consent.',
        'success'
      );
      void loadContacts(rentalId);
      return;
    }

    setAddError(failureMessage(result, 'Failed to add the SMS contact.'));
  };

  const handleSend = async () => {
    if (!selectedContactId || !messageBody.trim()) return;
    setSending(true);
    setSendFailure(null);

    const result = await smsService.sendMessage({
      contactId: selectedContactId,
      body: messageBody,
    });
    setSending(false);

    if (result.kind === 'ok') {
      showToast('Message accepted by the SMS provider.', 'success');
      setMessageBody('');
      void loadContacts(rentalId);
      return;
    }

    setSendFailure(result);
    showToast(
      failureMessage(result, 'Failed to send the SMS message.'),
      result.kind === 'blocked' ? 'warning' : 'error'
    );
  };

  const toggleCampaignContact = (contact: SmsContact) => {
    if (contact.consentStatus !== 'OPTED_IN') return;
    setCampaignSelection((current) =>
      current.indexOf(contact.id) >= 0
        ? current.filter((id) => id !== contact.id)
        : current.concat(contact.id)
    );
  };

  const handleCampaignSend = async () => {
    const recipientIds = optedInSelection;
    if (recipientIds.length === 0 || !campaignBody.trim()) return;

    setCampaignSubmitting(true);
    setCampaignFailure(null);
    setCampaignResult(null);

    const result = await smsService.createCampaign({
      name: campaignName.trim() || undefined,
      rentalId: rentalId || undefined,
      contactIds: recipientIds,
      body: campaignBody,
    });
    setCampaignSubmitting(false);

    if (result.kind === 'ok') {
      setCampaignResult(result.data);
      setCampaignName('');
      setCampaignBody('');
      setCampaignSelection([]);
      showToast('Campaign created. Review the per-recipient results below.', 'success');
      void loadContacts(rentalId);
      void loadCampaigns();
      return;
    }

    const message = failureMessage(result, 'Failed to create the SMS campaign.');
    setCampaignFailure(message);
    showToast(message, 'error');
  };

  const campaignBodyCharacters = Array.from(campaignBody).length;

  return (
    <Box>
      <Typography variant="h4" gutterBottom>
        Bulk SMS
      </Typography>
      <Typography variant="body1" color="text.secondary" sx={{ mb: 2 }}>
        TCPA-compliant text messaging for your rentals. Messages are only sent to contacts with a
        documented opt-in, between 08:00 and 21:00 in the recipient-local time zone. STOP replies
        are honoured automatically.
      </Typography>
      <Alert severity="info" sx={{ mb: 3 }}>
        The same consent gate now applies to one-to-one SMS such as rent reminders, legal notices,
        and vendor alerts. A contact without a documented opt-in is blocked, not sent.
      </Alert>

      {rentalsError && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {rentalsError}
        </Alert>
      )}

      {rentalsLoading ? (
        <Box display="flex" alignItems="center" gap={1} py={3}>
          <CircularProgress size={22} />
          <Typography>Loading rentals...</Typography>
        </Box>
      ) : rentals.length === 0 ? (
        <Alert severity="info">
          No rentals are available for SMS messaging. Create a rental first.
        </Alert>
      ) : (
        <>
          <FormControl size="small" sx={{ minWidth: 360, mb: 3 }}>
            <InputLabel id="sms-rental-label">Rental</InputLabel>
            <Select
              labelId="sms-rental-label"
              label="Rental"
              value={rentalId}
              onChange={(event) => setRentalId(String(event.target.value))}
            >
              {rentals.map((rental) => (
                <MenuItem key={rental.id} value={rental.id}>
                  {rentalLabel(rental)}
                </MenuItem>
              ))}
            </Select>
          </FormControl>

          <Paper variant="outlined" sx={{ p: 3, mb: 3 }}>
            <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 1 }}>
              <Typography variant="h6">Contacts</Typography>
              <Button
                variant="contained"
                size="small"
                startIcon={<AddIcon />}
                onClick={() => {
                  setAddError(null);
                  setAddOpen(true);
                }}
              >
                Add contact
              </Button>
            </Stack>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
              A contact only becomes eligible when there is a documented opt-in. Record the opt-in
              here after the consent evidence has been captured and retained.
            </Typography>

            {contactsError && (
              <Alert severity="error" sx={{ mb: 2 }}>
                {contactsError}
              </Alert>
            )}

            {contactsLoading ? (
              <Box display="flex" alignItems="center" gap={1} py={2}>
                <CircularProgress size={20} />
                <Typography>Loading contacts...</Typography>
              </Box>
            ) : (
              <TableContainer sx={{ border: 1, borderColor: 'divider', borderRadius: 1 }}>
                <Table size="small">
                  <TableHead>
                    <TableRow>
                      <TableCell>Name</TableCell>
                      <TableCell>Phone</TableCell>
                      <TableCell>Time zone</TableCell>
                      <TableCell>Consent</TableCell>
                      <TableCell align="right">Actions</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {contacts.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={5}>
                          <Typography variant="body2" color="text.secondary" py={2}>
                            No SMS contacts for this rental yet. Add one to begin.
                          </Typography>
                        </TableCell>
                      </TableRow>
                    ) : (
                      contacts.map((contact) => (
                        <TableRow key={contact.id} hover>
                          <TableCell>{contact.name || '—'}</TableCell>
                          <TableCell sx={{ fontFamily: 'monospace' }}>{contact.phone}</TableCell>
                          <TableCell>{contact.timeZone}</TableCell>
                          <TableCell>
                            <ConsentBadge status={contact.consentStatus} />
                            <Typography variant="caption" color="text.secondary" display="block">
                              {contact.consentSource
                                ? contact.consentSource + ' · ' + formatDateTime(contact.consentCapturedAt)
                                : 'No consent source on file'}
                            </Typography>
                            {contact.optedOutAt && (
                              <Typography variant="caption" color="error" display="block">
                                Opted out {formatDateTime(contact.optedOutAt)}
                              </Typography>
                            )}
                          </TableCell>
                          <TableCell align="right">
                            {consentBusyId === contact.id ? (
                              <CircularProgress size={18} />
                            ) : (
                              <Stack direction="row" spacing={1} justifyContent="flex-end">
                                <Button
                                  size="small"
                                  disabled={contact.consentStatus === 'OPTED_IN'}
                                  onClick={() => void handleConsent(contact, 'OPT_IN')}
                                >
                                  Record opt-in
                                </Button>
                                <Button
                                  size="small"
                                  color="error"
                                  disabled={contact.consentStatus === 'OPTED_OUT'}
                                  onClick={() => void handleConsent(contact, 'OPT_OUT')}
                                >
                                  Record opt-out
                                </Button>
                              </Stack>
                            )}
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </TableContainer>
            )}
          </Paper>

          <Paper variant="outlined" sx={{ p: 3, mb: 3 }}>
            <Typography variant="h6" gutterBottom>
              Send a single message
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
              Send to one contact at a time. If the contact is outside permitted hours or lacks a
              documented opt-in, the server blocks the message and returns the exact reason.
            </Typography>

            <Stack spacing={2}>
              <FormControl size="small" sx={{ minWidth: 360, maxWidth: 480 }}>
                <InputLabel id="sms-contact-label">Contact</InputLabel>
                <Select
                  labelId="sms-contact-label"
                  label="Contact"
                  value={selectedContactId}
                  onChange={(event) => setSelectedContactId(String(event.target.value))}
                >
                  <MenuItem value="">
                    <em>Select a contact</em>
                  </MenuItem>
                  {contacts.map((contact) => (
                    <MenuItem key={contact.id} value={contact.id}>
                      {contactOptionLabel(contact)}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>

              {selectedContact && selectedContact.consentStatus !== 'OPTED_IN' && (
                <Alert severity="warning">
                  This contact is not opted in. The server will block the send and show the exact
                  reason instead of delivering the message.
                </Alert>
              )}

              <TextField
                label="Message"
                multiline
                minRows={4}
                fullWidth
                value={messageBody}
                onChange={(event) => setMessageBody(event.target.value)}
                helperText={
                  segmentInfo.characters +
                  ' characters · ' +
                  segmentInfo.segments +
                  ' segment(s) · ' +
                  segmentInfo.encoding +
                  ' (160 GSM-7 / 70 Unicode characters per segment)'
                }
              />

              {sendFailure && (
                <Alert severity={sendFailure.kind === 'blocked' ? 'warning' : 'error'}>
                  {failureMessage(sendFailure, 'Failed to send the SMS message.')}
                </Alert>
              )}

              <Box>
                <Button
                  variant="contained"
                  onClick={() => void handleSend()}
                  disabled={!selectedContactId || !messageBody.trim() || sending}
                >
                  {sending ? 'Sending...' : 'Send message'}
                </Button>
              </Box>
            </Stack>
          </Paper>

          <Paper variant="outlined" sx={{ p: 3, mb: 3 }}>
            <Typography variant="h6" gutterBottom>
              Bulk campaign
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
              Only contacts with a documented opt-in can be selected. Contacts that cannot receive
              remain visible and disabled with the reason, so the recipient list stays honest.
            </Typography>

            <Stack spacing={2}>
              <TextField
                label="Campaign name (optional)"
                size="small"
                value={campaignName}
                onChange={(event) => setCampaignName(event.target.value)}
                sx={{ maxWidth: 480 }}
              />

              <Box>
                <Stack direction="row" spacing={1} sx={{ mb: 1 }}>
                  <Typography variant="subtitle2" sx={{ flexGrow: 1 }}>
                    Recipients ({optedInSelection.length} selected)
                  </Typography>
                  <Button
                    size="small"
                    onClick={() => setCampaignSelection(optedInContacts.map((contact) => contact.id))}
                    disabled={optedInContacts.length === 0}
                  >
                    Select all opted in
                  </Button>
                  <Button
                    size="small"
                    onClick={() => setCampaignSelection([])}
                    disabled={campaignSelection.length === 0}
                  >
                    Clear
                  </Button>
                </Stack>
                <Box
                  sx={{
                    border: 1,
                    borderColor: 'divider',
                    borderRadius: 1,
                    maxHeight: 320,
                    overflowY: 'auto',
                    p: 1,
                  }}
                >
                  {contacts.length === 0 ? (
                    <Typography variant="body2" color="text.secondary" sx={{ p: 1 }}>
                      No contacts to select for this rental.
                    </Typography>
                  ) : (
                    contacts.map((contact, index) => (
                      <Box key={contact.id}>
                        {index > 0 && <Divider />}
                        <Box sx={{ py: 0.5 }}>
                          <FormControlLabel
                            disabled={contact.consentStatus !== 'OPTED_IN'}
                            control={
                              <Checkbox
                                size="small"
                                checked={
                                  contact.consentStatus === 'OPTED_IN' &&
                                  campaignSelection.indexOf(contact.id) >= 0
                                }
                                onChange={() => toggleCampaignContact(contact)}
                              />
                            }
                            label={contactName(contact) + ' — ' + contact.phone}
                          />
                          <Typography
                            variant="caption"
                            display="block"
                            sx={{ ml: 4 }}
                            color={contact.consentStatus === 'OPTED_OUT' ? 'error' : 'text.secondary'}
                          >
                            {contact.consentStatus === 'OPTED_IN'
                              ? 'Eligible: documented opt-in on file.'
                              : contact.consentStatus === 'OPTED_OUT'
                                ? 'Cannot receive: replied STOP — blocked (OPTED_OUT).'
                                : 'Cannot receive: no documented opt-in — blocked (NO_CONSENT).'}
                          </Typography>
                        </Box>
                      </Box>
                    ))
                  )}
                </Box>
              </Box>

              <TextField
                label="Campaign message"
                multiline
                minRows={3}
                fullWidth
                value={campaignBody}
                onChange={(event) => setCampaignBody(event.target.value)}
                helperText={campaignBodyCharacters + ' characters'}
              />

              {campaignFailure && <Alert severity="error">{campaignFailure}</Alert>}

              <Box>
                <Button
                  variant="contained"
                  onClick={() => void handleCampaignSend()}
                  disabled={
                    optedInSelection.length === 0 || !campaignBody.trim() || campaignSubmitting
                  }
                >
                  {campaignSubmitting
                    ? 'Sending campaign...'
                    : 'Send campaign to ' + optedInSelection.length + ' opted-in contact(s)'}
                </Button>
              </Box>
            </Stack>

            {campaignResult && (
              <Box sx={{ mt: 3 }}>
                <Typography variant="subtitle1" gutterBottom>
                  Campaign results
                </Typography>
                <Stack direction="row" spacing={1} flexWrap="wrap" sx={{ mb: 2 }}>
                  <Chip label={'Recipients ' + campaignResult.campaign.recipientCount} />
                  <Chip
                    color="success"
                    label={'Sent ' + campaignResult.campaign.sentCount}
                  />
                  <Chip
                    color="warning"
                    label={'Blocked ' + campaignResult.campaign.blockedCount}
                  />
                  <Chip color="error" label={'Failed ' + campaignResult.campaign.failedCount} />
                </Stack>
                <TableContainer sx={{ border: 1, borderColor: 'divider', borderRadius: 1 }}>
                  <Table size="small">
                    <TableHead>
                      <TableRow>
                        <TableCell>Recipient</TableCell>
                        <TableCell>Status</TableCell>
                        <TableCell>Reason</TableCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {campaignResult.results.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={3}>
                            <Typography variant="body2" color="text.secondary" py={1}>
                              The campaign returned no recipient results.
                            </Typography>
                          </TableCell>
                        </TableRow>
                      ) : (
                        campaignResult.results.map((result) => {
                          const contact = contactById.get(result.contactId);
                          return (
                            <TableRow key={result.contactId}>
                              <TableCell>
                                {contact ? contactName(contact) + ' — ' + contact.phone : result.contactId}
                              </TableCell>
                              <TableCell>
                                <Chip
                                  size="small"
                                  color={resultChipColor(result.status)}
                                  label={result.status}
                                />
                              </TableCell>
                              <TableCell>
                                {result.reason
                                  ? describeResultReason(result.reason)
                                  : result.status.toUpperCase() === 'SENT'
                                    ? 'Accepted by the SMS provider.'
                                    : '—'}
                              </TableCell>
                            </TableRow>
                          );
                        })
                      )}
                    </TableBody>
                  </Table>
                </TableContainer>
              </Box>
            )}
          </Paper>

          <Paper variant="outlined" sx={{ p: 3 }}>
            <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 2 }}>
              <Typography variant="h6">Campaign history</Typography>
              <Button size="small" onClick={() => void loadCampaigns()} disabled={campaignsLoading}>
                {campaignsLoading ? 'Refreshing...' : 'Refresh'}
              </Button>
            </Stack>

            {campaignsError && (
              <Alert severity="error" sx={{ mb: 2 }}>
                {campaignsError}
              </Alert>
            )}

            <TableContainer sx={{ border: 1, borderColor: 'divider', borderRadius: 1 }}>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>Campaign</TableCell>
                    <TableCell>Created</TableCell>
                    <TableCell align="right">Recipients</TableCell>
                    <TableCell align="right">Sent</TableCell>
                    <TableCell align="right">Blocked</TableCell>
                    <TableCell align="right">Failed</TableCell>
                    <TableCell>Status</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {campaigns.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={7}>
                        <Typography variant="body2" color="text.secondary" py={2}>
                          {campaignsLoading ? 'Loading campaigns...' : 'No SMS campaigns yet.'}
                        </Typography>
                      </TableCell>
                    </TableRow>
                  ) : (
                    campaigns.map((campaign) => (
                      <TableRow key={campaign.id} hover>
                        <TableCell>
                          <Typography variant="body2">{campaign.name || campaign.id}</Typography>
                          <Typography variant="caption" color="text.secondary" display="block">
                            {campaign.body.length > 60
                              ? campaign.body.slice(0, 60) + '...'
                              : campaign.body}
                          </Typography>
                        </TableCell>
                        <TableCell>{formatDateTime(campaign.createdAt)}</TableCell>
                        <TableCell align="right">{campaign.recipientCount}</TableCell>
                        <TableCell align="right">{campaign.sentCount}</TableCell>
                        <TableCell align="right">{campaign.blockedCount}</TableCell>
                        <TableCell align="right">{campaign.failedCount}</TableCell>
                        <TableCell>
                          <Chip
                            size="small"
                            color={campaignChipColor(campaign.status)}
                            label={campaign.status}
                          />
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </TableContainer>
          </Paper>
        </>
      )}

      <Dialog open={addOpen} onClose={() => setAddOpen(false)} fullWidth maxWidth="sm">
        <DialogTitle>Add SMS contact</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ mt: 1 }}>
            <Alert severity="info">
              Consent language must be retained. Save the exact disclosure the contact agreed to,
              such as the signed lease clause or the web-form text, and be able to produce it later.
            </Alert>
            <Typography variant="body2" color="text.secondary">
              Adding a contact does not by itself prove consent. Record an opt-in only after the
              documented evidence exists.
            </Typography>

            {addError && <Alert severity="error">{addError}</Alert>}

            <TextField
              label="Phone number"
              required
              fullWidth
              value={addForm.phone}
              onChange={(event) =>
                setAddForm((current) => ({ ...current, phone: event.target.value }))
              }
              helperText="E.164 format, including the country code, for example +15551234567."
            />
            <TextField
              label="Name (optional)"
              fullWidth
              value={addForm.name}
              onChange={(event) =>
                setAddForm((current) => ({ ...current, name: event.target.value }))
              }
            />
            <FormControl fullWidth size="small">
              <InputLabel id="sms-time-zone-label">Time zone</InputLabel>
              <Select
                labelId="sms-time-zone-label"
                label="Time zone"
                value={addForm.timeZone}
                onChange={(event) =>
                  setAddForm((current) => ({ ...current, timeZone: String(event.target.value) }))
                }
              >
                {TIME_ZONES.map((zone) => (
                  <MenuItem key={zone} value={zone}>
                    {zone}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
            <TextField
              label="Consent source (optional)"
              fullWidth
              value={addForm.consentSource}
              onChange={(event) =>
                setAddForm((current) => ({ ...current, consentSource: event.target.value }))
              }
              helperText="Where the opt-in came from, for example SIGNED_LEASE or WEB_FORM."
            />
            <TextField
              label="Consent text (optional)"
              fullWidth
              multiline
              minRows={2}
              value={addForm.consentText}
              onChange={(event) =>
                setAddForm((current) => ({ ...current, consentText: event.target.value }))
              }
              helperText="Paste the exact language the contact agreed to."
            />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setAddOpen(false)} disabled={addSubmitting}>
            Cancel
          </Button>
          <Button
            variant="contained"
            onClick={() => void handleAddContact()}
            disabled={addSubmitting || !addForm.phone.trim()}
          >
            {addSubmitting ? 'Adding...' : 'Add contact'}
          </Button>
        </DialogActions>
      </Dialog>

      <Snackbar
        open={toast.open}
        autoHideDuration={6000}
        onClose={closeToast}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert onClose={closeToast} severity={toast.severity} variant="filled" sx={{ width: '100%' }}>
          {toast.message}
        </Alert>
      </Snackbar>
    </Box>
  );
};

export default BulkSmsPage;
