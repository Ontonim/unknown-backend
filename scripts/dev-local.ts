/**
 * Backend-ke ei PC-r local Postgres diye chalay (.env-er DATABASE_URL override kore).
 *
 *   npm run dev:local
 *
 * Onno local database: LOCAL_DATABASE_URL env set koro.
 */
const url = process.env.LOCAL_DATABASE_URL ?? 'postgresql://postgres@localhost:5544/vestora_local';
process.env.DATABASE_URL = url;
process.env.DIRECT_URL = url;

// Env set howar PORE server load hote hobe
void import('../src/server.js');
