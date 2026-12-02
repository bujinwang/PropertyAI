const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');

const config = getDefaultConfig(__dirname);

// Add web platform support
config.resolver.platforms = ['ios', 'android', 'native', 'web'];

// Configure web-specific aliases and polyfills
config.resolver.alias = {
  ...config.resolver.alias,
  // Use react-native-web for react-native-screens on web
  'react-native-screens': 'react-native-web/dist/exports/View',
  'react-native-screens/lib/module/index.web.js': 'react-native-web/dist/exports/View',
};

// Ensure proper handling of web extensions
config.resolver.sourceExts = [...config.resolver.sourceExts, 'web.js', 'web.ts', 'web.tsx'];

// Keep Expo's default nodeModulesPaths (project + monorepo root). Overriding it with
// only the project path hid the hoisted root packages from Metro and broke
// SDK 58 autolinking.

module.exports = config;