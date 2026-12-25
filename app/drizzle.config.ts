import { defineConfig } from 'drizzle-kit';

// `pnpm db:generate` diffs the schema against the snapshots in ./drizzle; it never connects.
export default defineConfig({
	dialect: 'mysql',
	schema: './src/lib/server/db/schema.ts',
	out: './drizzle'
});
