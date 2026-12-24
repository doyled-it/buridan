// Copies a source tree for the prebuild scratch workspace and leaves one folder out: the build output
// folder, which may sit anywhere inside the tree. Node's `cpSync` refuses to copy a folder into its own
// subfolder before it consults any filter, so a folder that contains the output folder is created and
// filled entry by entry instead, and the output folder is skipped.
import { cpSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const contains = (parent, child) => child.startsWith(`${parent}${path.sep}`);

/**
 * @param {string} src a file or folder
 * @param {string} dest where it goes
 * @param {{ avoid: string, keep: (src: string) => boolean }} opts `avoid` is the absolute folder to
 *   leave out; `keep` is asked about every path before it is copied.
 */
export function copyAround(src, dest, { avoid, keep }) {
  const from = path.resolve(src);
  if (from === avoid || !keep(from)) return;
  if (statSync(from).isDirectory() && contains(from, avoid)) {
    mkdirSync(dest, { recursive: true });
    for (const entry of readdirSync(from)) {
      copyAround(path.join(from, entry), path.join(dest, entry), { avoid, keep });
    }
    return;
  }
  cpSync(from, dest, { recursive: true, verbatimSymlinks: true, filter: keep });
}
