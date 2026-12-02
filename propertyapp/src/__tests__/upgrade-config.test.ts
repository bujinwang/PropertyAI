import fs from 'node:fs';
import path from 'node:path';

const appRoot = path.resolve(__dirname, '../..');

const readJson = (relativePath: string) =>
  JSON.parse(fs.readFileSync(path.join(appRoot, relativePath), 'utf8'));

// Regression coverage for the Expo SDK 58 / React Native 0.88 upgrade. The
// monorepo hoists a second React 18 / RN 0.73 tree to the root for
// ContractorApp and the dashboard. Both tsc and Jest must be pinned to the
// versions declared by THIS workspace, or the suite fails in confusing ways
// ("React Element from an older version", "__fbBatchedBridgeConfig is not
// set") and tsc fails on react-native-tab-view's React 18 component types.
describe('Expo 58 workspace compatibility', () => {
  const pkg = readJson('package.json');
  const tsconfig = readJson('tsconfig.json');

  it('declares the Expo 58 / React 19 / RN 0.88 toolchain', () => {
    expect(pkg.dependencies!.expo).toMatch(/^[~^]?58\./);
    expect(pkg.dependencies!.react).toBe('19.3.0');
    expect(pkg.dependencies!['react-native']).toBe('0.88.1');
    expect(pkg.devDependencies!['jest-expo']).toMatch(/^~?58\./);
    expect(pkg.devDependencies!['@react-native/jest-preset']).toBe('^0.88.1');
  });

  it('declares the peer dependencies required by react-native-tab-view', () => {
    expect(pkg.dependencies!['react-native-tab-view']).toBeTruthy();
    expect(pkg.dependencies!['react-native-pager-view']).toBeTruthy();
  });

  it('pins React types for tsc so hoisted React 18 packages cannot win', () => {
    const paths = tsconfig.compilerOptions!.paths;
    expect(paths.react).toEqual(['./node_modules/@types/react/index.d.ts']);
    expect(paths['react/*']).toEqual(['./node_modules/@types/react/*']);
  });

  it('overrides the TypeScript-derived Jest mapper for react/package.json', () => {
    // jest-expo turns tsconfig.paths into moduleNameMapper entries at runtime.
    // Without this explicit override RTNL reads @types/react's version
    // (19.3.3) instead of the runtime react (19.3.0) and refuses to start.
    const jestConfig = require('../../jest.config.js');
    expect(jestConfig.preset).toBe('jest-expo');
    expect(jestConfig.moduleNameMapper['^react/package\\.json$']).toBe(
      path.join(appRoot, 'node_modules/react/package.json')
    );
    expect(jestConfig.moduleNameMapper['^react$']).toBe(
      path.join(appRoot, 'node_modules/react/index.js')
    );
  });

  it('maps react-native subpaths to the copy this workspace resolves', () => {
    // The mapper must track wherever `react-native` actually resolves from, not a
    // hardcoded path. It pointed at `<app>/node_modules/react-native` while npm
    // hoisted a different RN to the root for ContractorApp's Expo 52; now that
    // BOTH mobile workspaces are on RN 0.88.1, npm hoists a single copy to the
    // root and the hardcoded expectation would fail for the wrong reason.
    // Assert the invariant that actually matters: the mapper targets the copy
    // `require.resolve` picks, and that copy is the 0.88 line.
    const jestConfig = require('../../jest.config.js');
    const resolvedRoot = path.dirname(require.resolve('react-native/package.json'));

    expect(jestConfig.moduleNameMapper['^react-native($|/.*)']).toBe(
      `${resolvedRoot}/$1`
    );

    const mappedRoot = jestConfig.moduleNameMapper['^react-native($|/.*)'].replace(
      '/$1',
      ''
    );
    const mappedVersion = JSON.parse(
      fs.readFileSync(path.join(mappedRoot, 'package.json'), 'utf8')
    ).version;
    expect(mappedVersion).toMatch(/^0\.88\./);
  });
});
