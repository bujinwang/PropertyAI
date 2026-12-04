import React, { useEffect, useState } from 'react';
import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  InputLabel,
  MenuItem,
  Select,
  Snackbar,
  Alert,
  TextField,
  Typography,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import UserList from '../components/UserList';
import UserProfile from '../components/UserProfile';
import { dashboardService, Role } from '../services/dashboardService';

interface CreateUserDialogProps {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}

const CreateUserDialog: React.FC<CreateUserDialogProps> = ({ open, onClose, onCreated }) => {
  const [roles, setRoles] = useState<Role[]>([]);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [roleId, setRoleId] = useState('');
  const [status, setStatus] = useState<'active' | 'inactive' | 'suspended'>('active');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    dashboardService
      .getRoles(1, 100)
      .then((response) => setRoles(response.data))
      .catch(() => setRoles([]));
  }, [open]);

  const reset = () => {
    setName('');
    setEmail('');
    setPhone('');
    setRoleId('');
    setStatus('active');
    setError(null);
  };

  const handleSubmit = async () => {
    setSaving(true);
    setError(null);
    try {
      await dashboardService.createUser({ name, email, phone, roleId, status });
      reset();
      onCreated();
      onClose();
    } catch (err: any) {
      setError(err?.response?.data?.message || err?.response?.data?.error || 'Failed to create user');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>Add User</DialogTitle>
      <DialogContent dividers>
        <Box display="flex" flexDirection="column" gap={2} mt={1}>
          {error && <Alert severity="error">{error}</Alert>}
          <TextField label="Full name" value={name} onChange={(e) => setName(e.target.value)} required />
          <TextField
            label="Email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
          <TextField label="Phone" value={phone} onChange={(e) => setPhone(e.target.value)} />
          <FormControl fullWidth>
            <InputLabel id="create-user-role">Role</InputLabel>
            <Select
              labelId="create-user-role"
              label="Role"
              value={roleId}
              onChange={(e) => setRoleId(e.target.value)}
            >
              {roles.map((role) => (
                <MenuItem key={role.id} value={role.id}>
                  {role.name}
                </MenuItem>
              ))}
            </Select>
          </FormControl>
          <FormControl fullWidth>
            <InputLabel id="create-user-status">Status</InputLabel>
            <Select
              labelId="create-user-status"
              label="Status"
              value={status}
              onChange={(e) => setStatus(e.target.value as typeof status)}
            >
              <MenuItem value="active">Active</MenuItem>
              <MenuItem value="inactive">Inactive</MenuItem>
              <MenuItem value="suspended">Suspended</MenuItem>
            </Select>
          </FormControl>
          <Typography variant="caption" color="text.secondary">
            New accounts receive no password; the user must complete a password reset before
            signing in.
          </Typography>
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={saving}>
          Cancel
        </Button>
        <Button variant="contained" onClick={handleSubmit} disabled={saving || !name || !email}>
          Create user
        </Button>
      </DialogActions>
    </Dialog>
  );
};

const Users: React.FC = () => {
  const [profileOpen, setProfileOpen] = useState(false);
  const [editingUserId, setEditingUserId] = useState<string | undefined>();
  const [createOpen, setCreateOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const notify = (message: string) => {
    setNotice(message);
    setReloadKey((key) => key + 1);
  };

  return (
    <Box>
      <Box display="flex" justifyContent="space-between" alignItems="center" mb={2}>
        <Typography variant="h5">Users</Typography>
        <Button variant="contained" startIcon={<AddIcon />} onClick={() => setCreateOpen(true)}>
          Add User
        </Button>
      </Box>
      <UserList
        key={reloadKey}
        selectable
        onCreate={() => setCreateOpen(true)}
        onEdit={(user) => {
          setEditingUserId(user.id);
          setProfileOpen(true);
        }}
      />
      <UserProfile
        open={profileOpen}
        userId={editingUserId}
        onClose={() => setProfileOpen(false)}
        onSubmitSuccess={() => notify('User updated')}
      />
      <CreateUserDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={() => notify('User created')}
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

export default Users;
