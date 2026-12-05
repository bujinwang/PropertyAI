import React from 'react';
import { View, StyleSheet } from 'react-native';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import linking from './linking';
import { RootStackParamList } from './types';
import { MainTabNavigator } from './MainTabNavigator';
import { navigationRef } from './navigationUtils';
import { useAuth } from '@/contexts';
import { LoginScreen } from '@/screens/auth/LoginScreen';
import { ForgotPasswordScreen } from '@/screens/auth/ForgotPasswordScreen';
import { RegisterScreen } from '@/screens/auth/RegisterScreen';
import { ResetPasswordScreen } from '@/screens/auth/ResetPasswordScreen';
import { MFASetupScreen } from '@/screens/auth/MFASetupScreen';
import { LoadingIndicator } from '@/components/ui/LoadingIndicator';
import AIGuidedSetupWizardScreen from '@/screens/AIGuidedSetupWizardScreen';
import PublicListingScreen from '@/screens/PublicListingScreen';
import { MLInsightsScreen } from '@/screens/MLInsightsScreen';

import PropertyDetailScreen from '@/screens/PropertyDetailScreen';
import UnitDetailScreen from '@/screens/UnitDetailScreen';
import ChatDetailScreen from '@/screens/ChatDetailScreen';
import SettingsScreen from '@/screens/SettingsScreen';
import MaintenanceRequestsScreen from '@/screens/MaintenanceRequestsScreen';
import { FinancialDashboardScreen } from '@/screens/FinancialDashboardScreen';
import { RentPaymentScreen } from '@/screens/RentPaymentScreen';
// Full-screen flows that live outside the bottom-tab tree.
import ApplicationScreen from '@/screens/ApplicationScreen';
import AdminDashboardScreen from '@/screens/AdminDashboardScreen';
import { DataPrivacyComplianceScreen } from '@/screens/DataPrivacyComplianceScreen';
import TenantDashboardScreen from '@/screens/TenantDashboardScreen';
import { VisitorManagementScreen } from '@/screens/VisitorManagementScreen';
import { PaymentMethodScreen } from '@/screens/PaymentMethodScreen';
// Property / listing flows. These are also registered in their own nested
// stacks (PropertyStackNavigator / ListingStackNavigator); the root entries
// below are cross-tree entry points so that a `navigate()` issued from a tab
// that does not own that stack (e.g. Home, PropertyDetail) still resolves.
import { PropertyFormScreen } from '@/screens/PropertyFormScreen';
import UnitListScreen from '@/screens/UnitListScreen';
import UnitFormScreen from '@/screens/UnitFormScreen';
import CreateListingScreen from '@/screens/CreateListingScreen';
// Public (unauthenticated) property details, opened from PublicListing.
import PropertyDetailsScreen from '@/screens/PropertyDetailsScreen';

const Stack = createNativeStackNavigator<RootStackParamList>();

