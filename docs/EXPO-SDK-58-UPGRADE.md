# Mobile apps: Expo SDK 58 / React Native 0.88 upgrade

**Date:** 2026-12-02
**Branches:** `expo58-upgrade` (propertyapp, merged as `7ace8bbe`) and
`contractorapp-expo58` (ContractorApp)
**Scope:** both Expo workspaces — `propertyapp` (Expo 53 → 58) and
`ContractorApp` (Expo 52 → 58). They share the monorepo root `node_modules`,
which is the source of most of the pitfalls below.

## What changed

| Area | Before | After |
|---|---|---|
| Expo | propertyapp 53.0.20 / ContractorApp 52.0.47 | ~58.1.1 (both) |
| React Native | 0.74.5 / 0.73.11 | 0.88.1 (both) |
| React / React DOM | 18.2.0 | 19.3.0 (both mobile apps) |
| TypeScript | 5.9.3 | 6.0.3 (`ignoreDeprecations: "6.0"`) |
| Jest | 29 | 30 (`jest-expo` ~58.0.16, `@react-native/jest-preset` ^0.88.1) |
| React Navigation | 6.x | 7.x (both) |
| Reanimated | 3.17.4 / 4.0.x | 4.7.1 (+ `react-native-worklets` 0.13.0 peer) |
| Gesture handler | 2.16.1 | 3.3.0 |
| Safe area / screens | 4.10.5 / 3.31.1 | 5.11.1 / 4.30.1 |
| Styles | `StyleSheet.absoluteFillObject` | `StyleSheet.absoluteFill`, removed in RN 0.88 |
| Status bar | `backgroundColor` prop | removed; Android is edge-to-edge and the bar color comes from the theme |
| Deferred work | `InteractionManager` | `requestIdleCallback` / `cancelIdleCallback` |
| `ScrollView` refs | `useRef<ScrollView>` | `useRef<ScrollViewInstance>` (RN 0.88 exported type) |
| `app.json` | `splash`, `newArchEnabled`, `android.edgeToEdgeEnabled` | all three removed — SDK 58 rejects them in the config schema |

## Why the monorepo needed explicit pins

The root `package.json` declares four workspaces. npm hoists shared packages
to the root, so two incompatible copies of React coexist — the dashboard is
still on React 18:

- root: `react@18.2.0`, `@types/react@18.3.24`
- `propertyapp/node_modules` and `ContractorApp/node_modules`: `react@19.3.0`,
  `@types/react@19.3.3`

Both mobile workspaces now agree on `react-native@0.88.1` and `expo@58`, so npm
hoists a **single** copy of each to the root; the `react-native/*` and
`expo-modules-core` aliases in `propertyapp/jest.config.js` are still resolved
through `require.resolve` rather than hardcoded, because the previous split
(both apps on different RN majors) is exactly what silently broke them.

### 1. tsc: hoisted packages resolve React 18 component types

`react-native-tab-view` (propertyapp) and `@react-navigation` /
`react-native-screens` (ContractorApp) are hoisted to the root, so their
declaration files resolve `ComponentType` from the root `@types/react@18`,
while the components passed to them are `React.FC` from the workspace's
`@types/react@19`. React 19's `ReactNode` includes `Promise<ReactNode>` and
`bigint`, which React 18's types reject:

- propertyapp: five `TS2322` in `DataPrivacyComplianceScreen.tsx`;
- ContractorApp: five `TS2322` in `App.tsx` at lines 64, 69, 106, 111, 119
  (`ScreenComponentType<MainTabParamList, ...>`).

**Fix:** each workspace's `tsconfig.json` pins `paths.react` and
`paths.react/*` to its own `@types/react`. This prevents the hoisted copy from
being picked up when a dependency's declaration file imports `react` from the
root.

### 2. Jest: jest-expo turns `tsconfig.paths` into runtime mappers

`jest-expo` reads `tsconfig.json` and converts every `paths` entry into a
`moduleNameMapper` entry. That includes the new `react` pin, so
`react/package.json` was mapped to `@types/react/package.json` (19.3.3).
The testing library checks that its renderer version matches the runtime
React version and refused to start:

> Incorrect version of "react-test-renderer" detected. Expected "19.3.3", but found "19.3.0".

and in ContractorApp the same conversion broke runtime resolution outright:

> Must use import to load ES Module: .../ContractorApp/node_modules/@types/react/index.d.ts
> Could not locate module react/jsx-runtime mapped as: .../node_modules/@types/react/$1

**Fix:** both `jest.config.js` files add explicit `^react/package\.json$`,
`^react$`, `^react/jsx-runtime$`, `^react/jsx-dev-runtime$` and
`^react-native($|/.*)` mappings pointing at the workspace's runtime copies.
Project config wins over the preset-generated values, so the runtime check
sees 19.3.0 for both React and the renderer.

### 3. Jest 30 / RN 0.88: the `react-native` preset no longer exists

React Native 0.88 moved its Jest preset into the separate
`@react-native/jest-preset` package, and `jest-expo` throws unless that peer is
installed:

> The React Native Jest preset that jest-expo relies on has moved to a separate package. To migrate, please install "@react-native/jest-preset"

Both workspaces now use `preset: 'jest-expo'` with `@react-native/jest-preset`
declared as a devDependency. `jest-expo` also replaces the upstream
`testEnvironment` with its own, so `jest-environment-node` 29 (which the
upstream preset still depends on) is not mixed into a Jest 30 runtime.

