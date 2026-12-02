import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { RouteProp } from '@react-navigation/native';
import type { UserRole } from '@/types/auth';

export type RootStackParamList = {
  // ── Live tree: routes registered by RootNavigator (the active navigator,
  // reached from App.tsx → RootNavigator). Keep these in sync with
  // RootNavigator.tsx; screens navigate to them via useNavigation<...>().
  Main: undefined;
  /**
   * `isFirstLogin` / `role` / `portfolioSize` let a caller pre-seed the wizard.
   * All optional, so the existing bare `navigate('AIGuidedSetupWizard')` calls
   * keep working; the screen falls back to the auth context when absent.
   */
  AIGuidedSetupWizard:
    | {
        isFirstLogin?: boolean;
        role?: UserRole;
        portfolioSize?: { properties: number; units: number };
      }
    | undefined;
  ChatDetail: {
    conversationId?: string;
    rentalId?: string;
    unitId?: string;
    // Direct-chat entry points (InboxScreen / ConversationDetailScreen)
    // address a conversation by chat id + display name.
    chatId?: string;
    recipientName?: string;
  };
  // ── Cross-tree flow entry points registered by RootNavigator.tsx. Routes
  // that also belong to a nested stack (PropertyForm, UnitList, ...) are
  // registered on the root stack as well: the root stack is an ancestor of
  // every tab, so that is what lets `navigate('X')` from a screen outside the
  // owning tab's stack resolve at runtime instead of being a silent no-op.
  AdminDashboard: undefined;
  DataPrivacyCompliance: undefined;
  PaymentMethods: undefined;
  Application: { unitId: string };
  Dashboard: undefined;
  Maintenance: undefined;
  Payments: undefined;
  TwoFactorAuth: undefined;

  // ── Legacy declarations. These route names are no longer navigated to — the
  // dead call sites were repointed to real routes or removed outright — but
  // the declarations are kept because screens still derive their navigation
  // prop types from them. Declaring a name here does NOT register a route.
  UserManagement: undefined;
  SystemSettings: undefined;
  Analytics: undefined;
  DataExport: undefined;
  AITraining: undefined;
  APIKeys: undefined;
  EditProfile: undefined;
  Support: undefined;
  About: undefined;
  AddProperty: undefined;
  Tasks: undefined;
  Messages: undefined;
  Reports: undefined;
  NotificationSettings: undefined;
  ChangePassword: undefined;
  ScheduleTour: { rentalId: string };

  // Auth Stack
  Login: undefined;
  Register: undefined;
  /**
   * Post-registration MFA enrolment. Registered on the unauthenticated branch
   * of RootNavigator (same flow as Login/Register).
   */
  MFASetup: undefined;
  ForgotPassword: undefined;
  /**
   * Carries the reset token handed over by ForgotPasswordScreen
   * (`navigate('ResetPassword', { token })`). ResetPasswordScreen reads
   * `route.params.token`.
   */
  ResetPassword: { token: string };

  // Public (unauthenticated) entry
  PublicListing: { listingId?: string } | undefined;

  // Main App Stack
  MainTabs: undefined;
  
  // Property/Rental Management (Updated for unified model)
  RentalList: undefined;
  RentalDetail: { rentalId: string };
  RentalForm: { rentalId?: string };
  
  // Legacy routes (for backward compatibility)
  PropertyList: undefined;
  PropertyDetail: { propertyId: string };
  // `PropertyForm` is the generic property/rental creation form. It is declared
  // with an optional params object so "Add Property" can navigate to it with no
  // params at all (`propertyId` is only present when editing).
  PropertyForm: { propertyId?: string } | undefined;
  
  UnitList: { propertyId?: string; propertyName?: string };
  UnitDetail: { unitId: string };
  UnitForm: { unitId?: string; propertyId?: string };
  
  ListingList: undefined;
  ListingDetail: { listingId: string };
  ListingForm: { listingId?: string };
  // Listings are created from a property/unit context, so the params carry the
  // owning ids. They are optional so an "empty" create still type-checks.
  CreateListing: { unitId?: string; propertyId?: string };
  
  // Tenant Management
  TenantList: undefined;
  TenantDetail: { tenantId: string };
  TenantForm: { tenantId?: string };
  TenantDashboard: undefined;
  
  // Application Management
  ApplicationList: undefined;
  ApplicationDetail: { applicationId: string };
  ApplicationForm: { applicationId?: string };
  
  // Maintenance
  MaintenanceList: undefined;
  MaintenanceDetail: { maintenanceId: string };
  MaintenanceForm: { maintenanceId?: string };
  
  // Financial
  FinancialDashboard: undefined;
  PaymentList: undefined;
  PaymentDetail: { paymentId: string };
  
  // Settings
  Settings: undefined;
  Profile: undefined;
  
  // Visitor & Delivery Management
  VisitorManagement: undefined;
  VisitorDetail: { visitorId: string };
  VisitorForm: { visitorId?: string };
  DeliveryTracking: undefined;
  DeliveryDetail: { deliveryId: string };
  
  // ML Insights
  MLInsights: undefined;
  
  // Legacy compatibility - keeping old property details route
  PropertyDetails: { propertyId: string };
};

