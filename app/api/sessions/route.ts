import { and, asc, eq, ne } from 'drizzle-orm';
import { authSession, auditEvents } from '../../db/schema';
import { auth } from '../../lib/auth';
import { getDatabase } from '../../db';
import { assertSameOrigin, jsonError, jsonOk, readJson, requireActor, runRoute } from '../../lib/api';

type Body = { sessionId?: string; allOther?: boolean };

export async function GET(request: Request) {
  return runRoute(async () => {
    const { actor } = await requireActor(request);
    const session = await auth.api.getSession({ headers: request.headers });
    const { db } = getDatabase();
    const rows = await db.select({ id: authSession.id, createdAt: authSession.createdAt, updatedAt: authSession.updatedAt, expiresAt: authSession.expiresAt, ipAddress: authSession.ipAddress, userAgent: authSession.userAgent })
      .from(authSession).where(eq(authSession.userId, actor.userId)).orderBy(asc(authSession.createdAt), asc(authSession.id));
    return jsonOk({ items: rows, currentSessionId: session?.session?.id ?? null });
  });
}

export async function POST(request: Request) {
  return runRoute(async () => {
    assertSameOrigin(request);
    const { db, actor } = await requireActor(request);
    const body = await readJson<Body>(request);
    const current = (await auth.api.getSession({ headers: request.headers }))?.session;
    if (!body.allOther && !body.sessionId) return jsonError('sessionId or allOther is required.');
    if (body.sessionId && body.sessionId === current?.id) return jsonError('The current session cannot be revoked by this endpoint.', 409);
    const result = await db.transaction(async (tx) => {
      const condition = body.allOther
        ? and(eq(authSession.userId, actor.userId), ne(authSession.id, current?.id ?? ''))
        : and(eq(authSession.userId, actor.userId), eq(authSession.id, body.sessionId!));
      const revoked = await tx.delete(authSession).where(condition).returning({ id: authSession.id });
      if (revoked.length) await tx.insert(auditEvents).values({ companyId: actor.companyId, actorId: actor.memberId, action: body.allOther ? 'sessions_revoked' : 'session_revoked', subject: revoked.map((row) => row.id).join(','), details: { sessionIds: revoked.map((row) => row.id) } });
      return revoked;
    });
    return jsonOk({ revoked: result.map((row) => row.id), count: result.length });
  });
}

