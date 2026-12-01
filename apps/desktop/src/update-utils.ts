export const GITHUB_OWNER = 'AmazingZ-sys';
export const GITHUB_REPO = 'trip-monitoring-client';
export const GITHUB_RELEASES_PAGE = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`;
export const GITHUB_RELEASES_API = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases?per_page=20`;

export type UpdateStatusKind =
  | 'idle'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloading'
  | 'downloaded'
  | 'error';

export type UpdateInstallMode = 'auto' | 'installer';

export interface UpdateProgress {
  percent: number;
  transferred: number;
  total: number;
  bytesPerSecond: number;
}

export interface UpdatePreferences {
  autoCheckUpdates: boolean;
  allowPrerelease: boolean;
}

export interface AppUpdateState {
  status: UpdateStatusKind;
  currentVersion: string;
  platform: string;
  arch: string;
  installMode: UpdateInstallMode;
  autoCheckUpdates: boolean;
  allowPrerelease: boolean;
  latestVersion: string | null;
  releaseName: string | null;
  releaseNotes: string | null;
  releaseUrl: string | null;
  publishedAt: string | null;
  isPrerelease: boolean;
  assetName: string | null;
  assetUrl: string | null;
  assetSize: number | null;
  progress: UpdateProgress | null;
  downloadedFilePath: string | null;
  checkedAt: number | null;
  error: string | null;
}

export interface GitHubReleaseAsset {
  name: string;
  browser_download_url: string;
  size?: number;
}

export interface GitHubReleaseItem {
  tag_name: string;
  name?: string | null;
  body?: string | null;
  html_url?: string;
  draft?: boolean;
  prerelease?: boolean;
  published_at?: string | null;
  assets?: GitHubReleaseAsset[];
}

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

export function normalizeVersion(raw: string): string {
  return raw.trim().replace(/^v/i, '');
}

export function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = normalizeVersion(raw).split('+')[0];
  const match = cleaned.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.').filter(Boolean) : [],
  };
}

export function isPrereleaseVersion(raw: string): boolean {
  const parsed = parseSemver(raw);
  return Boolean(parsed && parsed.prerelease.length > 0);
}

/**
 * Returns >0 if `a > b`, <0 if `a < b`, 0 if equal (per SemVer 2.0.0).
 */
export function compareSemver(aRaw: string, bRaw: string): number {
  const a = parseSemver(aRaw);
  const b = parseSemver(bRaw);
  if (!a || !b) {
    return normalizeVersion(aRaw).localeCompare(normalizeVersion(bRaw));
  }
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;

  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1; // stable > prerelease
  if (b.prerelease.length === 0) return -1;

  const len = Math.max(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < len; i++) {
    const segA = a.prerelease[i];
    const segB = b.prerelease[i];
    if (segA === undefined) return -1;
    if (segB === undefined) return 1;

    const numA = /^\d+$/.test(segA) ? Number(segA) : null;
    const numB = /^\d+$/.test(segB) ? Number(segB) : null;

    if (numA !== null && numB !== null) {
      if (numA !== numB) return numA - numB;
    } else if (numA !== null) {
      return -1; // numeric < non-numeric
    } else if (numB !== null) {
      return 1;
    } else {
      const cmp = segA.localeCompare(segB);
      if (cmp !== 0) return cmp;
    }
  }
  return 0;
}

export function selectLatestRelease(
  releases: GitHubReleaseItem[],
  currentVersion: string,
  allowPrerelease: boolean,
): GitHubReleaseItem | null {
  const candidates = releases.filter((rel) => {
    if (!rel || rel.draft) return false;
    const ver = normalizeVersion(rel.tag_name || '');
    if (!parseSemver(ver)) return false;
    const isPre = Boolean(rel.prerelease) || isPrereleaseVersion(ver);
    if (!allowPrerelease && isPre) return false;
    return true;
  });

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => compareSemver(b.tag_name, a.tag_name));
  const best = candidates[0];
  if (compareSemver(best.tag_name, currentVersion) > 0) {
    return best;
  }
  return null;
}

export function pickPlatformAsset(
  assets: GitHubReleaseAsset[] | undefined,
  platform: string,
  arch: string,
): GitHubReleaseAsset | null {
  if (!assets || assets.length === 0) return null;

  const findBy = (pred: (name: string) => boolean) =>
    assets.find((asset) => {
      const name = asset.name.toLowerCase();
      if (name.endsWith('.blockmap') || name.endsWith('.yml')) return false;
      return pred(name);
    }) ?? null;

  if (platform === 'darwin') {
    const isArm = arch === 'arm64';
    if (isArm) {
      return (
        findBy((n) => n.includes('mac-arm64') && n.endsWith('.dmg')) ||
        findBy((n) => n.includes('arm64') && n.endsWith('.dmg')) ||
        findBy((n) => n.includes('mac-arm64') && n.endsWith('.zip')) ||
        findBy((n) => n.includes('arm64') && n.endsWith('.zip'))
      );
    }
    return (
      findBy((n) => n.includes('mac-x64') && n.endsWith('.dmg')) ||
      findBy((n) => n.includes('x64') && n.endsWith('.dmg')) ||
      findBy((n) => n.includes('mac-x64') && n.endsWith('.zip')) ||
      findBy((n) => n.includes('x64') && n.endsWith('.zip'))
    );
  }

  if (platform === 'win32') {
    return (
      findBy((n) => n.includes('win-x64-setup') && n.endsWith('.exe')) ||
      findBy((n) => n.includes('setup') && n.endsWith('.exe')) ||
      findBy((n) => n.includes('win-x64-portable') && n.endsWith('.exe')) ||
      findBy((n) => n.endsWith('.exe'))
    );
  }

  if (platform === 'linux') {
    return (
      findBy((n) => n.endsWith('.appimage')) ||
      findBy((n) => n.endsWith('.deb'))
    );
  }

  return null;
}

export function formatPlatformLabel(platform: string, arch: string): string {
  if (platform === 'darwin') {
    return arch === 'arm64' ? 'macOS (Apple Silicon)' : 'macOS (Intel x64)';
  }
  if (platform === 'win32') {
    return `Windows (${arch})`;
  }
  if (platform === 'linux') {
    return `Linux (${arch})`;
  }
  return `${platform} (${arch})`;
}
