// @vitest-environment node
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite/vector';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { expect, it } from 'vitest';

import journal from '../migrations/meta/_journal.json';

it('upgrades an existing 9003 fork database and skips already applied SQL on restart', async () => {
  const migrationsFolder = path.join(__dirname, '../migrations');
  const old = mkdtempSync(path.join(tmpdir(), 'lobe-2311-'));
  const client = new PGlite({ extensions: { vector } });
  try {
    const db = drizzle({ client });
    const entries = journal.entries.filter(({ idx }) => idx <= 249 || (idx >= 9000 && idx <= 9003));
    expect(entries.at(-1)?.when).toBe(1798234282044);
    mkdirSync(path.join(old, 'meta'));
    writeFileSync(path.join(old, 'meta/_journal.json'), JSON.stringify({ ...journal, entries }));
    for (const { tag } of entries)
      copyFileSync(path.join(migrationsFolder, `${tag}.sql`), path.join(old, `${tag}.sql`));
    await migrate(db, { migrationsFolder: old });
    await migrate(db, { migrationsFolder });
    await migrate(db, { migrationsFolder });
    const applied = await client.query(
      'SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations',
    );
    expect(applied.rows).toEqual([{ n: journal.entries.length }]);
    await client.query('SELECT sessions_revoked_at, bio FROM users LIMIT 0');
    await client.query('SELECT operation_id FROM operation_analyses LIMIT 0');
    await client.query('SELECT recovery_state FROM channel_jobs LIMIT 0');
    await client.query('SELECT scope, action FROM device_exec_grants LIMIT 0');
  } finally {
    await client.close();
    rmSync(old, { force: true, recursive: true });
  }
}, 120_000);
