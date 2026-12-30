import { PGlite } from '@electric-sql/pglite'
import pg from 'pg'

/** A row of a query result, keyed by column name. */
export type Row = Record<string, unknown>

/** The database as the application sees it: parameterized SQL returning rows. */
export interface Database {
  query<R extends Row = Row>(sql: string, params?: readonly unknown[]): Promise<R[]>
  close(): Promise<void>
}

/**
 * Creates the table and a few products. The statements are sent together, in one transaction, and the
 * lock makes the instances that boot at the same time wait for one another.
 */
const SCHEMA = `
  SELECT pg_advisory_xact_lock(20260101);
  CREATE TABLE IF NOT EXISTS products (
    id text PRIMARY KEY,
    name text NOT NULL,
    category text NOT NULL,
    price_cents integer NOT NULL,
    stock integer NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS products_category_idx ON products (category, name);
  INSERT INTO products (id, name, category, price_cents, stock) VALUES
    ('aeropress', 'AeroPress', 'coffee', 3990, 120),
    ('burr-grinder', 'Burr grinder', 'coffee', 8900, 35),
    ('gooseneck-kettle', 'Gooseneck kettle', 'coffee', 6450, 18),
    ('cast-iron-teapot', 'Cast iron teapot', 'tea', 4200, 40),
    ('matcha-whisk', 'Matcha whisk', 'tea', 1450, 210)
  ON CONFLICT (id) DO NOTHING;
`

/** A PostgreSQL server, or PGlite in memory: the same SQL, and results of the same shape. */
export async function openDatabase(url: string | undefined): Promise<Database> {
  if (url === undefined) {
    const client = await PGlite.create()
    await client.exec(SCHEMA)
    return {
      query: async <R extends Row>(sql: string, params: readonly unknown[] = []) =>
        (await client.query<R>(sql, [...params])).rows,
      close: () => client.close(),
    }
  }
  const pool = new pg.Pool({ connectionString: url })
  // an idle connection that the server closes: the pool opens another one when it is needed
  pool.on('error', () => {})
  await pool.query(SCHEMA)
  return {
    query: async <R extends Row>(sql: string, params: readonly unknown[] = []) =>
      (await pool.query<R>(sql, [...params])).rows,
    close: () => pool.end(),
  }
}
