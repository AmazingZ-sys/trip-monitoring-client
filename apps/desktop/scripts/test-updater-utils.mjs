import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { mergeMacUpdateManifests, parseMacUpdateYml } from './merge-mac-update-yml.mjs';

const require = createRequire(import.meta.url);
const {
  compareSemver,
  isPrereleaseVersion,
  pickPlatformAsset,
  selectLatestRelease,
} = require('../dist/update-utils.js');

test('compareSemver orders stable and prerelease versions per SemVer 2.0.0', () => {
  assert.ok(compareSemver('0.1.0-beta.4', '0.1.0-beta.5') < 0);
  assert.ok(compareSemver('v0.1.0-beta.2', 'v0.1.0-beta.10') < 0);
  assert.ok(compareSemver('0.1.0-beta.5', '0.1.0') < 0);
  assert.ok(compareSemver('0.1.0', '2.0.0') < 0);
  assert.equal(compareSemver('v2.0.0', '2.0.0'), 0);
  assert.ok(compareSemver('2.0.1', '2.0.0') > 0);
  assert.equal(isPrereleaseVersion('0.1.0-beta.4'), true);
  assert.equal(isPrereleaseVersion('2.0.0'), false);
});

test('selectLatestRelease respects draft, prerelease preference, and out-of-order releases', () => {
  const releases = [
    { tag_name: 'v2.1.0-beta.1', prerelease: true, draft: false },
    { tag_name: 'v2.2.0', prerelease: false, draft: true },
    { tag_name: 'v2.0.5', prerelease: false, draft: false },
    { tag_name: 'v2.0.1', prerelease: false, draft: false },
  ];

  const stableOnly = selectLatestRelease(releases, '2.0.0', false);
  assert.equal(stableOnly?.tag_name, 'v2.0.5');

  const withBeta = selectLatestRelease(releases, '2.0.0', true);
  assert.equal(withBeta?.tag_name, 'v2.1.0-beta.1');

  const upToDate = selectLatestRelease(releases, '2.0.5', false);
  assert.equal(upToDate, null);
});

test('pickPlatformAsset chooses architecture-appropriate installers and ignores metadata files', () => {
  const assets = [
    { name: 'latest-mac.yml', browser_download_url: 'https://example.com/latest-mac.yml' },
    { name: 'trip-monitoring-client-2.0.1-mac-arm64.dmg.blockmap', browser_download_url: 'https://example.com/arm64.blockmap' },
    { name: 'trip-monitoring-client-2.0.1-mac-arm64.zip', browser_download_url: 'https://example.com/arm64.zip' },
    { name: 'trip-monitoring-client-2.0.1-mac-arm64.dmg', browser_download_url: 'https://example.com/arm64.dmg' },
    { name: 'trip-monitoring-client-2.0.1-mac-x64.zip', browser_download_url: 'https://example.com/x64.zip' },
    { name: 'trip-monitoring-client-2.0.1-mac-x64.dmg', browser_download_url: 'https://example.com/x64.dmg' },
    { name: 'trip-monitoring-client-2.0.1-win-x64-portable.exe', browser_download_url: 'https://example.com/win-portable.exe' },
    { name: 'trip-monitoring-client-2.0.1-win-x64-setup.exe', browser_download_url: 'https://example.com/win-setup.exe' },
    { name: 'trip-monitoring-client-2.0.1-linux-amd64.deb', browser_download_url: 'https://example.com/linux.deb' },
    { name: 'trip-monitoring-client-2.0.1-linux-x86_64.AppImage', browser_download_url: 'https://example.com/linux.AppImage' },
  ];

  assert.equal(pickPlatformAsset(assets, 'darwin', 'x64')?.name, 'trip-monitoring-client-2.0.1-mac-x64.dmg');
  assert.equal(pickPlatformAsset(assets, 'darwin', 'arm64')?.name, 'trip-monitoring-client-2.0.1-mac-arm64.dmg');
  assert.equal(pickPlatformAsset(assets, 'win32', 'x64')?.name, 'trip-monitoring-client-2.0.1-win-x64-setup.exe');
  assert.equal(pickPlatformAsset(assets, 'linux', 'x64')?.name, 'trip-monitoring-client-2.0.1-linux-x86_64.AppImage');

  const zipOnly = assets.filter((a) => !a.name.endsWith('.dmg'));
  assert.equal(pickPlatformAsset(zipOnly, 'darwin', 'x64')?.name, 'trip-monitoring-client-2.0.1-mac-x64.zip');
});

test('mergeMacUpdateManifests combines arm64 and x64 latest-mac.yml without duplicates', () => {
  const armYml = [
    'version: 2.0.1',
    'files:',
    '  - url: trip-monitoring-client-2.0.1-mac-arm64.zip',
    '    sha512: abc123',
    '    size: 1000',
    '    blockMapSize: 100',
    '  - url: trip-monitoring-client-2.0.1-mac-arm64.dmg',
    '    sha512: def456',
    '    size: 1100',
    'path: trip-monitoring-client-2.0.1-mac-arm64.zip',
    'sha512: abc123',
    "releaseDate: '2026-12-01T00:00:00.000Z'",
  ].join('\n');

  const x64Yml = [
    'version: 2.0.1',
    'files:',
    '  - url: trip-monitoring-client-2.0.1-mac-x64.zip',
    '    sha512: ghi789',
    '    size: 1200',
    '    blockMapSize: 120',
    '  - url: trip-monitoring-client-2.0.1-mac-x64.dmg',
    '    sha512: jkl012',
    '    size: 1300',
    'path: trip-monitoring-client-2.0.1-mac-x64.zip',
    'sha512: ghi789',
    "releaseDate: '2026-12-01T00:01:00.000Z'",
  ].join('\n');

  const merged = mergeMacUpdateManifests([armYml, x64Yml, armYml]);
  const parsed = parseMacUpdateYml(merged);
  assert.equal(parsed.version, '2.0.1');
  assert.equal(parsed.files.length, 4);
  assert.deepEqual(
    parsed.files.map((f) => f.url),
    [
      'trip-monitoring-client-2.0.1-mac-arm64.zip',
      'trip-monitoring-client-2.0.1-mac-arm64.dmg',
      'trip-monitoring-client-2.0.1-mac-x64.zip',
      'trip-monitoring-client-2.0.1-mac-x64.dmg',
    ],
  );
  assert.equal(parsed.path, 'trip-monitoring-client-2.0.1-mac-arm64.zip');
});
