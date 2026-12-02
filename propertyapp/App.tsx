// Import web polyfills first to ensure compatibility
import './src/utils/webPolyfills';

import React from 'react';
import { StatusBar } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { enableScreens } from 'react-native-screens';
import { RootNavigator } from '@/navigation/RootNavigator';
import { navigationRef } from '@/navigation/navigationUtils';
import { AppProviders } from '@/contexts';
enableScreens();

export default function App() {
  return (
    <SafeAreaProvider>
      <AppProviders>
        {/* Expo SDK 58 / RN 0.88 dropped `backgroundColor` from StatusBar:
            Android is edge-to-edge now and the bar background comes from the
            theme, not a prop. Passing it is a type error and a no-op. */}
        <StatusBar barStyle="dark-content" />
        <RootNavigator />
      </AppProviders>
    </SafeAreaProvider>
  );
}