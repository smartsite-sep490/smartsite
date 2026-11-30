import { MIGRATIONS } from './migrations.js';
import type { DataSourceOptions } from 'typeorm';
import { ENTITIES } from './entities/index.js';

export interface DatabaseConnectionConfig {
  DATABASE_URL: string;
  DATABASE_TIMEOUT_MS?: number;
}

export function buildTypeOrmOptions(config: DatabaseConnectionConfig): DataSourceOptions {
  const timeoutMs = config.DATABASE_TIMEOUT_MS ?? 2000;
  return {
    type: 'postgres',
    url: config.DATABASE_URL,
    synchronize: false,
    migrationsRun: false,
    connectTimeoutMS: timeoutMs,
    entities: [...ENTITIES],
    migrations: [...MIGRATIONS],
    logging: false,
    extra: {
      max: 5,
      connectionTimeoutMillis: timeoutMs,
      query_timeout: timeoutMs,
      statement_timeout: timeoutMs,
      idleTimeoutMillis: 30000,
      application_name: 'smartsite-backend',
    },
  };
}

export function createTypeOrmOptions(databaseUrl: string, timeoutMs = 2000): DataSourceOptions {
  return buildTypeOrmOptions({
    DATABASE_URL: databaseUrl,
    DATABASE_TIMEOUT_MS: timeoutMs,
  });
}
