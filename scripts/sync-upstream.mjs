#!/usr/bin/env node
/**
 * Syncs vendored runtime modules (core/, crawlers/, LICENSE) from
 * dengmeiluan/ticket-monitoring into services/ticket-scraper/vendor/ticket_monitoring.
 *
 * Usage:
 *   node scripts/sync-upstream.mjs [--repo <url>] [--ref <branch|tag|sha>] [--dry-run]
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_REPO = 'https://github.com/dengmeiluan/ticket-monitoring.git';
const IGNORED_UPSTREAM_DEPS = new Set(['uiautomator2', 'apscheduler']);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const scraperRoot = path.join(repoRoot, 'services', 'ticket-scraper');
const vendorRoot = path.join(scraperRoot, 'vendor', 'ticket_monitoring');
const noticesPath = path.join(scraperRoot, 'THIRD_PARTY_NOTICES.md');
const localReqsPath = path.join(scraperRoot, 'requirements.txt');

function printHelp() {
  console.log(`Sync vendored dengmeiluan/ticket-monitoring runtime modules.

Usage:
  node scripts/sync-upstream.mjs [options]

Options:
  --repo <url>   Upstream git repository URL (default: ${DEFAULT_REPO})
  --ref <ref>    Optional branch, tag, or commit SHA to checkout
  --dry-run      Inspect upstream commit and dependency diff without modifying files
  --help, -h     Show this help message
`);
}

function parseArgs(argv) {
  let repo = DEFAULT_REPO;
  let ref = '';
  let dryRun = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--repo') {
      repo = (argv[++i] || '').trim();
      if (!repo) throw new Error('--repo requires a URL');
    } else if (arg.startsWith('--repo=')) {
      repo = arg.slice('--repo='.length).trim();
    } else if (arg === '--ref') {
      ref = (argv[++i] || '').trim();
      if (!ref) throw new Error('--ref requires a branch, tag, or SHA');
    } else if (arg.startsWith('--ref=')) {
      ref = arg.slice('--ref='.length).trim();
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { repo, ref, dryRun };
}

function normalizePkgName(raw) {
  const cleaned = raw.trim().toLowerCase().replace(/[_-]+/g, '-');
  if (cleaned === 'opencv-python' || cleaned === 'opencv-python-headless') {
    return 'opencv-python';
  }
  return cleaned;
}

function parseRequirements(filePath) {
  if (!fs.existsSync(filePath)) return new Set();
  const names = new Set();
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const stripped = line.split('#', 1)[0].trim();
    if (!stripped || stripped.startsWith('-')) continue;
    const match = stripped.match(/^([A-Za-z0-9_.-]+)/);
    if (!match) continue;
    names.add(normalizePkgName(match[1]));
  }
  return names;
}

function copyFilteredDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === '__pycache__' || entry.name === '.DS_Store' || entry.name.endsWith('.pyc')) {
      continue;
    }
    const srcPath = path.join(src, entry.name);
    const dstPath = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyFilteredDir(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

function runGit(args, cwd) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function main() {
  const { repo, ref, dryRun } = parseArgs(process.argv.slice(2));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-upstream-sync-'));

  try {
    console.log(`Cloning ${repo}${ref ? ` (${ref})` : ''}...`);
    const cloneArgs = ['clone', '--depth', '1', '--filter=blob:limit=200k'];
    if (ref && !/^[0-9a-f]{7,40}$/i.test(ref)) {
      cloneArgs.push('--branch', ref);
    }
    cloneArgs.push(repo, tmpDir);
    runGit(cloneArgs);

    if (ref && /^[0-9a-f]{7,40}$/i.test(ref)) {
      runGit(['fetch', '--depth', '1', 'origin', ref], tmpDir);
      runGit(['checkout', 'FETCH_HEAD'], tmpDir);
    }

    const upstreamSha = runGit(['rev-parse', '--short', 'HEAD'], tmpDir);
    const upstreamDate = runGit(['log', '-1', '--format=%cs'], tmpDir);

    for (const required of ['core', 'crawlers', 'LICENSE']) {
      if (!fs.existsSync(path.join(tmpDir, required))) {
        throw new Error(`Upstream repository missing expected entry: ${required}`);
      }
    }

    const upstreamReqs = parseRequirements(path.join(tmpDir, 'requirements.txt'));
    const localReqs = parseRequirements(localReqsPath);
    const missingDeps = [...upstreamReqs].filter(
      (pkg) => !IGNORED_UPSTREAM_DEPS.has(pkg) && !localReqs.has(pkg),
    );

    if (!dryRun) {
      fs.rmSync(vendorRoot, { recursive: true, force: true });
      fs.mkdirSync(vendorRoot, { recursive: true });
      copyFilteredDir(path.join(tmpDir, 'core'), path.join(vendorRoot, 'core'));
      copyFilteredDir(path.join(tmpDir, 'crawlers'), path.join(vendorRoot, 'crawlers'));
      fs.copyFileSync(path.join(tmpDir, 'LICENSE'), path.join(vendorRoot, 'LICENSE'));

      if (fs.existsSync(noticesPath)) {
        const currentNotices = fs.readFileSync(noticesPath, 'utf8');
        const updatedNotices = currentNotices.replace(
          /Vendored upstream commit:\s*`[^`]+`/,
          `Vendored upstream commit: \`${upstreamSha}\``,
        );
        if (updatedNotices !== currentNotices) {
          fs.writeFileSync(noticesPath, updatedNotices, 'utf8');
        }
      }
    }

    console.log(
      JSON.stringify(
        {
          upstream_sha: upstreamSha,
          upstream_date: upstreamDate,
          dry_run: dryRun,
          missing_dependencies: missingDeps,
        },
        null,
        2,
      ),
    );
    if (missingDeps.length > 0) {
      console.warn(
        `WARNING: Upstream requirements.txt contains new packages not in services/ticket-scraper/requirements.txt: ${missingDeps.join(', ')}`,
      );
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main();
