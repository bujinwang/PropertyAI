# PropertyApp: Expo SDK 58 / React Native 0.88 upgrade

**Date:** 2026-12-02
**Branch:** \`expo58-upgrade\`
**Scope:** \`propertyapp\` workspace only. ContractorApp stays on Expo 52 /
RN 0.73 by design and shares the monorepo root \`node_modules\`; that is the
source of most of the pitfalls below.

## What changed

| Area | Before | After |
|---|---|---|
| Expo | 53.0.20 | ~58.1.1 |
| React Native | 0.74.5 | 0.88.1 |
| React / React DOM | 18.2.0 | 19.3.0 |
| TypeScript | 5.9.3 | 6.0.3 (\`ignoreDeprecations: "6.0"\`) |
| Jest | 29 | 30 (\`jest-expo\` ~58.0.16, \`@react-native/jest-preset\` ^0.88.1) |
| React Navigation | 6.x | 7.x |
| Reanimated | 3.17.4 | 4.7.1 (+ \`react-native-worklets\` 0.13.0 peer) |
| Gesture handler | 2.16.1 | 3.3.0 |
| Safe area / screens | 4.10.5 / 3.31.1 | 5.11.1 / 4.30.1 |
| Styles | \`StyleSheet.absoluteFillObject\` | \`StyleSheet.absoluteFill\`, removed in RN 0.88 |
| Status bar | \`backgroundColor\` prop | removed; Android is edge-to-edge and the bar color comes from the theme |
| Deferred work | \`InteractionManager\` | \`requestIdleCallback\` / \`cancelIdleCallback\` |
| \`ScrollView\` refs | \`useRef<ScrollView>\` | \`useRef<ScrollViewInstance>\` (RN 0.88 exported type) |

## Why the monorepo needed explicit pins

The root \`package.json\` declares four workspaces. npm hoists shared packages
to the root, so two incompatible copies of React/RN coexist:

- root: \`react@18.2.0\`, \`react-native@0.73.11\`, \`expo@52\`, \`@types/react@18.3.24\`
- \`propertyapp/node_modules\`: \`react@19.3.0\`, \`react-native@0.88.1\`, \`expo@58\`,
  \`@types/react@19.3.3\`

### 1. tsc: \`react-native-tab-view\` resolved React 18 component types

\`react-native-tab-view\` is hoisted to the root (shared with ContractorApp).
Its \`SceneMap\` signature resolves \`ComponentType\` from the root
\`@types/react@18\`, while the components passed to it
(\`ConsentManagement\`, \`PrivacySettings\`, etc.) are \`React.FC\` from
\`propertyapp/node_modules/@types/react@19\`. React 19's \`ReactNode\` includes
\`Promise<ReactNode>\` and \`bigint\`, which React 18's renderer types reject —
five \`TS2322\` errors in \`DataPrivacyComplianceScreen.tsx\`.

**Fix:** \`propertyapp/tsconfig.json\` pins \`paths.react\` and
\`paths.react/*\` to the workspace's \`@types/react\`. This prevents the hoisted
copy from being picked up when a dependency's declaration file imports
\`react\` from the root.

### 2. Jest: jest-expo turns \`tsconfig.paths\` into runtime mappers

\`jest-expo\` reads \`tsconfig.json\` and converts every \`paths\` entry into a
\`moduleNameMapper\` entry. That includes the new \`react\` pin, so
\`react/package.json\` was mapped to \`@types/react/package.json\` (19.3.3).
The testing library checks that its renderer version matches the runtime
React version and refused to start:

> Incorrect version of "react-test-renderer" detected. Expected "19.3.3", but found "19.3.0".

**Fix:** \`propertyapp/jest.config.js\` adds explicit \`^react/package\\.json$\`,
\`^react$\`, \`^react/jsx-runtime$\`, \`^react/jsx-dev-runtime$\` and
\`^react-native($|/.*)\` mappings pointing at the workspace's runtime copies.
Project config wins over the preset-generated values, so the runtime check
sees 19.3.0 for both React and the renderer.

These pitfalls motivated four regression tests in
\`propertyapp/src/__tests__/upgrade-config.test.ts\` that assert the toolchain
versions, the tab-view peer dependencies, the tsc \`paths\` pin, and the Jest
overrides. Without them a future dependency hoist could silently reintroduce
the same failures.

## Expo doctor status

\`npx expo install --check\` reports **Dependencies are up to date** (now a CI
gate). \`npx expo-doctor\` reports **19/20 checks passed**. The single remaining
failure is the duplicate-native-module check: it sees both propertyapp's Expo
58 / React 19 / RN 0.88 copies and ContractorApp's Expo 52 / React 18 / RN
0.73 copies hoisted to the monorepo root. Splitting the lockfiles or migrating
ContractorApp is a separate project. Metro is configured to use Expo's default
\`nodeModulesPaths\` so the hoisted packages remain visible to autolinking.

Other doctor findings resolved during the upgrade:

- the removed \`splash\` key was dropped from \`app.json\` (SDK 58 uses
  \`expo-splash-screen\` when needed);
- \`metro.config.js\` no longer overrides \`resolver.nodeModulesPaths\`;
- the unused \`@react-native-community/checkbox\` dependency was removed
  (the app's \`Checkbox\` is a \`TouchableOpacity\` component);
- \`react-native-worklets\` 0.13.0 was added as the explicit peer required by
  Reanimated 4.7.1;
- \`react-native-tab-view\` and \`react-native-pager-view\` are now declared
  directly instead of arriving transitively via ContractorApp.

## Verification evidence

| Gate | Result |
|---|---|
| \`propertyapp\` Jest | 3 suites / 12 tests passed |
| \`propertyapp\` tsc | 0 errors |
| \`propertyapp\` ESLint | 0 errors (173 pre-existing warnings) |
| \`npx expo install --check\` | Dependencies are up to date |
| \`npx expo-doctor\` | 19/20 (only monorepo duplicate-module warning) |
| Monorepo tsc (backend, dashboard, ContractorApp, propertyapp) | 0 errors |
| \`npm audit\` (critical) | 2 (unchanged; see \`KNOWN_LIMITATIONS.md\` 4) |

\`propertyapp\` typechecking and \`expo install --check\` are now enforced in
\`.github/workflows/ci.yml\`.
