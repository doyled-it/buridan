declare const __dirname: string;
const path = jest.requireActual<{ join(...p: string[]): string }>('path');
const fs = jest.requireActual<{ readFileSync(p: string, e: 'utf8'): string }>('fs');

const file = path.join(__dirname, '../../../docs/superpowers/plans/pairing-screens-checks.md');

describe('pairing-screens-checks.md', () => {
  it('exists, has the table header and no em dash', () => {
    const text = fs.readFileSync(file, 'utf8');
    expect(text).toContain('| Check | Where it runs | Merge or owed | Result | Date | Evidence |');
    expect(text).toContain('## The builds');
    expect(text).toContain('## Manual script for the end-to-end flow');
    expect(text).not.toContain('\u2014');
  });
});
