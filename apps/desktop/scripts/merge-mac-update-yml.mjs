#!/usr/bin/env node
/**
 * Merges one or more electron-builder `latest-mac.yml` manifests (e.g. from
 * darwin-arm64 and darwin-x64 CI jobs) into a single `latest-mac.yml` containing
 * all architecture entries in `files:` so electron-updater can resolve any arch.
 *
 * Usage:
 *   node apps/desktop/scripts/merge-mac-update-yml.mjs <outPath> <input1.yml> [input2.yml ...]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function parseMacUpdateYml(content) {
  const result = {
    version: '',
    files: [],
    path: '',
    sha512: '',
    releaseDate: '',
  };

  let inFiles = false;
  let currentFile = null;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line.trim() || line.trim().startsWith('#')) continue;

    if (line === 'files:') {
      inFiles = true;
      currentFile = null;
      continue;
    }

    if (inFiles) {
      const itemStart = line.match(/^\s*-\s+([^:]+):\s*(.*)$/);
      if (itemStart) {
        currentFile = {};
        result.files.push(currentFile);
        const key = itemStart[1].trim();
        const val = unquote(itemStart[2].trim());
        currentFile[key] = parseScalar(key, val);
        continue;
      }
      const itemProp = line.match(/^\s{4,}([^:]+):\s*(.*)$/);
      if (itemProp && currentFile) {
        const key = itemProp[1].trim();
        const val = unquote(itemProp[2].trim());
        currentFile[key] = parseScalar(key, val);
        continue;
      }
      if (!line.startsWith(' ') && !line.startsWith('\t')) {
        inFiles = false;
        currentFile = null;
      }
    }

    if (!inFiles) {
      const topMatch = line.match(/^([^:]+):\s*(.*)$/);
      if (topMatch) {
        const key = topMatch[1].trim();
        const val = unquote(topMatch[2].trim());
        if (key === 'version' || key === 'path' || key === 'sha512' || key === 'releaseDate') {
          result[key] = val;
        }
      }
    }
  }

  return result;
}

function unquote(val) {
  if ((val.startsWith("'") && val.endsWith("'")) || (val.startsWith('"') && val.endsWith('"'))) {
    return val.slice(1, -1);
  }
  return val;
}

function parseScalar(key, val) {
  if ((key === 'size' || key === 'blockMapSize') && /^\d+$/.test(val)) {
    return Number(val);
  }
  return val;
}

function yamlStr(value) {
  if (/[:#'"\n]/.test(value) || value === '') {
    return `'${value.replace(/'/g, "''")}'`;
  }
  return value;
}

export function mergeMacUpdateManifests(contents) {
  const parsed = contents.map(parseMacUpdateYml).filter((m) => m.version || m.files.length > 0);
  if (parsed.length === 0) {
    throw new Error('No valid latest-mac.yml manifests provided');
  }

  const version = parsed[0].version;
  const releaseDate = parsed.map((p) => p.releaseDate).find(Boolean) || new Date().toISOString();

  const seenUrls = new Set();
  const files = [];
  for (const manifest of parsed) {
    for (const file of manifest.files) {
      if (!file.url || seenUrls.has(file.url)) continue;
      seenUrls.add(file.url);
      files.push(file);
    }
  }

  // Prefer arm64 zip as top-level fallback path if present, otherwise first file
  const primary =
    files.find((f) => /arm64.*\.zip$/i.test(f.url)) ||
    files.find((f) => /\.zip$/i.test(f.url)) ||
    files[0] || {
      url: parsed[0].path,
      sha512: parsed[0].sha512,
    };

  const lines = [`version: ${yamlStr(version)}`, 'files:'];
  for (const f of files) {
    lines.push(`  - url: ${yamlStr(String(f.url || ''))}`);
    if (f.sha512) lines.push(`    sha512: ${yamlStr(String(f.sha512))}`);
    if (typeof f.size === 'number') lines.push(`    size: ${f.size}`);
    if (typeof f.blockMapSize === 'number') lines.push(`    blockMapSize: ${f.blockMapSize}`);
  }
  if (primary?.url) lines.push(`path: ${yamlStr(String(primary.url))}`);
  if (primary?.sha512) lines.push(`sha512: ${yamlStr(String(primary.sha512))}`);
  lines.push(`releaseDate: ${yamlStr(releaseDate)}`);

  return lines.join('\n') + '\n';
}

// CLI entrypoint
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , outPath, ...inputPaths] = process.argv;
  if (!outPath || inputPaths.length === 0) {
    console.error('Usage: node merge-mac-update-yml.mjs <outPath> <input1.yml> [input2.yml ...]');
    process.exit(1);
  }
  const contents = inputPaths
    .filter((p) => fs.existsSync(p))
    .map((p) => fs.readFileSync(p, 'utf8'));
  const merged = mergeMacUpdateManifests(contents);
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, merged, 'utf8');
  console.log(`Merged ${contents.length} latest-mac.yml file(s) -> ${outPath}`);
}
