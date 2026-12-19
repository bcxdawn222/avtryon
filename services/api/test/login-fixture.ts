import type { FastifyInstance } from 'fastify';

export const puzzle = () => ({ offset: 146, image: 'test', piece: 'test' });

export async function inviteLogin(app: FastifyInstance, code: string, headers: Record<string, string> = {}) {
  const challenge = await app.inject({ method: 'POST', url: '/api/login/puzzle', headers, payload: { mode: 'invite' } });
  return app.inject({ method: 'POST', url: '/api/login', headers, payload: { mode: 'invite', id: challenge.json().id, offset: puzzle().offset, code } });
}
