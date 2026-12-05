import { DataSource, type DataSourceOptions, type QueryRunner } from 'typeorm';

export interface CameraSessionConnection {
  readonly runner: QueryRunner;
  isAlive(): Promise<boolean>;
  close(error?: Error): Promise<void>;
}

interface SessionClient {
  readonly processID?: number;
  on(event: string, listener: () => void): unknown;
  removeListener?(event: string, listener: () => void): unknown;
}

export async function openCameraSessionConnection(
  database: DataSource,
  createDataSource: (options: DataSourceOptions) => DataSource = (options) =>
    new DataSource(options),
): Promise<CameraSessionConnection> {
  let owned: DataSource | undefined;
  const options = database.options;
  if (options?.type === 'postgres' && typeof options.url === 'string') {
    const url = new URL(options.url);
    // Neon transaction pooling cannot retain session advisory locks. Keep the same endpoint/DB/TLS.
    if (url.hostname.endsWith('.neon.tech') && url.hostname.includes('-pooler.')) {
      url.hostname = url.hostname.replace('-pooler.', '.');
      owned = createDataSource({
        ...options,
        url: url.toString(),
        synchronize: false,
        migrationsRun: false,
        logging: false,
        entities: [],
        migrations: [],
        subscribers: [],
        extra: { ...options.extra, max: 1, keepAlive: true },
      });
      await owned.initialize();
    }
  }
  const runner = (owned ?? database).createQueryRunner();
  let closed = false;
  let lost = false;
  let client: SessionClient | undefined;
  let backendPid: number | undefined;
  const markLost = () => {
    lost = true;
  };
  const close = async (error?: Error) => {
    if (closed) return;
    closed = true;
    try {
      const postgres = runner as QueryRunner & {
        releasePostgresConnection?: (error?: Error) => Promise<void>;
      };
      const discard = error ?? (lost ? new Error('Camera lock session disconnected') : undefined);
      if (discard && postgres.releasePostgresConnection) {
        await postgres.releasePostgresConnection(discard);
      } else {
        await runner.release();
      }
    } catch {
      // Closing a disconnected lock must not replace an already committed operation result.
    } finally {
      if (!lost && !error) {
        client?.removeListener?.('error', markLost);
        client?.removeListener?.('end', markLost);
      }
      await owned?.destroy().catch(() => {});
    }
  };
  const isAlive = async () => {
    const postgres = runner as QueryRunner & { databaseConnection?: SessionClient };
    if (closed || lost) return false;
    if (
      runner.isReleased ||
      !client ||
      postgres.databaseConnection !== client ||
      !Number.isInteger(backendPid)
    ) {
      lost = true;
      return false;
    }
    try {
      const [row] = await runner.query('SELECT pg_backend_pid() AS pid');
      if (row?.pid !== backendPid || postgres.databaseConnection !== client || runner.isReleased)
        lost = true;
    } catch {
      lost = true;
    }
    return !lost;
  };
  try {
    await runner.connect();
    client = (runner as QueryRunner & { databaseConnection?: SessionClient }).databaseConnection;
    if (client?.on) {
      client.on('error', markLost);
      client.on('end', markLost);
    }
    if (client) {
      // Neon can expose a proxy PID in BackendKeyData; compare SQL session identity to itself.
      const [row] = await runner.query('SELECT pg_backend_pid() AS pid');
      if (
        !Number.isInteger(row?.pid) ||
        row.pid <= 0 ||
        lost ||
        runner.isReleased ||
        (runner as QueryRunner & { databaseConnection?: SessionClient }).databaseConnection !==
          client
      )
        throw new Error('Camera lock session identity unavailable');
      backendPid = row.pid;
    }
    return { runner, close, isAlive };
  } catch (error) {
    await close();
    throw error;
  }
}