export function RootNavigator() {
  const { isAuthenticated, isLoading } = useAuth();

  if (isLoading) {
    return (
      <View style={styles.loadingContainer}>
        <LoadingIndicator size="large" />
      </View>
    );
  }

  console.log('RootNavigator - isAuthenticated:', isAuthenticated, 'isLoading:', isLoading);

  return (
    <NavigationContainer ref={navigationRef} linking={linking}>
      <Stack.Navigator
        screenOptions={{
          headerShown: false,
        }}
        initialRouteName={isAuthenticated ? 'Main' : 'PublicListing'}
      >
        {isAuthenticated ? (
          // Authenticated screens
          <>
            <Stack.Screen name="Main" component={MainTabNavigator} />
            <Stack.Screen
              name="AIGuidedSetupWizard"
              component={AIGuidedSetupWizardScreen}
            />
            <Stack.Screen
              name="PropertyDetail"
              component={PropertyDetailScreen}
              options={{ headerShown: true, title: 'Property Details' }}
            />
            <Stack.Screen
              name="UnitDetail"
              component={UnitDetailScreen}
              options={{ headerShown: true, title: 'Unit Details' }}
            />
            <Stack.Screen
              name="ChatDetail"
              component={ChatDetailScreen}
              options={{ headerShown: true, title: 'Chat' }}
            />
            <Stack.Screen
              name="Settings"
              component={SettingsScreen}
              options={{ headerShown: true, title: 'Settings' }}
            />
            <Stack.Screen
              name="TwoFactorAuth"
              component={MFASetupScreen}
              options={{ headerShown: true, title: 'Two-Factor Authentication' }}
            />
            <Stack.Screen
              name="MLInsights"
              component={MLInsightsScreen}
              options={{ headerShown: false }}
            />
            {/* Cross-tab entry points. These routes exist so that
                navigation.navigate('Payments' | 'Maintenance' | 'Dashboard')
                resolves outside the bottom-tab tree (the tab bar only carries
                the names in MainTabParamList). Each points at the closest real
                screen that already exists in propertyapp. */}
            <Stack.Screen
              name="Dashboard"
              component={FinancialDashboardScreen}
              options={{ headerShown: true, title: 'Dashboard' }}
            />
            <Stack.Screen
              name="Maintenance"
              component={MaintenanceRequestsScreen}
              options={{ headerShown: true, title: 'Maintenance' }}
            />
            <Stack.Screen
              name="Payments"
              component={RentPaymentScreen}
              options={{ headerShown: true, title: 'Payments' }}
            />

            {/* Full-screen flows that are not part of the bottom tabs. */}
            <Stack.Screen
              name="Application"
              component={ApplicationScreen}
              options={{ headerShown: true, title: 'Apply' }}
            />
            <Stack.Screen
              name="AdminDashboard"
              component={AdminDashboardScreen}
              options={{ headerShown: true, title: 'Admin' }}
            />
            <Stack.Screen
              name="DataPrivacyCompliance"
              component={DataPrivacyComplianceScreen}
              options={{ headerShown: true, title: 'Privacy & Compliance' }}
            />
            <Stack.Screen
              name="TenantDashboard"
              component={TenantDashboardScreen}
              options={{ headerShown: false }}
            />
            <Stack.Screen
              name="VisitorManagement"
              component={VisitorManagementScreen}
              options={{ headerShown: true, title: 'Visitors' }}
            />
            <Stack.Screen
              name="PaymentMethods"
              component={PaymentMethodScreen}
              options={{ headerShown: true, title: 'Payment Methods' }}
            />

            {/* Property / listing flow entry points (see import comment). */}
            <Stack.Screen
              name="PropertyForm"
              component={PropertyFormScreen}
              options={{ headerShown: true, title: 'Property' }}
            />
            <Stack.Screen
              name="UnitList"
              component={UnitListScreen}
              options={{ headerShown: true, title: 'Units' }}
            />
            <Stack.Screen
              name="UnitForm"
              component={UnitFormScreen}
              options={{ headerShown: true, title: 'Unit' }}
            />
            <Stack.Screen
              name="CreateListing"
              component={CreateListingScreen}
              options={{ headerShown: true, title: 'Create Listing' }}
            />
          </>
        ) : (
          // Auth screens
          <>
            <Stack.Screen name="PublicListing" component={PublicListingScreen} />
            {/* Property details for logged-out browsers. Registered on the
                unauthenticated branch so tapping a public listing resolves. */}
            <Stack.Screen
              name="PropertyDetails"
              component={PropertyDetailsScreen}
              options={{ headerShown: true, title: 'Property Details' }}
            />
            <Stack.Screen name="Login" component={LoginScreen} />
            <Stack.Screen name="Register" component={RegisterScreen} />
            <Stack.Screen name="MFASetup" component={MFASetupScreen} />
            <Stack.Screen name="ForgotPassword" component={ForgotPasswordScreen} />
            <Stack.Screen name="ResetPassword" component={ResetPasswordScreen} />
          </>
        )}
      </Stack.Navigator>
    </NavigationContainer>
  );
}

const styles = StyleSheet.create({
  loadingContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
