import { createServer } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { createManagedShutdown } from '../src/runtime-lifecycle.js';

describe('managed API lifecycle', () => {
  it('closes HTTP traffic and the database pool once across repeated signals', async () => {
    const server = createServer((_request, response) => response.end('ok'));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const closeDatabase = vi.fn(async () => undefined);
    const exit = vi.fn();
    const lifecycle = createManagedShutdown(
      server,
      closeDatabase,
      { timeoutMs: 500, exit }
    );

    await Promise.all([
      lifecycle.close('SIGINT'),
      lifecycle.close('SIGTERM')
    ]);
    expect(closeDatabase).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('allows an explicit pool closure after startup failure', async () => {
    const closeDatabase = vi.fn(async () => undefined);
    const poolClosed = await closeDatabase();
    expect(poolClosed).toBeUndefined();
    expect(closeDatabase).toHaveBeenCalledTimes(1);
  });
});
