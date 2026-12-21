#!/usr/bin/env node
// Runs `expo prebuild` in a scratch copy of the workspace so android/ and ios/ are never
// created in the repository.
//
//   node scripts/prebuild-scratch.mjs <outDir> [--platform android|ios|all]
//
// The scratch copy mirrors the pnpm workspace: `<outDir>/ws/{package.json, pnpm-workspace.yaml,
// node_modules, core, app}`. The root `node_modules` (the pnpm store and its relative symlinks)
// is cloned with `cp -c` (copy on write on APFS, so it costs no disk) and falls back to a plain
// copy. A plain symlink to the real `node_modules` would not do: Metro and Gradle follow
// symlinks to their real path, which is outside the scratch workspace and its watch folders. With
// a real, relative-symlink copy, `expo/metro-config` finds the workspace root by itself and
// `app/metro.config.js` needs no change. Nothing under the repository is written.
//
// The generated native projects end up in `<outDir>/ws/app/android` and `<outDir>/ws/app/ios`.
// `BURIDAN_DEV_RELAY` (read by plugins/with-dev-network.js) is passed through from the environment
// as it is; the wrapper scripts set it only for `--dev-relay`.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(appRoot, '..');

function usage(message) {
  process.stderr.write(
    `${message}\nusage: prebuild-scratch.mjs <outDir> [--platform android|ios|all]\n`,
  );
  process.exit(2);
}

let outArg;
let platform = 'all';
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  if (argv[i] === '--platform') {
    platform = argv[i + 1] ?? '';
    i += 1;
  } else if (argv[i].startsWith('--')) usage(`unknown argument ${argv[i]}`);
  else if (outArg === undefined) outArg = argv[i];
  else usage(`unexpected argument ${argv[i]}`);
}
if (!outArg) usage('an output directory is required');
if (!['android', 'ios', 'all'].includes(platform)) usage(`unknown platform ${platform}`);

const out = path.resolve(outArg);
const ws = path.join(out, 'ws');
const inside = (dir, parent) => dir === parent || dir.startsWith(`${parent}${path.sep}`);
if (
  out === repoRoot ||
  out === appRoot ||
  [appRoot, repoRoot].some((root) =>
    ['android', 'ios'].some((n) => inside(out, path.join(root, n))),
  )
) {
  usage('the output directory must not be the repository root, app/ or a native folder');
}
if (!existsSync(path.join(repoRoot, 'node_modules'))) {
  usage('run pnpm install in the repository first (no node_modules at the root)');
}

rmSync(ws, { recursive: true, force: true });
mkdirSync(ws, { recursive: true });

for (const file of ['package.json', 'pnpm-workspace.yaml']) {
  cpSync(path.join(repoRoot, file), path.join(ws, file));
}

const cloned = spawnSync('cp', [
  '-cR',
  path.join(repoRoot, 'node_modules'),
  path.join(ws, 'node_modules'),
]);
if (cloned.status !== 0) {
  rmSync(path.join(ws, 'node_modules'), { recursive: true, force: true });
  const plain = spawnSync('cp', [
    '-R',
    path.join(repoRoot, 'node_modules'),
    path.join(ws, 'node_modules'),
  ]);
  if (plain.status !== 0) {
    process.stderr.write('could not copy the workspace node_modules\n');
    process.exit(1);
  }
}

// Source copies. Relative symlinks inside the packages' node_modules stay relative, so they
// resolve to the scratch store. Tests, the scratch folder and any native folder are left out.
const skip = (root) => (src) => {
  const rel = path.relative(root, src);
  const top = rel.split(path.sep)[0];
  return !['.scratch', 'android', 'ios', '.expo', 'test', 'coverage'].includes(top);
};
cpSync(path.join(repoRoot, 'core'), path.join(ws, 'core'), {
  recursive: true,
  verbatimSymlinks: true,
  filter: skip(path.join(repoRoot, 'core')),
});
// The app folder is copied entry by entry: the scratch folder usually sits inside it, and Node's
// cpSync refuses to copy a folder into its own subfolder before the filter is consulted.
mkdirSync(path.join(ws, 'app'), { recursive: true });
for (const entry of readdirSync(appRoot)) {
  const src = path.join(appRoot, entry);
  if (!skip(appRoot)(src)) continue;
  cpSync(src, path.join(ws, 'app', entry), { recursive: true, verbatimSymlinks: true });
}

const args = ['node_modules/expo/bin/cli', 'prebuild', '--no-install', '--clean'];
if (platform !== 'all') args.push('--platform', platform);
const run = spawnSync(
  process.execPath,
  [path.join(ws, 'app', ...args[0].split('/')), ...args.slice(1)],
  {
    cwd: path.join(ws, 'app'),
    stdio: 'inherit',
    env: { ...process.env, CI: '1', EXPO_NO_TELEMETRY: '1' },
  },
);
if (run.status !== 0) process.exit(run.status ?? 1);
console.log(`\nGenerated native projects under ${path.join(ws, 'app')}`);
