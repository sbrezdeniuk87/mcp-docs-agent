/**
 * The database the integration tests run on. Explicit TEST_DATABASE_URL wins; otherwise
 * DATABASE_URL with "_test" appended to the database name. Never the dev database itself:
 * the tests truncate tables.
 */
export function resolveTestDatabaseUrl(env: NodeJS.ProcessEnv): string {
  const explicit = env.TEST_DATABASE_URL;
  const dev = env.DATABASE_URL;

  if (explicit) {
    if (dev && sameDatabase(explicit, dev)) {
      throw new Error("TEST_DATABASE_URL points at the DATABASE_URL database; the tests wipe it");
    }
    return explicit;
  }
  if (!dev) throw new Error("Set TEST_DATABASE_URL (or DATABASE_URL) to run the DB tests");

  const url = new URL(dev);
  url.pathname = `${url.pathname}_test`;
  return url.toString();
}

function sameDatabase(a: string, b: string): boolean {
  const ua = new URL(a);
  const ub = new URL(b);
  return ua.host === ub.host && ua.pathname === ub.pathname;
}
