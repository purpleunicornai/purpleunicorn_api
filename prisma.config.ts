import 'dotenv/config';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    // CLI (db push) needs a session connection; the 6543 transaction pooler breaks prepared statements.
    url: process.env.DIRECT_URL ?? process.env.DATABASE_URL,
  },
});
