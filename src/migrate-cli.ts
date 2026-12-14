// Applies db/*.sql to DATABASE_URL: npm run db:migrate -- [--seed]
// In the Docker image: docker run --rm -e DATABASE_URL=... <image> node dist/migrate-cli.js --seed
// Standalone script (not the server): console.log and pool.end() are fine here.
import { parseArgs } from "node:util";
import { pool } from "./db.js";
import { migrate } from "./migrate.js";

const { values } = parseArgs({ options: { seed: { type: "boolean", default: false } } });

const client = await pool.connect();
try {
  const applied = await migrate(client, { seed: values.seed });
  console.log(`Applied: ${applied.join(", ")}`);
} finally {
  client.release();
  await pool.end();
}
