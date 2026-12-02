import React, { useState } from 'react';
import { Box, Tab, Tabs } from '@mui/material';
import PaymentHistory from '../components/PaymentHistory';
import AnalyticsDashboard from '../components/AnalyticsDashboard';
// Assume existing imports for other tabs: PropertiesTab, TenantsTab, etc.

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
      <Box sx={{ borderBottom: 1, borderColor: 'divider' }}>
        <Tabs value={value} onChange={handleChange} aria-label="dashboard tabs">
          {/* Existing tabs */}
          <Tab label="Properties" {...a11yProps(0)} />
          <Tab label="Tenants" {...a11yProps(1)} />
          {/* ... other existing tabs */}
          
          {/* New Payments tab */}
          <Tab label="Payments" {...a11yProps(3)} />
          <Tab label="Analytics" {...a11yProps(4)} />
        </Tabs>
      </Box>
      
      <TabPanel value={value} index={0}>
        {/* Existing Properties content */}
        Properties Tab Content
      </TabPanel>
      
      <TabPanel value={value} index={1}>
        {/* Existing Tenants content */}
        Tenants Tab Content
      </TabPanel>
      
      {/* ... other existing panels */}
      
      {/* New Payments panel */}
      <TabPanel value={value} index={3}>
        <PaymentHistory />
      </TabPanel>

      <TabPanel value={value} index={4}>
        <AnalyticsDashboard />
      </TabPanel>
    </Box>
  );
};

export default Dashboard;
