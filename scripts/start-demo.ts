import path from 'node:path';
import 'dotenv/config';

// This launcher is intentionally development-only. It never writes demo fixtures
// into the normal business database or permits demo entry in production.
if (process.env.NODE_ENV?.trim().toLowerCase() === 'production') {
  throw new Error('The demo launcher cannot run with NODE_ENV=production.');
}

process.env.NODE_ENV = 'development';
process.env.BERIS_DEMO_FIXTURES = '1';
process.env.BERIS_DB_PATH = path.resolve(
  process.env.BERIS_DEMO_DB_PATH?.trim() || path.join(process.cwd(), 'data', 'demo-business.db')
);

await import('../server.ts');
