import React, { useState } from 'react';
import { Box, Button, Paper, Snackbar, Typography } from '@mui/material';
import SendIcon from '@mui/icons-material/Send';
import UserInvitationDialog from '../components/UserInvitation';

const Invitations: React.FC = () => {
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  return (
    <Box>
      <Box display="flex" justifyContent="space-between" alignItems="center" mb={2}>
        <Typography variant="h5">Invitations</Typography>
        <Button variant="contained" startIcon={<SendIcon />} onClick={() => setOpen(true)}>
          Invite User
        </Button>
      </Box>
      <Paper sx={{ p: 3 }}>
        <Typography variant="body1" gutterBottom>
          Invite teammates by email. The invitation is valid for seven days and can be
          resent or cancelled from the invitation dialog.
        </Typography>
        <Typography variant="body2" color="text.secondary">
          Invitees set their own password from the emailed link; no password is ever sent
          by email.
        </Typography>
      </Paper>
      <UserInvitationDialog
        open={open}
        onClose={() => setOpen(false)}
        onSubmitSuccess={() => setNotice('Invitation sent')}
      />
      <Snackbar
        open={Boolean(notice)}
        autoHideDuration={4000}
        onClose={() => setNotice(null)}
        message={notice ?? ''}
      />
    </Box>
  );
};

export default Invitations;
