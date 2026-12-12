import type { Server } from 'node:http';
import type { Pool } from 'pg';

export interface ManagedServerLifecycle {
  close: (signal: string) => Promise<void>;
  closePool: () => Promise<void>;
}

export function createManagedShutdown(
  server: Server,
  closeDatabase: () => Promise<void>,
  options: { timeoutMs?: number; exit?: (code: number) => void } = {}
): ManagedServerLifecycle {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const exit = options.exit ?? ((code: number) => process.exit(code));
  let closing = false;
  let closedDatabase = false;
  let closePromise: Promise<void> | undefined;

  const closePool = async (): Promise<void> => {
    if (closedDatabase) return;
    closedDatabase = true;
    await closeDatabase();
  };

  const close = (signal: string): Promise<void> => {
    if (closePromise) return closePromise;
    closing = true;
    closePromise = (async () => {
      console.log(`${signal} received; shutting down API`);
      await new Promise<void>(resolve => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          resolve();
        };
        const timeout = setTimeout(() => {
          if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
          finish();
        }, timeoutMs);
        server.close(error => {
          if (error) console.error('HTTP server shutdown error.', error);
          finish();
        });
      });
      await closePool();
      exit(0);
    })();
    return closePromise;
  };

  return {
    close,
    closePool
  };
}

export async function closePoolSafely(pool: Pool): Promise<void> {
  await pool.end();
}
