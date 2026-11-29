import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { ignoreBrokenPipes } from '../electron/services/brokenPipe';

const err = (code: string) => Object.assign(new Error(code), { code });

describe('ignoreBrokenPipes', () => {
  it('swallows EPIPE and destroyed-stream errors', () => {
    const stream = new EventEmitter();
    ignoreBrokenPipes([stream]);
    expect(() => stream.emit('error', err('EPIPE'))).not.toThrow();
    expect(() => stream.emit('error', err('ERR_STREAM_DESTROYED'))).not.toThrow();
  });

  it('still surfaces other stream errors', () => {
    const stream = new EventEmitter();
    ignoreBrokenPipes([stream]);
    expect(() => stream.emit('error', err('EACCES'))).toThrow('EACCES');
  });
});
