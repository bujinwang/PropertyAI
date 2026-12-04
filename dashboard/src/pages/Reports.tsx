import React from 'react';
import { Box, Card, CardActionArea, CardContent, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';

const reports = [
  {
    title: 'Financial Reports',
    description: 'Income statements, rent roll and exportable financial summaries.',
    to: '/financial-reports',
  },
  {
    title: 'Analytics Dashboard',
    description: 'Portfolio occupancy, revenue and maintenance trends.',
    to: '/analytics-dashboard',
  },
  {
    title: 'Overdue Payments',
    description: 'Tenants with balances past due, sorted by days overdue.',
    to: '/overdue-payments',
  },
];

const Reports: React.FC = () => (
  <Box>
    <Typography variant="h5" gutterBottom>
      Reports
    </Typography>
    <Typography variant="body2" color="text.secondary" paragraph>
      Operational reporting is split across the existing report screens.
    </Typography>
    <Box display="grid" gridTemplateColumns="repeat(auto-fit, minmax(260px, 1fr))" gap={2}>
      {reports.map((report) => (
          <Card>
            <CardActionArea component={RouterLink} to={report.to} sx={{ height: '100%' }}>
              <CardContent>
                <Typography variant="h6" gutterBottom>
                  {report.title}
                </Typography>
                <Typography variant="body2" color="text.secondary">
                  {report.description}
                </Typography>
              </CardContent>
            </CardActionArea>
          </Card>
      ))}
    </Box>
  </Box>
);

export default Reports;
