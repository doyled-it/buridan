declare const __dirname: string;
const path = jest.requireActual<{
  resolve(...p: string[]): string;
  relative(a: string, b: string): string;
  join(...p: string[]): string;
}>('path');
const fs = jest.requireActual<{
  readdirSync(
    p: string,
    o: { withFileTypes: true },
  ): { name: string; isDirectory(): boolean; isFile(): boolean }[];
  readFileSync(p: string, e: 'utf8'): string;
}>('fs');

// Source text must carry no em dash and no emoji (AGENTS.md, Writing).
// Scans every .ts and .tsx file under app/src and core/src. Test files are
// not scanned, because existing tests may legitimately hold emoji fixtures.

const ROOTS = [path.resolve(__dirname, '../src'), path.resolve(__dirname, '../../core/src')];
const REPO = path.resolve(__dirname, '../..');
const EM_DASH = '\u2014';
const EMOJI = /\p{Emoji_Presentation}/u;

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...sourceFiles(full));
    } else if (entry.isFile() && /\.tsx?$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function violations(): string[] {
  const found: string[] = [];
  for (const root of ROOTS) {
    for (const file of sourceFiles(root)) {
      const lines = fs.readFileSync(file, 'utf8').split('\n');
      lines.forEach((line: string, index: number) => {
        const rel = path.relative(REPO, file);
        if (line.includes(EM_DASH)) {
          found.push(`${rel}:${index + 1} contains an em dash`);
        }
        if (EMOJI.test(line)) {
          found.push(`${rel}:${index + 1} contains an emoji`);
        }
      });
    }
  }
  return found;
}

describe('source text hygiene', () => {
  it('finds no em dash and no emoji in app/src or core/src', () => {
    expect(violations()).toEqual([]);
  });
});
