// Core ships no Node types (tsconfig has `types: []`). The vector test reads
// and writes one JSON file and one environment variable; these are the only
// Node names it uses.

declare module 'node:fs' {
  export function readFileSync(path: string, encoding: 'utf8'): string;
  export function writeFileSync(path: string, data: string, encoding: 'utf8'): void;
}

declare const process: { readonly env: Record<string, string | undefined> };

declare class URL {
  constructor(input: string, base?: string);
  readonly pathname: string;
}

interface ImportMeta {
  readonly url: string;
}
