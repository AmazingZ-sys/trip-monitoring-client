#!/usr/bin/env node
/**
 * Downloads a standalone Python 3.12 runtime (python-build-standalone) into
 * apps/desktop/resources/python and installs minimal backend/scraper dependencies.
 * Designed for GitHub Actions release builds across Windows, macOS, and Linux.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, '..');
const targetDir = path.join(desktopRoot, 'resources', 'python');

const RELEASE_TAG = '20241206';
const PYTHON_VER = '3.12.8';
const BASE_URL = `https://github.com/astral-sh/python-build-standalone/releases/download/${RELEASE_TAG}`;

const ARCHIVES = {
  'win32-x64': `cpython-${PYTHON_VER}+${RELEASE_TAG}-x86_64-pc-windows-msvc-install_only_stripped.tar.gz`,
  'darwin-arm64': `cpython-${PYTHON_VER}+${RELEASE_TAG}-aarch64-apple-darwin-install_only_stripped.tar.gz`,
  'darwin-x64': `cpython-${PYTHON_VER}+${RELEASE_TAG}-x86_64-apple-darwin-install_only_stripped.tar.gz`,
  'linux-x64': `cpython-${PYTHON_VER}+${RELEASE_TAG}-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz`,
};

const platformKey = process.env.TARGET_PLATFORM || `${process.platform}-${process.arch}`;
const archiveName = ARCHIVES[platformKey];
if (!archiveName) {
  throw new Error(`Unsupported target platform for standalone Python: ${platformKey}`);
}

const hostKey = `${process.platform}-${process.arch}`;
console.log(`Preparing standalone Python for ${platformKey} (host: ${hostKey})...`);
if (platformKey === 'darwin-arm64' && hostKey === 'darwin-x64') {
  throw new Error(
    'Cannot execute arm64 Python pip install on an Intel (x64) macOS host. Build darwin-arm64 on Apple Silicon or CI (macos-latest).',
  );
}

const archivePath = path.join(desktopRoot, 'resources', archiveName);
fs.mkdirSync(path.dirname(targetDir), { recursive: true });
if (fs.existsSync(targetDir)) {
  fs.rmSync(targetDir, { recursive: true, force: true });
}

console.log(`Downloading ${archiveName}...`);
const res = await fetch(`${BASE_URL}/${archiveName}`);
if (!res.ok) {
  throw new Error(`Failed to download Python runtime: HTTP ${res.status}`);
}
const buffer = Buffer.from(await res.arrayBuffer());
fs.writeFileSync(archivePath, buffer);

const tarBin = process.platform === 'win32'
  ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
  : 'tar';
execFileSync(tarBin, ['-xzf', archivePath, '-C', path.dirname(targetDir)], { stdio: 'inherit' });
fs.unlinkSync(archivePath);

const pythonExe = platformKey.startsWith('win32')
  ? path.join(targetDir, 'python.exe')
  : path.join(targetDir, 'bin', 'python3');

if (!fs.existsSync(pythonExe)) {
  throw new Error(`Expected standalone Python executable at ${pythonExe}`);
}

console.log(`Installing Python packages with ${pythonExe}...`);
execFileSync(
  pythonExe,
  [
    '-m',
    'pip',
    'install',
    '--no-cache-dir',
    'Flask==3.1.3',
    'waitress==3.0.2',
    'httpx>=0.27,<1',
    'playwright>=1.44.0',
    'PyYAML>=6.0',
    'Pillow>=10.0',
    'numpy>=1.26',
    'opencv-python-headless>=4.8',
    'zstandard>=0.22.0',
    'tzdata>=2024.1',
  ],
  { stdio: 'inherit' },
);
console.log('Standalone Python runtime ready at:', targetDir);
