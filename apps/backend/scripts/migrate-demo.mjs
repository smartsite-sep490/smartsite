import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const profile = 'tracked-v17-identification-ppe-authority';

export function demoMigrationEnvironment(environment) {
  if (
    environment.SMARTSITE_DB_MIGRATION_PROFILE !== undefined &&
    environment.SMARTSITE_DB_MIGRATION_PROFILE !== profile
  ) {
    throw new Error('Demo migrations require the tracked-v17-identification-ppe-authority profile');
  }
  return {
    ...environment,
    DATABASE_SCHEMA: environment.DATABASE_SCHEMA ?? 'public',
    SMARTSITE_DB_MIGRATION_PROFILE: profile,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const require = createRequire(import.meta.url);
  const result = spawnSync(
    process.execPath,
    [
      require.resolve('typeorm/cli.js'),
      'migration:run',
      '-d',
      'dist/database/typeorm.data-source.js',
    ],
    {
      cwd: fileURLToPath(new URL('../', import.meta.url)),
      env: demoMigrationEnvironment(process.env),
      stdio: 'inherit',
    },
  );
  if (result.error) console.error('Unable to start demo migrations.');
  process.exitCode = result.status ?? 1;
}
