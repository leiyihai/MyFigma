#!/usr/bin/env node
/**
 * Build single-source image tools artifacts and stage them into a Ligma scratch
 * checkout's `src-tauri/gen/pigma-image-tools/` directory for `build.rs`.
 *
 * Usage:
 *   node tools/ligma-pi-panel/prepare-image-tools.mjs <ligma-scratch-dir>
 *   node tools/ligma-pi-panel/prepare-image-tools.mjs --out <output-dir>
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..', '..');
const figmaToolsRoot = path.join(repoRoot, 'tools', 'figma-tools');
const mattingPluginDir = path.join(figmaToolsRoot, 'image-matting-plugin');
const nineSlicePluginDir = path.join(figmaToolsRoot, 'nine-slice-plugin');
const mattingCoreEntry = path.join(figmaToolsRoot, 'packages', 'image-matting', 'src', 'index.ts');

function parseOutDir(argv) {
  const args = argv.slice(2);
  if (args.length === 0) {
    throw new Error(
      'Usage: node tools/ligma-pi-panel/prepare-image-tools.mjs <ligma-scratch-dir> | --out <output-dir>'
    );
  }
  if (args[0] === '--out') {
    if (!args[1]) throw new Error('--out requires a directory path');
    return path.resolve(args[1]);
  }
  return path.join(path.resolve(args[0]), 'src-tauri', 'gen', 'pigma-image-tools');
}

function buildPlugin(pluginDir) {
  const buildScript = path.join(pluginDir, 'build.mjs');
  execFileSync(process.execPath, [buildScript], { cwd: pluginDir, stdio: 'inherit' });
  const manifestPath = path.join(pluginDir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!manifest.main || !manifest.ui) {
    throw new Error(`Invalid manifest (missing main/ui): ${manifestPath}`);
  }
  const codePath = path.resolve(pluginDir, manifest.main);
  const uiPath = path.resolve(pluginDir, manifest.ui);
  if (!fs.existsSync(codePath)) throw new Error(`Built plugin main not found: ${codePath}`);
  if (!fs.existsSync(uiPath)) throw new Error(`Built plugin UI not found: ${uiPath}`);
  return {
    id: String(manifest.id || ''),
    name: String(manifest.name || ''),
    codePath,
    uiPath,
  };
}

async function bundleMattingCore(outFile) {
  const requireFromMatting = createRequire(path.join(mattingPluginDir, 'package.json'));
  const esbuild = requireFromMatting('esbuild');
  await esbuild.build({
    entryPoints: [mattingCoreEntry],
    bundle: true,
    format: 'iife',
    globalName: 'PigmaImageMatting',
    platform: 'browser',
    target: 'es2020',
    outfile: outFile,
    logLevel: 'info',
  });
}

async function main() {
  const outDir = parseOutDir(process.argv);
  fs.mkdirSync(outDir, { recursive: true });

  console.log('[prepare-image-tools] Building image-matting-plugin...');
  const matting = buildPlugin(mattingPluginDir);
  console.log('[prepare-image-tools] Building nine-slice-plugin...');
  const nineSlice = buildPlugin(nineSlicePluginDir);

  const mattingCoreOut = path.join(outDir, 'matting-core.js');
  console.log('[prepare-image-tools] Bundling packages/image-matting -> matting-core.js...');
  await bundleMattingCore(mattingCoreOut);

  const copies = [
    [matting.codePath, path.join(outDir, 'image-matting-code.js')],
    [matting.uiPath, path.join(outDir, 'image-matting-ui.html')],
    [nineSlice.codePath, path.join(outDir, 'nine-slice-code.js')],
    [nineSlice.uiPath, path.join(outDir, 'nine-slice-ui.html')],
  ];
  for (const [src, dst] of copies) {
    fs.copyFileSync(src, dst);
  }

  const allOutputs = [
    mattingCoreOut,
    ...copies.map(([, dst]) => dst),
  ];
  for (const file of allOutputs) {
    const stat = fs.statSync(file);
    if (stat.size === 0) throw new Error(`Generated artifact is empty: ${file}`);
    console.log(`  staged ${path.basename(file)} (${stat.size} bytes)`);
  }
  console.log(`[prepare-image-tools] Ready in ${outDir}`);
}

main().catch((error) => {
  console.error('[prepare-image-tools] Failed:', error);
  process.exit(1);
});
