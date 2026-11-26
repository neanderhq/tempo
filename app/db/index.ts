import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema';

export type Database = ReturnType<typeof drizzle<typeof schema>>;

let connection: { db: Database; pool: Pool } | undefined;

export function createDatabase(connectionString: string) {
  if (!connectionString) throw new Error('DATABASE_URL is required');
  const pool = new Pool({ connectionString });
  return { db: drizzle(pool, { schema }), pool };
}

export function getDatabase() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  connection ??= createDatabase(process.env.DATABASE_URL);
  return connection;
}
