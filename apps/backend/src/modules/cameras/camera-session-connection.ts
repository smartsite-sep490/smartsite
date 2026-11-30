import { DataSource, type DataSourceOptions, type QueryRunner } from 'typeorm';

export interface CameraSessionConnection {
  readonly runner: QueryRunner;
  close(): Promise<void>;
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
        extra: { ...options.extra, max: 1 },
      });
      await owned.initialize();
    }
  }
  const runner = (owned ?? database).createQueryRunner();
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    try {
      await runner.release();
    } finally {
      await owned?.destroy();
    }
  };
  try {
    await runner.connect();
    return { runner, close };
  } catch (error) {
    await close();
    throw error;
  }
}
