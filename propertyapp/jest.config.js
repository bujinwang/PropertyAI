const path = require('node:path');

// Resolve react-native from THIS workspace (propertyapp), never from the
// monorepo root by a hardcoded path. npm decides where to hoist: while
// ContractorApp was on Expo 52 it pulled a second RN 0.73 to the root, and
// `@react-native/jest-preset` (also hoisted) then computed its `react-native/*`
// aliases against that copy — so aliases like `react-native/setup-env` pointed
// at files that only exist in RN 0.88's `src/` layout and every suite died with
// "Could not locate module react-native/setup-env".
//
// Now that both mobile workspaces are on RN 0.88.1 there is a single hoisted
// copy, but `require.resolve` is kept as the source of truth so the mapper
// follows the hoist instead of breaking silently the next time the two
// workspaces disagree. jest-expo's own aliases are correct, but it spreads the
// upstream preset's mapper *after* them, so the upstream values win; project
// config is merged last and re-points those keys here.
const reactNativeRoot = path.dirname(require.resolve('react-native/package.json'));

// Keep jest-expo's transform allowlist instead of replacing it. The preset must
// transform Expo's own ESM sources (e.g. expo-modules-core's `.ts` polyfills);
// a hand-written shorter list silently turns those into "Must use import to load
// ES Module" failures.
const jestExpoPreset = require('jest-expo/jest-preset');
const transformIgnorePatterns = jestExpoPreset.transformIgnorePatterns;

// Same hoisting trap for the Expo native module core: resolve it through this
// workspace's `expo` rather than the root, so a future version split between the
// two mobile apps cannot point jest-expo at the wrong layout. (jest-expo
// requires `expo-modules-core/src/polyfill/dangerous-internal`, which only
// exists in the 58.x layout.)
const expoModulesCoreRoot = path.dirname(
  require.resolve('expo-modules-core/package.json', {
    paths: [path.dirname(require.resolve('expo/package.json'))],
  })
);

// And the same for React itself. The root `node_modules/react` is 18.2.0 (for
// the dashboard), while this workspace runs React 19.3.0. Babel's automatic JSX
// runtime resolves `react/jsx-runtime` from the file's package root, but
// jest-expo's transform runs from the monorepo root, so JSX in these tests
// produced React 18 elements ("react.element") that React 19's renderer rejects
// with "A React Element from an older version of React was rendered". Pin the
// React entry points to this workspace's copy.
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
