// A packaged app launched from a desktop entry or a terminal that has since closed
// has no reader on stdout/stderr. Node then reports each console write as an EPIPE
// 'error' on the stream, and with no listener that becomes an uncaught exception
// (Electron shows it as a "JavaScript error occurred in the main process" dialog).
// Logging is best effort, so drop those writes instead of crashing.

import type { EventEmitter } from 'node:events';

const IGNORED = new Set(['EPIPE', 'ERR_STREAM_DESTROYED']);

export function ignoreBrokenPipes(streams: EventEmitter[] = [process.stdout, process.stderr]) {
  for (const stream of streams) {
    stream.on('error', (err: NodeJS.ErrnoException) => {
      if (IGNORED.has(err?.code ?? '')) return;
      throw err;
    });
  }
}
