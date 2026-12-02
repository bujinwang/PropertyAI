import React, { useState } from 'react';
import { Box, Tab, Tabs, Typography } from '@mui/material';
import { GridLegacy as Grid } from '@mui/material';
import PaymentHistory from '../components/PaymentHistory';
import AnalyticsDashboard from '../components/AnalyticsDashboard';
import VacantUnitsSummary from '../components/VacantUnitsSummary';
import MaintenanceRequestsList from '../components/MaintenanceRequestsList';
import OverdueAlerts from '../components/OverdueAlerts';

interface TabPanelProps {
  children?: React.ReactNode;
  value: number;
  index: number;
}

function TabPanel({ children, value, index, ...other }: TabPanelProps) {
  return (
    <div
      role="tabpanel"
      hidden={value !== index}
      id={`dashboard-tabpanel-${index}`}
      aria-labelledby={`dashboard-tab-${index}`}
      {...other}
    >
      {value === index && <Box sx={{ p: 3 }}>{children}</Box>}
    </div>
  );
}

function a11yProps(index: number) {
  return {
    id: `dashboard-tab-${index}`,
    'aria-controls': `dashboard-tabpanel-${index}`,
  };
}

const Dashboard = () => {
  const [value, setValue] = useState(0);

  const handleChange = (_event: React.SyntheticEvent, newValue: number) => {
    setValue(newValue);
  };

  return (
    <Box sx={{ width: '100%' }}>
      <Box sx={{ mb: 2 }}>
        <Typography variant="h4" component="h1" gutterBottom>
          Dashboard
        </Typography>
        <Typography variant="body1" color="text.secondary">
          Vacancies, maintenance requests and overdue payments at a glance
        </Typography>
      </Box>

      <Box sx={{ borderBottom: 1, borderColor: 'divider' }}>
        <Tabs value={value} onChange={handleChange} aria-label="dashboard tabs">
          <Tab label="Overview" {...a11yProps(0)} />
          <Tab label="Payments" {...a11yProps(1)} />
          <Tab label="Analytics" {...a11yProps(2)} />
        </Tabs>
      </Box>

      <TabPanel value={value} index={0}>
        <Grid container spacing={3}>
          <Grid item xs={12} md={4}>
            <VacantUnitsSummary />
          </Grid>
          <Grid item xs={12} md={4}>
            <MaintenanceRequestsList />
          </Grid>
          <Grid item xs={12} md={4}>
            <OverdueAlerts />
          </Grid>
        </Grid>
      </TabPanel>

      <TabPanel value={value} index={1}>
        <PaymentHistory />
      </TabPanel>

      <TabPanel value={value} index={2}>
        <AnalyticsDashboard />
      </TabPanel>
    </Box>
  );
};

export default Dashboard;
