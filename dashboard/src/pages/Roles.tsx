import React, { useState } from 'react';
import { Box, Button, Snackbar, Typography } from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import RoleList from '../components/RoleList';
import RoleForm from '../components/RoleForm';
import { Role } from '../services/dashboardService';

const Roles: React.FC = () => {
  const [formOpen, setFormOpen] = useState(false);
  const [editingRole, setEditingRole] = useState<Role | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const openCreate = () => {
    setEditingRole(null);
    setFormOpen(true);
  };

  const handleSuccess = () => {
    setNotice(editingRole ? 'Role updated' : 'Role created');
    setReloadKey((key) => key + 1);
  };

  return (
    <Box>
      <Box display="flex" justifyContent="space-between" alignItems="center" mb={2}>
        <Typography variant="h5">Roles</Typography>
        <Button variant="contained" startIcon={<AddIcon />} onClick={openCreate}>
          Add Role
        </Button>
      </Box>
      <RoleList
        key={reloadKey}
        selectable
        onCreate={openCreate}
        onEdit={(role) => {
          setEditingRole(role);
          setFormOpen(true);
        }}
      />
      <RoleForm
        open={formOpen}
        onClose={() => setFormOpen(false)}
        onSubmitSuccess={handleSuccess}
        isEdit={Boolean(editingRole)}
        roleId={editingRole?.id}
        initialValues={
          editingRole
            ? {
                name: editingRole.name,
                description: editingRole.description,
                level: editingRole.level,
                permissions: editingRole.permissions,
                customPermissions: editingRole.customPermissions,
              }
            : undefined
        }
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

export default Roles;
