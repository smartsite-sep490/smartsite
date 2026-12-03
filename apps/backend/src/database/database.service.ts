import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { DataSource } from 'typeorm';

@Injectable()
export class DatabaseService implements OnModuleInit {
  private readonly logger = new Logger(DatabaseService.name);
  private schemaResult?: { until: number; current: boolean };
  private schemaProbe?: Promise<boolean>;

  constructor(private readonly dataSource: DataSource) {}

  onModuleInit() {
    if (this.dataSource.isInitialized) {
      this.logger.log('Database connected successfully');
    }
  }

  async isReachable(): Promise<boolean> {
    try {
      if (!this.dataSource.isInitialized) {
        return false;
      }
      await this.dataSource.query('SELECT 1');
      return true;
    } catch {
      // Connection errors may contain credentials or private database hostnames.
      return false;
    }
  }

  /** Coalesce health/worker probes; never let migration inspection create bookkeeping tables. */
  async isSchemaCurrent(): Promise<boolean> {
    if (!this.dataSource.isInitialized) return false;
    if (this.schemaResult && this.schemaResult.until > Date.now()) return this.schemaResult.current;
    if (this.schemaProbe) return this.schemaProbe;
    this.schemaProbe = this.probeSchema()
      .then((current) => {
        this.schemaResult = { current, until: Date.now() + 1000 };
        return current;
      })
      .finally(() => {
        this.schemaProbe = undefined;
      });
    return this.schemaProbe;
  }

  private async probeSchema(): Promise<boolean> {
    try {
      const schema = this.dataSource.driver.schema ?? 'public';
      const table = this.dataSource.options.migrationsTableName ?? 'migrations';
      const names = this.dataSource.migrations.map(
        (migration) => migration.name || migration.constructor.name,
      );
      const identifier = /^[a-z_][a-z0-9_]{0,62}$/;
      if (
        !identifier.test(schema) ||
        /^(pg_|information_schema$)/.test(schema) ||
        !identifier.test(table) ||
        !names.length ||
        names.length > 1024 ||
        names.some((name) => !name || name.length > 256)
      )
        return false;
      const [row]: { schemaCurrent: boolean }[] = await this.dataSource.query(
        `SELECT current_schema()=$1 AND pg_catalog.pg_my_temp_schema()=0
          AND current_setting('session_replication_role')='origin'
          AND EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
            WHERE n.nspname=$1 AND c.relname=$3 AND c.relkind='r')
          AND NOT EXISTS(SELECT 1 FROM unnest($2::text[]) AS required(name)
            WHERE NOT EXISTS(SELECT 1 FROM "${schema}"."${table}" executed
              WHERE executed.name=required.name)) AS "schemaCurrent"`,
        [schema, names, table],
      );
      return row?.schemaCurrent === true;
    } catch {
      return false;
    }
  }
}
