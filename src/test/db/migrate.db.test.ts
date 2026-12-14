import { afterAll, describe, expect, it } from "vitest";
import { pool } from "../../db.js";
import { migrate, SCHEMA_SCRIPTS, SEED_SCRIPTS } from "../../migrate.js";

afterAll(async () => {
  await pool.query("TRUNCATE documents CASCADE");
  await pool.end();
});

describe("migrate", () => {
  it("is safe to run repeatedly and from several instances at once", async () => {
    const clients = await Promise.all([pool.connect(), pool.connect(), pool.connect()]);
    try {
      // Without the advisory lock, concurrent CREATE ... IF NOT EXISTS can fail.
      const results = await Promise.all(clients.map((c) => migrate(c)));
      expect(results).toEqual([SCHEMA_SCRIPTS, SCHEMA_SCRIPTS, SCHEMA_SCRIPTS]);
    } finally {
      for (const c of clients) c.release();
    }
  });

  it("with seed, loads the seed documents once", async () => {
    await pool.query("TRUNCATE documents CASCADE");
    const client = await pool.connect();
    try {
      await migrate(client, { seed: true });
      const first = await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM documents");
      expect(await migrate(client, { seed: true })).toEqual([...SCHEMA_SCRIPTS, ...SEED_SCRIPTS]);
      const second = await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM documents");

      expect(first.rows[0].n).toBe(11);
      expect(second.rows[0].n).toBe(11);
    } finally {
      client.release();
    }
  });
});
