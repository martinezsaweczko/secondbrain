import type { RequestHandler } from './$types';

/** Liveness only: it must answer without a session and without the database. */
export const GET: RequestHandler = () => new Response('ok');
