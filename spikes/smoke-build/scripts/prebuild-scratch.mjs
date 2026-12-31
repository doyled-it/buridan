#!/usr/bin/env node
// Runs `expo prebuild` in a scratch copy so ios/ and android/ never appear in the working tree.
// Usage: node scripts/prebuild-scratch.mjs [outDir]   (default: .scratch/prebuild, git-ignored)
import { cpSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(process.argv[2] ?? path.join(root, '.scratch', 'prebuild'));

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const f of ['app.config.ts', 'package.json', 'tsconfig.json', 'index.ts', 'App.tsx']) {
  cpSync(path.join(root, f), path.join(out, f));
}
for (const d of ['src', 'plugins']) cpSync(path.join(root, d), path.join(out, d), { recursive: true });
symlinkSync(path.join(root, 'node_modules'), path.join(out, 'node_modules'), 'dir');

const run = spawnSync('npx', ['expo', 'prebuild', '--no-install', '--clean'], {
  cwd: out,
  stdio: 'inherit',
  env: { ...process.env, CI: '1' },
});
console.log(`\nGenerated native projects in ${out}`);
process.exit(run.status ?? 1);
