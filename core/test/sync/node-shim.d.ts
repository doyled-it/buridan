// Core ships no Node types (tsconfig has `types: []`). The tests use these few Node names and
// nothing else: the vector test reads and writes one JSON file and one environment variable, and
// the SQLite Store tests open `node:sqlite` databases in a temporary directory.

declare module 'node:fs' {
  export function readFileSync(path: string, encoding: 'utf8'): string;
  export function writeFileSync(path: string, data: string, encoding: 'utf8'): void;
  export function mkdtempSync(prefix: string): string;
  export function rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void;
}

declare module 'node:os' {
  export function tmpdir(): string;
}

declare module 'node:path' {
  export function join(...parts: string[]): string;
}

declare module 'node:sqlite' {
  type SqliteValue = string | number | bigint | Uint8Array | null;

  export class StatementSync {
    run(...params: SqliteValue[]): unknown;
    all(...params: SqliteValue[]): Record<string, unknown>[];
  }

  export class DatabaseSync {
    constructor(path: string);
    exec(sql: string): void;
    prepare(sql: string): StatementSync;
    close(): void;
  }
}

declare const process: { readonly env: Record<string, string | undefined> };

declare class URL {
  constructor(input: string, base?: string);
  readonly pathname: string;
}

interface ImportMeta {
  readonly url: string;
}
