#!/usr/bin/env node
/**
 * Rasterizes apps/desktop/build/icon.svg and tray-icon.svg into:
 *   - icon.icns (macOS)
 *   - icon.ico  (Windows multi-resolution PNG-in-ICO)
 *   - icon.png  (512x512 Linux / window icon)
 *   - tray-icon.png (32x32 colored tray icon)
 *   - tray-iconTemplate.png (18x18 macOS template tray icon)
 *   - tray-iconTemplate@2x.png (36x36 macOS Retina template tray icon)
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, '..');
const buildDir = path.join(desktopRoot, 'build');

const iconSvgPath = path.join(buildDir, 'icon.svg');
const traySvgPath = path.join(buildDir, 'tray-icon.svg');

function buildIcoFromPngBuffers(entries) {
  // entries: Array<{ size: number, data: Buffer }>
  const count = entries.length;
  const headerSize = 6 + count * 16;
  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = ICO
  header.writeUInt16LE(count, 4);

  let offset = headerSize;
  const chunks = [header];

  entries.forEach((entry, idx) => {
    const dirOffset = 6 + idx * 16;
    const dim = entry.size >= 256 ? 0 : entry.size;
    header.writeUInt8(dim, dirOffset); // width
    header.writeUInt8(dim, dirOffset + 1); // height
    header.writeUInt8(0, dirOffset + 2); // color palette
    header.writeUInt8(0, dirOffset + 3); // reserved
    header.writeUInt16LE(1, dirOffset + 4); // color planes
    header.writeUInt16LE(32, dirOffset + 6); // bits per pixel
    header.writeUInt32LE(entry.data.length, dirOffset + 8); // size
    header.writeUInt32LE(offset, dirOffset + 12); // offset
    offset += entry.data.length;
    chunks.push(entry.data);
  });

  return Buffer.concat(chunks);
}

function findElectronBinary() {
  const candidates = [
    path.join(desktopRoot, 'node_modules', 'electron'),
    path.resolve(desktopRoot, '..', '..', 'node_modules', 'electron'),
  ];
  for (const pkgDir of candidates) {
    if (!fs.existsSync(pkgDir)) continue;
    const pathTxt = path.join(pkgDir, 'path.txt');
    if (fs.existsSync(pathTxt)) {
      const bin = path.join(pkgDir, 'dist', fs.readFileSync(pathTxt, 'utf8').trim());
      if (fs.existsSync(bin)) return bin;
    }
  }
  return null;
}

function renderWithElectron(electronBin, jobs) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-icons-'));
  const runnerPath = path.join(tmpDir, 'render.cjs');
  const jobsPath = path.join(tmpDir, 'jobs.json');
  fs.writeFileSync(jobsPath, JSON.stringify(jobs), 'utf-8');

  const runnerCode = `
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');

const jobsFile = process.argv[process.argv.length - 1];
const jobs = JSON.parse(fs.readFileSync(jobsFile, 'utf8'));

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  try {
    const win = new BrowserWindow({
      show: false,
      width: 1024,
      height: 1024,
      transparent: true,
      webPreferences: {
        sandbox: false,
        contextIsolation: false,
        nodeIntegration: false,
      },
    });
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<!doctype html><html><body style="margin:0;background:transparent"></body></html>'));

    for (const job of jobs) {
      const svgContent = fs.readFileSync(job.svgPath, 'utf8');
      const dataUrl = await win.webContents.executeJavaScript(\`
        new Promise((resolve, reject) => {
          const svg = \${JSON.stringify(svgContent)};
          const size = \${job.size};
          const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
          const url = URL.createObjectURL(blob);
          const img = new Image();
          img.onload = () => {
            const canvas = document.createElement('canvas');
            canvas.width = size;
            canvas.height = size;
            const ctx = canvas.getContext('2d');
            ctx.clearRect(0, 0, size, size);
            ctx.drawImage(img, 0, 0, size, size);
            URL.revokeObjectURL(url);
            resolve(canvas.toDataURL('image/png'));
          };
          img.onerror = (e) => {
            URL.revokeObjectURL(url);
            reject(new Error('Failed to load SVG: ' + String(e)));
          };
          img.src = url;
        })
      \`);
      const base64 = dataUrl.replace(/^data:image\\/png;base64,/, '');
      fs.writeFileSync(job.outPath, Buffer.from(base64, 'base64'));
    }
    app.exit(0);
  } catch (err) {
    console.error(err);
    app.exit(1);
  }
});
`;
  fs.writeFileSync(runnerPath, runnerCode, 'utf-8');

  try {
    execFileSync(electronBin, [runnerPath, jobsPath], {
      stdio: 'inherit',
      env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function renderWithQlmanageFallback(jobs) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-ql-'));
  try {
    const masterBySvg = new Map();
    for (const job of jobs) {
      let masterPng = masterBySvg.get(job.svgPath);
      if (!masterPng) {
        execFileSync('qlmanage', ['-t', '-s', '1024', '-o', tmpDir, job.svgPath], {
          stdio: 'ignore',
        });
        const rendered = path.join(tmpDir, `${path.basename(job.svgPath)}.png`);
        if (!fs.existsSync(rendered)) {
          throw new Error(`qlmanage failed to render ${job.svgPath}`);
        }
        masterPng = rendered;
        masterBySvg.set(job.svgPath, masterPng);
      }
      if (job.size === 1024) {
        fs.copyFileSync(masterPng, job.outPath);
      } else {
        execFileSync('sips', ['-z', String(job.size), String(job.size), masterPng, '--out', job.outPath], {
          stdio: 'ignore',
        });
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function main() {
  if (!fs.existsSync(iconSvgPath) || !fs.existsSync(traySvgPath)) {
    throw new Error(`Missing source SVGs in ${buildDir}`);
  }

  const iconsetDir = path.join(buildDir, 'icon.iconset');
  fs.rmSync(iconsetDir, { recursive: true, force: true });
  fs.mkdirSync(iconsetDir, { recursive: true });

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-png-'));
  try {
    const iconSizes = [16, 32, 48, 64, 128, 256, 512, 1024];
    const jobs = iconSizes.map((size) => ({
      svgPath: iconSvgPath,
      size,
      outPath: path.join(workDir, `icon-${size}.png`),
    }));

    const trayTemplate1x = path.join(buildDir, 'tray-iconTemplate.png');
    const trayTemplate2x = path.join(buildDir, 'tray-iconTemplate@2x.png');
    const trayColored = path.join(buildDir, 'tray-icon.png');
    const mainPng = path.join(buildDir, 'icon.png');

    jobs.push(
      { svgPath: traySvgPath, size: 18, outPath: trayTemplate1x },
      { svgPath: traySvgPath, size: 36, outPath: trayTemplate2x },
      { svgPath: iconSvgPath, size: 32, outPath: trayColored },
    );

    const electronBin = findElectronBinary();
    if (electronBin) {
      console.log(`Rasterizing SVGs using Electron (${electronBin})...`);
      renderWithElectron(electronBin, jobs);
    } else if (process.platform === 'darwin') {
      console.log('Rasterizing SVGs using qlmanage fallback...');
      renderWithQlmanageFallback(jobs);
    } else {
      throw new Error('No SVG rasterizer available (Electron binary not found)');
    }

    // Main 512x512 icon.png
    fs.copyFileSync(path.join(workDir, 'icon-512.png'), mainPng);

    // Windows multi-resolution icon.ico (16, 32, 48, 64, 128, 256)
    const icoEntries = [16, 32, 48, 64, 128, 256].map((size) => ({
      size,
      data: fs.readFileSync(path.join(workDir, `icon-${size}.png`)),
    }));
    fs.writeFileSync(path.join(buildDir, 'icon.ico'), buildIcoFromPngBuffers(icoEntries));

    // macOS .iconset -> icon.icns
    const iconsetMapping = [
      ['icon_16x16.png', 16],
      ['icon_16x16@2x.png', 32],
      ['icon_32x32.png', 32],
      ['icon_32x32@2x.png', 64],
      ['icon_128x128.png', 128],
      ['icon_128x128@2x.png', 256],
      ['icon_256x256.png', 256],
      ['icon_256x256@2x.png', 512],
      ['icon_512x512.png', 512],
      ['icon_512x512@2x.png', 1024],
    ];
    for (const [name, size] of iconsetMapping) {
      fs.copyFileSync(path.join(workDir, `icon-${size}.png`), path.join(iconsetDir, name));
    }

    if (process.platform === 'darwin') {
      execFileSync('iconutil', ['-c', 'icns', iconsetDir, '-o', path.join(buildDir, 'icon.icns')], {
        stdio: 'inherit',
      });
    } else {
      console.log('Skipping iconutil (non-macOS host); icon.icns left untouched.');
    }

    console.log('Generated icons in:', buildDir);
  } finally {
    fs.rmSync(iconsetDir, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

main();
