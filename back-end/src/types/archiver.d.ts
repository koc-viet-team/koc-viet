// Minimal typing for the parts of archiver@5 used by lib/contractExport.ts.
declare module 'archiver' {
  import type { Readable } from 'node:stream';

  interface Archiver extends Readable {
    append(source: string | Buffer, data: { name: string; date?: Date }): this;
    finalize(): Promise<void>;
  }

  function archiver(format: 'zip', options?: { zlib?: { level?: number } }): Archiver;
  export default archiver;
}