## ContractorApp specifics

- `jest.config.js` was `preset: 'jest-expo'` already, but the preset resolved
  to Expo 52's. It now also re-pins `react` / `react-dom` to the workspace copy,
  for the reason in §2.
- `LoginScreen.tsx`: `onPress={handleSubmit(onSubmit)}` stopped typechecking
  because react-hook-form's handler takes an optional `BaseSyntheticEvent`
  (`bubbles: boolean`) while react-native-paper passes a `NativeSyntheticEvent`
  (`bubbles: boolean | undefined`). The event is dropped in a wrapper —
  `onPress={() => { void handleSubmit(onSubmit)(); }}` — instead of widening
  either side's types.
- `app.json`: `splash`, `newArchEnabled` and `android.edgeToEdgeEnabled` are all
  rejected by the SDK 58 schema and were removed. New Architecture is the only
  architecture in SDK 58, so `newArchEnabled` is redundant; the splash image is
  now handled by `expo-splash-screen` if/when it is added.
- `react-native-vector-icons` was removed — the app imports `@expo/vector-icons`,
  which `jest-expo` already aliases the other package name to.
- `react-native-tab-view` and `react-native-pager-view` were **removed**, not
  upgraded. They were only ever installed to satisfy `propertyapp`'s transitive
  hoisting; nothing in `ContractorApp/src` imports either. Declaring them kept a
  native module (`pager-view`) in the build graph that no screen uses.
- Install note: the first `npm install` failed with
  `npm error code ERR_INVALID_ARG_TYPE / The "from" argument must be of type
  string. Received undefined` inside npm's arborist rollback
  (`rollbackMoveBackRetiredUnchanged`), having already half-updated the tree.
  Re-running the identical command succeeded. It is a transient arborist bug,
  not a dependency conflict — do not start unpicking peers on that error.

## A note on `npx expo install --check` in CI

Both mobile jobs run it, and it exits non-zero on any version drift. It is worth
knowing that the check is only as good as the registry metadata: it compares the
declared ranges against `expo/bundledNativeModules.json`, so it catches "this
package's version does not match SDK 58" but not "this package is not installed
at all". The Jest suites and `tsc` cover the second case.


These pitfalls motivated the regression tests in
`propertyapp/src/__tests__/upgrade-config.test.ts` that assert the toolchain
versions, the tab-view peer dependencies, the tsc `paths` pin, and the Jest
overrides — including that the `react-native` mapper follows whatever copy
`require.resolve` actually picks rather than a hardcoded path. Without them a
future dependency hoist could silently reintroduce the same failures.

## Expo doctor status

`npx expo install --check` reports **Dependencies are up to date** in both
mobile workspaces (now a CI gate). `npx expo-doctor` reports **19/20 checks
passed** for each. The single remaining failure in both is the
duplicate-native-module check, and it is now only the React split:

```
Found duplicates for react:
  ├─ react@19.3.0 (at: node_modules/react)
  └─ react@18.2.0 (at: ../node_modules/react)
```

That is inherent to keeping the dashboard on React 18 while both mobile apps
are on React 19 under one npm workspace root. It is no longer a native-module
duplicate — RN 0.88 and Expo 58 are hoisted once — so it cannot cause the
"two versions of one native module" build failure the check exists to catch.
Resolving it fully needs a separate lockfile (or a dashboard React 19
migration); both are recorded here rather than silently assumed.

Other doctor findings resolved during the upgrade:

- the removed `splash` key was dropped from `app.json` (SDK 58 uses
  `expo-splash-screen` when needed);
- `newArchEnabled` and `android.edgeToEdgeEnabled` were also rejected by the
  SDK 58 config schema and removed — New Architecture is the only architecture
  in SDK 58, and edge-to-edge is the default;
- `metro.config.js` no longer overrides `resolver.nodeModulesPaths`;
- the unused `@react-native-community/checkbox` dependency was removed
  (the app's `Checkbox` is a `TouchableOpacity` component);
- `react-native-worklets` 0.13.0 was added as the explicit peer required by
  Reanimated 4.7.1;
- `react-native-tab-view` and `react-native-pager-view` are now declared
  directly instead of arriving transitively via ContractorApp.

## Verification evidence

| Gate | propertyapp | ContractorApp |
|---|---|---|
| Jest | 3 suites / 13 tests passed | 3 suites / 10 tests passed |
| tsc | 0 errors | 0 errors |
| `npx expo install --check` | Dependencies are up to date | Dependencies are up to date |
| `npx expo-doctor` | 19/20 (React 18/19 duplicate only) | 19/20 (React 18/19 duplicate only) |

Whole-repo gates after both upgrades:

| Gate | Result |
|---|---|
| Monorepo tsc (backend, dashboard, propertyapp, ContractorApp) | 0 errors in all four |
| Backend Jest | 62 suites / 618 passed / 3 skipped |
| Dashboard Jest | 91 suites / 1064 tests passed |
| Monorepo ESLint | 0 errors, 174 pre-existing warnings |
| `npm audit` (critical) | **0** — was 2; see `KNOWN_LIMITATIONS.md` §4 |

`propertyapp` and `ContractorApp` typechecking plus `expo install --check` are
enforced in `.github/workflows/ci.yml`.
