// The prebuild scratch copy must work with an output folder anywhere under app/ (Node's cpSync
// refuses to copy a folder into its own subfolder, before any filter runs). `copyAround` copies a tree
// and leaves out the output folder; it runs here in a child process because it is a plain Node module.

import { childProcess, fs, nodeBinary, path } from './plugin-fixture';

declare const __dirname: string;

const MODULE = path.join(__dirname, '../../scripts/copy-around.mjs');

function copy(src: string, dest: string, avoid: string, drop: string[] = []): void {
  const code = `
    import { copyAround } from ${JSON.stringify(`file://${MODULE}`)};
    const [src, dest, avoid, ...drop] = process.argv.slice(1);
    copyAround(src, dest, { avoid, keep: (p) => !drop.some((d) => p.split('/').includes(d)) });
  `;
  const r = childProcess.spawnSync(
    nodeBinary,
    ['--input-type=module', '-e', code, src, dest, avoid, ...drop],
    { encoding: 'utf8' },
  );
  if (r.status !== 0) throw new Error(`copyAround failed: ${r.stderr}`);
}

function tree(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else out.push(path.relative(root, full));
    }
  };
  walk(root);
  return out.sort();
}

function sandbox(): { src: string; dest: string } {
  const root = fs.mkdtempSync(
    path.join(fs.realpathSync(require('node:os').tmpdir()), 'copy-around-'),
  );
  const src = path.join(root, 'app');
  fs.mkdirSync(path.join(src, 'src'), { recursive: true });
  fs.writeFileSync(path.join(src, 'package.json'), '{}');
  fs.writeFileSync(path.join(src, 'src', 'a.ts'), 'a');
  fs.mkdirSync(path.join(src, 'build', 'out', 'ws'), { recursive: true });
  fs.writeFileSync(path.join(src, 'build', 'out', 'ws', 'big.bin'), 'x');
  fs.writeFileSync(path.join(src, 'build', 'keep.txt'), 'k');
  fs.mkdirSync(path.join(src, '.scratch', 'android'), { recursive: true });
  fs.writeFileSync(path.join(src, '.scratch', 'android', 'log'), 'l');
  return { src, dest: path.join(root, 'ws', 'app') };
}

describe('copyAround', () => {
  it('copies an output folder that sits inside a folder of the tree out of the copy', () => {
    const { src, dest } = sandbox();
    copy(src, dest, path.join(src, 'build', 'out'), ['.scratch']);
    expect(tree(dest)).toEqual(['build/keep.txt', 'package.json', 'src/a.ts']);
  });

  it('copies everything when the output folder is outside the tree', () => {
    const { src, dest } = sandbox();
    copy(src, dest, path.join(path.dirname(src), 'elsewhere'));
    expect(tree(dest)).toEqual([
      '.scratch/android/log',
      'build/keep.txt',
      'build/out/ws/big.bin',
      'package.json',
      'src/a.ts',
    ]);
  });

  it('leaves out a top-level output folder too', () => {
    const { src, dest } = sandbox();
    copy(src, dest, path.join(src, '.scratch'));
    expect(tree(dest)).toEqual([
      'build/keep.txt',
      'build/out/ws/big.bin',
      'package.json',
      'src/a.ts',
    ]);
  });
});
