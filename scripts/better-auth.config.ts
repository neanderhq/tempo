import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

const pool = new Pool({ connectionString: process.env.DATABASE_URL ?? 'postgres://tempo:tempo@127.0.0.1:5433/tempo_test' });

export const auth = betterAuth({
  database: drizzleAdapter(drizzle(pool), { provider: 'pg' }),
  emailAndPassword: { enabled: true },
});
