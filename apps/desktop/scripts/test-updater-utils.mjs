import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { mergeMacUpdateManifests, parseMacUpdateYml } from './merge-mac-update-yml.mjs';

const require = createRequire(import.meta.url);
const {
  compareSemver,
  formatUpdaterNetworkError,
  isPrereleaseVersion,
  normalizeUpdateProxyUrl,
  parseContentRangeTotal,
  pickPlatformAsset,
  resolveEffectiveProxyConfig,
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

test('normalizeUpdateProxyUrl validates schemes, defaults http, and rejects credentials', () => {
  assert.deepEqual(normalizeUpdateProxyUrl(''), { valid: true, normalized: '', proxyRules: '' });
  assert.deepEqual(normalizeUpdateProxyUrl('   '), { valid: true, normalized: '', proxyRules: '' });
  assert.deepEqual(normalizeUpdateProxyUrl('http://127.0.0.1:7890/'), {
    valid: true,
    normalized: 'http://127.0.0.1:7890',
    proxyRules: 'http://127.0.0.1:7890',
  });
  assert.deepEqual(normalizeUpdateProxyUrl('127.0.0.1:7890'), {
    valid: true,
    normalized: 'http://127.0.0.1:7890',
    proxyRules: 'http://127.0.0.1:7890',
  });
  assert.deepEqual(normalizeUpdateProxyUrl('socks5://127.0.0.1:7891'), {
    valid: true,
    normalized: 'socks5://127.0.0.1:7891',
    proxyRules: 'socks5://127.0.0.1:7891',
  });
  assert.deepEqual(normalizeUpdateProxyUrl('socks://127.0.0.1:7891'), {
    valid: true,
    normalized: 'socks5://127.0.0.1:7891',
    proxyRules: 'socks5://127.0.0.1:7891',
  });

  const ftpRes = normalizeUpdateProxyUrl('ftp://127.0.0.1:21');
  assert.equal(ftpRes.valid, false);
  assert.ok(ftpRes.error);

  const authRes = normalizeUpdateProxyUrl('http://user:pass@127.0.0.1:7890');
  assert.equal(authRes.valid, false);
  assert.match(authRes.error || '', /认证信息/);

  const badRes = normalizeUpdateProxyUrl('not a valid url :::');
  assert.equal(badRes.valid, false);
  assert.ok(badRes.error);
});

test('resolveEffectiveProxyConfig prioritizes custom proxy over env vars and falls back to system', () => {
  const customWins = resolveEffectiveProxyConfig('socks5://127.0.0.1:1080', {
    HTTPS_PROXY: 'http://127.0.0.1:7890',
  });
  assert.deepEqual(customWins, {
    mode: 'fixed_servers',
    proxyRules: 'socks5://127.0.0.1:1080',
    proxyBypassRules: '<local>',
    source: 'custom',
    displayUrl: 'socks5://127.0.0.1:1080',
  });

  const envOrder = resolveEffectiveProxyConfig('', {
    HTTP_PROXY: 'http://127.0.0.1:8080',
    ALL_PROXY: 'socks5://127.0.0.1:1080',
    HTTPS_PROXY: 'http://127.0.0.1:7890',
  });
  assert.equal(envOrder.source, 'env');
  assert.equal(envOrder.proxyRules, 'http://127.0.0.1:7890');

  const allProxyFallback = resolveEffectiveProxyConfig('', {
    HTTP_PROXY: 'http://127.0.0.1:8080',
    ALL_PROXY: 'socks5://127.0.0.1:1080',
  });
  assert.equal(allProxyFallback.source, 'env');
  assert.equal(allProxyFallback.proxyRules, 'socks5://127.0.0.1:1080');

  const invalidEnv = resolveEffectiveProxyConfig('', {
    HTTPS_PROXY: 'ftp://127.0.0.1:21',
  });
  assert.deepEqual(invalidEnv, { mode: 'system', source: 'system', displayUrl: '' });

  const systemDefault = resolveEffectiveProxyConfig('', {});
  assert.deepEqual(systemDefault, { mode: 'system', source: 'system', displayUrl: '' });
});

test('parseContentRangeTotal parses Content-Range headers safely', () => {
  assert.equal(parseContentRangeTotal('bytes 100-999/1000'), 1000);
  assert.equal(parseContentRangeTotal('BYTES 0-499/500'), 500);
  assert.equal(parseContentRangeTotal('bytes 0-499/*'), null);
  assert.equal(parseContentRangeTotal('invalid'), null);
  assert.equal(parseContentRangeTotal(null), null);
});

test('formatUpdaterNetworkError translates Chromium net errors, Node causes, and AbortError', () => {
  assert.match(
    formatUpdaterNetworkError(new Error('net::ERR_PROXY_CONNECTION_FAILED')),
    /代理连接失败.*ERR_PROXY_CONNECTION_FAILED/,
  );
  assert.match(
    formatUpdaterNetworkError(new Error('net::ERR_CONNECTION_TIMED_OUT')),
    /连接 GitHub 超时.*ERR_CONNECTION_TIMED_OUT/,
  );
  assert.match(
    formatUpdaterNetworkError(new Error('net::ERR_CONNECTION_RESET')),
    /网络连接中断.*ERR_CONNECTION_RESET/,
  );

  const abortErr = new Error('The operation was aborted');
  abortErr.name = 'AbortError';
  assert.match(formatUpdaterNetworkError(abortErr), /连接 GitHub 超时/);

  const nodeFetchErr = new TypeError('fetch failed');
  nodeFetchErr.cause = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:7890'), {
    code: 'ECONNREFUSED',
  });
  assert.match(formatUpdaterNetworkError(nodeFetchErr), /连接被拒绝.*ECONNREFUSED/);
});
