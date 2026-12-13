import 'reflect-metadata';
import { DataSource, DataSourceOptions } from 'typeorm';
import { ENTITIES } from '../entities';
import { InitialSchema1765280000000 } from './migrations/1765280000000-initial-schema';
import { SetupChecklistFields1765390000000 } from './migrations/1765390000000-setup-checklist-fields';
import { UserAvatar1765480000000 } from './migrations/1765480000000-user-avatar';
import { SupportAndIdFingerprint1765570000000 } from './migrations/1765570000000-support-and-id-fingerprint';

export const MIGRATIONS = [InitialSchema1765280000000, SetupChecklistFields1765390000000, UserAvatar1765480000000, SupportAndIdFingerprint1765570000000];

export function dataSourceOptions(url: string, ssl: boolean): DataSourceOptions {
  return {
    type: 'postgres',
    url,
    ssl: ssl ? { rejectUnauthorized: true } : false,
    entities: ENTITIES,
    migrations: MIGRATIONS,
    synchronize: false,
    migrationsRun: false,
    migrationsTransactionMode: 'each',
    extra: { max: 10 },
  };
}

/** Used by the TypeORM CLI only (migration:generate). The app builds its own from validated env. */
export default new DataSource(
  dataSourceOptions(process.env.DATABASE_URL ?? 'postgres://paysplit:paysplit@localhost:55440/paysplit', process.env.DATABASE_SSL === 'true'),
);
