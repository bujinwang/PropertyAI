const path = require('node:path');

// Resolve react-native from THIS workspace (propertyapp), never from the
// monorepo root. npm hoists `@react-native/jest-preset` to the root because
// nothing else asks for a conflicting version, and that copy then computes its
// `react-native/*` aliases against the root `react-native` — which is 0.73.11,
// hoisted there for ContractorApp. Those aliases (`react-native/setup-env`,
// `react-native/react-private-interface`, and the catch-all subpath mapper) then
// point at files that only exist in RN 0.88's `src/` layout, so every suite dies
// with "Could not locate module react-native/setup-env".
//
// jest-expo's own aliases are correct, but it spreads the upstream preset's
// mapper *after* them, so the upstream (wrong) values win. Re-point those three
// keys at the workspace-local RN copy here; project config is merged last.
const reactNativeRoot = path.dirname(require.resolve('react-native/package.json'));

// Keep jest-expo's transform allowlist instead of replacing it. The preset must
// transform Expo's own ESM sources (e.g. expo-modules-core's `.ts` polyfills);
// a hand-written shorter list silently turns those into "Must use import to load
// ES Module" failures.
const jestExpoPreset = require('jest-expo/jest-preset');
const transformIgnorePatterns = jestExpoPreset.transformIgnorePatterns;

// Same hoisting trap for the Expo native module core: root `node_modules`
// holds expo@52's `expo-modules-core@2.2.3` (ContractorApp), while Expo 58 ships
// 58.2.0. jest-expo requires `expo-modules-core/src/polyfill/dangerous-internal`,
// which only exists in the 58.x layout, so it must resolve to the workspace copy.
const expoModulesCoreRoot = path.dirname(
  require.resolve('expo-modules-core/package.json', {
    paths: [path.dirname(require.resolve('expo/package.json'))],
  })
);

// And the same for React itself. The root `node_modules/react` is 18.2.0 (for
// the dashboard and ContractorApp), while this workspace runs React 19.3.0.
// Babel's automatic JSX runtime resolves `react/jsx-runtime` from the file's
// package root, but jest-expo's transform runs from the monorepo root, so JSX in
// these tests produced React 18 elements ("react.element") that React 19's
// renderer rejects with "A React Element from an older version of React was
// rendered". Pin the React entry points to this workspace's copy.
//
// Note: jest-expo auto-generates moduleNameMapper entries from `tsconfig.paths`.
// The `react` paths we add there for tsc would otherwise map `react/package.json`
// to `@types/react/package.json` (19.3.3), which makes
// @testing-library/react-native's peer-dependency check fail. The explicit
// mapper below is merged last and takes precedence.
const reactRoot = path.dirname(require.resolve('react/package.json'));

module.exports = {
  preset: 'jest-expo',
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json', 'node'],
  transformIgnorePatterns,
  moduleNameMapper: {
    '^react-native/asset-registry$': path.join(reactNativeRoot, 'src/asset-registry.js'),
    '^react-native/unstable-internals-do-not-use$': path.join(
      reactNativeRoot,
      'src/unstable-internals-do-not-use.js'
    ),
    '^react-native/setup-env$': path.join(reactNativeRoot, 'src/setup-env.js'),
    '^react-native/react-private-interface$': path.join(
      reactNativeRoot,
      'src/react-private-interface.js'
    ),
    '^react-native($|/.*)': `${reactNativeRoot}/$1`,
    '^expo-modules-core$': path.join(expoModulesCoreRoot, 'src/index.ts'),
    '^expo-modules-core/(.*)$': `${expoModulesCoreRoot}/$1`,
    '^react/package\\.json$': path.join(reactRoot, 'package.json'),
    '^react$': path.join(reactRoot, 'index.js'),
    '^react/jsx-runtime$': path.join(reactRoot, 'jsx-runtime.js'),
    '^react/jsx-dev-runtime$': path.join(reactRoot, 'jsx-dev-runtime.js'),
    '^react-dom$': path.join(reactRoot, '../react-dom/index.js'),
    '^@/(.*)$': '<rootDir>/src/$1',
    '^@components/(.*)$': '<rootDir>/src/components/$1',
    '^@screens/(.*)$': '<rootDir>/src/screens/$1',
    '^@navigation/(.*)$': '<rootDir>/src/navigation/$1',
    '^@hooks/(.*)$': '<rootDir>/src/hooks/$1',
    '^@constants/(.*)$': '<rootDir>/src/constants/$1',
    '^@services/(.*)$': '<rootDir>/src/services/$1',
    '^@assets/(.*)$': '<rootDir>/src/assets/$1',
  },
  collectCoverage: true,
  collectCoverageFrom: [
    'src/**/*.{js,jsx,ts,tsx}',
    '!src/**/*.d.ts',
    '!src/assets/**',
  ],
  testMatch: ['**/__tests__/**/*.{js,ts,tsx}', '**/?(*.)+(spec|test).{js,ts,tsx}'],
};
