import { DataSource } from 'typeorm';
import { resolveCliEnvironment } from '../config/cli-environment.js';
import { buildMigrationOptions } from './typeorm.migration-profile.js';

const profile = process.env.SMARTSITE_DB_MIGRATION_PROFILE;

export default new DataSource(
  buildMigrationOptions(resolveCliEnvironment(), {
    profile: profile ?? 'tracked-v17-identification-ppe-authority',
    schema: process.env.DATABASE_SCHEMA ?? (profile === undefined ? 'public' : undefined),
  }),
);
