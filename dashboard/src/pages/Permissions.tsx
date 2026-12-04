import React from 'react';
import { Box, Typography, Alert } from '@mui/material';
import PermissionMatrix from '../components/PermissionMatrix';

const Permissions: React.FC = () => (
  <Box>
    <Typography variant="h5" gutterBottom>
      Permissions
    </Typography>
    <Alert severity="info" sx={{ mb: 2 }}>
      Edit a role's permissions directly from the matrix. Permission names follow the
      <code> resource:action </code> convention.
    </Alert>
    <PermissionMatrix editable />
  </Box>
);

export default Permissions;