/**
 * The bottom-tab routes registered by MainTabNavigator.
 *
 * `MainTabParamList` was previously imported by both MainTabNavigator and (the
 * now-deleted) AppNavigator but defined nowhere. It mirrors the <Tab.Screen>
 * names actually rendered in MainTabNavigator.tsx: Home, Properties, Messages,
 * Profile are always present; ManageListings, Maintenance and Admin are
 * role-conditional (rendered only for propertyManager / admin).
 */
export type MainTabParamList = {
  Home: undefined;
  Properties: undefined;
  Messages: undefined;
  ManageListings: undefined;
  Maintenance: undefined;
  Admin: undefined;
  Profile: undefined;
};

/**
 * Param lists for the nested stack navigators mounted inside the bottom tabs.
 *
 * Each nested stack registers its own routes, so it must NOT be typed with
 * RootStackParamList — doing so produces TS2322/TS2820 because e.g.
 * 'MaintenanceRequests' is not a root route. Keeping these definitions in
 * types.ts (rather than in the navigator files) lets both the navigator and its
 * member screens import them without a circular dependency.
 */
export type ListingStackParamList = {
  ManageListings: undefined;
  EditListing: { listingId: string };
  CreateListing: { unitId?: string; propertyId?: string };
};

export type MaintenanceStackParamList = {
  MaintenanceRequests: undefined;
  MaintenanceRequestDetails: { requestId: string };
};

// Navigation props for screens
export type NavigationProps<T extends keyof RootStackParamList> = {
  navigation: NativeStackNavigationProp<RootStackParamList, T>;
  route: RouteProp<RootStackParamList, T>;
};

// The React Navigation global type augmentation lives in
// `src/types/react-navigation.d.ts` (a declaration file, where the `namespace`
// syntax used for module augmentation is exempt from
// `@typescript-eslint/no-namespace`).

// Screen-specific navigation prop types
export type RentalListNavigationProp = NativeStackNavigationProp<RootStackParamList, 'RentalList'>;
export type RentalDetailNavigationProp = NativeStackNavigationProp<RootStackParamList, 'RentalDetail'>;
export type RentalFormNavigationProp = NativeStackNavigationProp<RootStackParamList, 'RentalForm'>;

// Tenant navigation prop types
export type TenantDashboardNavigationProp = NativeStackNavigationProp<RootStackParamList, 'TenantDashboard'>;
export type TenantListNavigationProp = NativeStackNavigationProp<RootStackParamList, 'TenantList'>;
export type TenantDetailNavigationProp = NativeStackNavigationProp<RootStackParamList, 'TenantDetail'>;
export type TenantFormNavigationProp = NativeStackNavigationProp<RootStackParamList, 'TenantForm'>;

// Visitor management navigation prop types
export type VisitorManagementNavigationProp = NativeStackNavigationProp<RootStackParamList, 'VisitorManagement'>;
export type VisitorDetailNavigationProp = NativeStackNavigationProp<RootStackParamList, 'VisitorDetail'>;
export type VisitorFormNavigationProp = NativeStackNavigationProp<RootStackParamList, 'VisitorForm'>;
export type DeliveryTrackingNavigationProp = NativeStackNavigationProp<RootStackParamList, 'DeliveryTracking'>;
export type DeliveryDetailNavigationProp = NativeStackNavigationProp<RootStackParamList, 'DeliveryDetail'>;

// Legacy navigation prop types (for backward compatibility)
export type PropertyListNavigationProp = NativeStackNavigationProp<RootStackParamList, 'PropertyList'>;
export type PropertyDetailNavigationProp = NativeStackNavigationProp<RootStackParamList, 'PropertyDetail'>;
export type PropertyFormNavigationProp = NativeStackNavigationProp<RootStackParamList, 'PropertyForm'>;
