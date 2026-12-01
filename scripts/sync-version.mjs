#!/usr/bin/env node
/**
 * Synchronizes the monorepo version across root package.json, workspace packages,
 * and the Python backend fallback version file (apps/server/farewatch/version.py).
 *
 * Usage:
 *   node scripts/sync-version.mjs [version]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

const rootPkgPath = path.join(repoRoot, 'package.json');
const rootPkg = JSON.parse(fs.readFileSync(rootPkgPath, 'utf8'));

const rawArg = (process.argv[2] || '').trim().replace(/^v/i, '');
const targetVersion = rawArg || String(rootPkg.version || '').trim().replace(/^v/i, '');

if (!targetVersion || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(targetVersion)) {
  console.error(`Invalid semver version: "${targetVersion}"`);
  process.exit(1);
}

const packageFiles = [
  'package.json',
  'packages/shared/package.json',
  'apps/web/package.json',
  'apps/desktop/package.json',
];

for (const relPath of packageFiles) {
  const fullPath = path.join(repoRoot, relPath);
  const pkg = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
  if (pkg.version !== targetVersion) {
    pkg.version = targetVersion;
    fs.writeFileSync(fullPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');
  }
}

const versionPyPath = path.join(repoRoot, 'apps/server/farewatch/version.py');
const versionPyContent = `import os\n\nAPP_VERSION = os.environ.get('APP_VERSION', '').strip() or '${targetVersion}'\n`;
fs.writeFileSync(versionPyPath, versionPyContent, 'utf8');

console.log(`Synced monorepo version to ${targetVersion}`);
