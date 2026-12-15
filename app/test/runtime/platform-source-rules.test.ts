// Greps over the runtime source for the logging rules of app-runtime design section 7: no console
// call at all, and no secret-typed identifier inside a template string. The jest runtime has no
// Node typings in the app package, so the file system comes in through requireActual.
type Fs = {
  readdirSync(
    p: string,
    o: { withFileTypes: true },
  ): Array<{ name: string; isDirectory(): boolean }>;
  readFileSync(p: string, enc: 'utf8'): string;
};
const fs = jest.requireActual<Fs>('fs');
const path = jest.requireActual<{ join(...p: string[]): string }>('path');

declare const __dirname: string;
const RUNTIME = path.join(__dirname, '..', '..', 'src', 'runtime');

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...sources(p));
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(p);
  }
  return out;
}

/** The text of every `${...}` expression inside template literals (nesting handled one level). */
function templateExpressions(src: string): string[] {
  const found: string[] = [];
  const re = /`(?:\\.|[^`\\])*`/gs;
  for (const lit of src.match(re) ?? []) {
    let i = 0;
    while ((i = lit.indexOf('${', i)) !== -1) {
      let depth = 1;
      let j = i + 2;
      while (j < lit.length && depth > 0) {
        if (lit[j] === '{') depth += 1;
        else if (lit[j] === '}') depth -= 1;
        j += 1;
      }
      found.push(lit.slice(i + 2, j - 1));
      i = j;
    }
  }
  return found;
}

const SECRET_IDENTIFIER =
  /(^|[^A-Za-z0-9_$])(\w*seed\w*|ck|\w*coupleKey\w*|\w*secret\w*)(?![A-Za-z0-9_$])/i;

describe('runtime source rules', () => {
  const files = sources(RUNTIME);

  it('finds the platform adapters', () => {
    expect(files.length).toBeGreaterThanOrEqual(10);
  });

  it('has no console. anywhere', () => {
    const hits = files.filter((f) => /\bconsole\s*\./.test(fs.readFileSync(f, 'utf8')));
    expect(hits).toEqual([]);
  });

  it('has no secret-typed identifier inside a template string', () => {
    const hits: string[] = [];
    for (const f of files) {
      for (const expr of templateExpressions(fs.readFileSync(f, 'utf8'))) {
        if (SECRET_IDENTIFIER.test(expr)) hits.push(`${f}: ${expr}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it('the matcher itself catches what it should', () => {
    const bad = [
      '`x ${seed}`',
      '`x ${a.coupleKey}`',
      '`${this.signSeed.length}`',
      '`${ck}`',
      '`${secret}`',
    ];
    for (const s of bad) {
      expect(templateExpressions(s).some((e) => SECRET_IDENTIFIER.test(e))).toBe(true);
    }
    const fine = ['`x ${name}`', '`${lock}`', '`${stack}`', '`${a.b}`', '`${check}`'];
    for (const s of fine) {
      expect(templateExpressions(s).some((e) => SECRET_IDENTIFIER.test(e))).toBe(false);
    }
  });
});
