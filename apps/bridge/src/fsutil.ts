import { writeSync } from 'node:fs';

/**
 * File helpers with no imports beyond `node:fs`, so the hook command (which loads only what
 * it needs, for a fast start) can use them without pulling in the event contract.
 */

/** `writeSync` may write less than asked: loop until everything is written. */
export function writeFully(fd: number, text: string): void {
  const buffer = Buffer.from(text);
  let offset = 0;
  while (offset < buffer.length) offset += writeSync(fd, buffer, offset, buffer.length - offset);
}
