const path = require('node:path');

/**
 * Jest configuration for the ContractorApp (Expo / React Native).
 *
 * `jest-expo` (SDK 58) replaces the `react-native` preset, which no longer ships
 * one — React Native 0.88 moved it to the separate `@react-native/jest-preset`
 * package. jest-expo wires up the Babel transform, the Expo native-module mocks
 * and the correct `transformIgnorePatterns`, so the preset is inherited rather
 * than hand-written.
 */

// React is workspace-local (19.3.0) while the monorepo root keeps 18.2.0 for the
// dashboard. Resolve the real runtime packages from THIS workspace so JSX runs
// against the same React copy the renderer uses.
const reactRoot = path.dirname(require.resolve('react/package.json'));

/** @type {import('jest').Config} */
module.exports = {
  preset: 'jest-expo',
  setupFilesAfterEnv: ['<rootDir>/jest.setup.js'],
  moduleNameMapper: {
    // jest-expo converts `compilerOptions.paths` from tsconfig.json into module
    // mappings, and this workspace pins `react` there to its own @types/react so
    // TypeScript stops mixing the hoisted React 18 typings with React 19. That
    // conversion also applies to *runtime* resolution, which would make Jest load
    // a `.d.ts` file ("Must use import to load ES Module: .../index.d.ts"). Undo
    // it here — project config is merged last and wins.
    '^react$': path.join(reactRoot, 'index.js'),
    '^react/(.*)$': `${reactRoot}/$1`,
    '^react-dom$': path.join(reactRoot, '../react-dom/index.js'),
  },
  // Coverage should reflect the real application source, not config/mocks.
  collectCoverageFrom: [
    'App.tsx',
    'src/**/*.{ts,tsx}',
    '!src/**/*.d.ts',
  ],
  coveragePathIgnorePatterns: ['/node_modules/'],
  // Keep the suite deterministic in CI.
  clearMocks: true,
};
