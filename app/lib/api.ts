import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { NextResponse } from 'next/server';
import { auth } from './auth';
import { ValidationError } from './validation';
import { getDatabase, type Database } from '../db';
import { members, projectMembers, projects, teams } from '../db/schema';
import type { Tx } from './timesheet';
export { canManageMember } from './policy';

export type Role = 'admin' | 'manager' | 'member';
export type Actor = {
  userId: string;
  memberId: string;
  companyId: string;
  role: Role;
  managerId: string | null;
  teamId: string | null;
  timezone: string | null;
  active: boolean;
};

export function jsonError(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

export function jsonOk<T>(data: T, status = 200) {
  return NextResponse.json(data, { status });
}

export function assertSameOrigin(request: Request) {
  const origin = request.headers.get('origin');
  if (!origin) return;
  const expected = process.env.APP_ORIGIN ?? new URL(request.url).origin;
  if (origin !== expected) throw new Response('Invalid request origin', { status: 403 });
}

export async function readJson<T>(request: Request, maxBytes = 128_000): Promise<T> {
  const length = Number(request.headers.get('content-length') ?? 0);
  if (length > maxBytes) throw new Response('This is too large to save.', { status: 413 });
  if (!request.body || request.bodyUsed) return await request.json() as T;

  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let json = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        // The stream's cancellation can settle after the response is sent.
        void reader.cancel().catch(() => {});
        throw new Response('This is too large to save.', { status: 413 });
      }
      json += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(json + decoder.decode()) as T;
}

export async function requireActor(request: Request): Promise<{ db: Database; actor: Actor }> {
  assertSameOrigin(request);
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) throw new Response('Sign in first.', { status: 401 });
  const { db } = getDatabase();
  const requestedCompany = request.headers.get('x-company-id') ?? new URL(request.url).searchParams.get('companyId');
  const conditions = [eq(members.userId, session.user.id), eq(members.active, true)];
  if (requestedCompany) conditions.push(eq(members.companyId, requestedCompany));
  const available = await db.select({
    memberId: members.id,
    companyId: members.companyId,
    role: members.role,
    managerId: members.managerId,
    teamId: members.teamId,
    timezone: members.timezone,
    active: members.active,
  }).from(members).where(and(...conditions)).limit(requestedCompany ? 1 : 2);
  if (!requestedCompany && available.length > 1) throw new Response('Multiple active company memberships found; provide x-company-id.', { status: 400 });
  const member = available[0];
  if (!member) throw new Response('You are not in a company of this app.', { status: 403 });
  return { db, actor: { ...member, userId: session.user.id } };
}

export function pagination(request: Request, defaults: { page?: number; pageSize?: number; maxPageSize?: number } = {}) {
  const url = new URL(request.url);
  const page = Math.max(1, Number.parseInt(url.searchParams.get('page') ?? String(defaults.page ?? 1), 10) || 1);
  const maxPageSize = defaults.maxPageSize ?? 100;
  const pageSize = Math.min(maxPageSize, Math.max(1, Number.parseInt(url.searchParams.get('pageSize') ?? String(defaults.pageSize ?? 25), 10) || (defaults.pageSize ?? 25)));
  return { page, pageSize, offset: (page - 1) * pageSize };
}

export function requireRole(actor: Actor, roles: Role[]) {
  if (!roles.includes(actor.role)) throw new Response('Your role does not allow this. Ask an admin.', { status: 403 });
}

export async function requireProjectAccess(db: Database | Tx, actor: Actor, projectId: string, write = false, lock?: 'share') {
  const projectQuery = db.select().from(projects).where(and(eq(projects.companyId, actor.companyId), eq(projects.id, projectId))).limit(1);
  const [project] = await (lock ? projectQuery.for(lock) : projectQuery);
  if (!project) throw new Response('This project no longer exists.', { status: 404 });
  if (actor.role === 'admin' || actor.role === 'manager') return project;
  const membershipQuery = db.select().from(projectMembers).where(and(
    eq(projectMembers.companyId, actor.companyId),
    eq(projectMembers.projectId, projectId),
    eq(projectMembers.memberId, actor.memberId),
  )).limit(1);
  const [membership] = await (lock ? membershipQuery.for(lock) : membershipQuery);
  if (!membership) throw new Response(write ? 'You are not on this project. Ask a manager to add you.' : 'This project no longer exists.', { status: write ? 403 : 404 });
  return project;
}

export async function requireTeamInCompany(db: Database, actor: Actor, teamId: string) {
  const [team] = await db.select().from(teams).where(and(eq(teams.companyId, actor.companyId), eq(teams.id, teamId))).limit(1);
  if (!team) throw new Response('This team no longer exists.', { status: 404 });
  return team;
}

const sqlStates = ['22P02', '23502', '23503', '23505', '23514', '23P01', '40001', '40P01', '55P03', '57014'] as const;
type SqlState = (typeof sqlStates)[number];

export function routeDatabaseError(error: unknown) {
  // Drizzle wraps PostgreSQL errors in a query error.
  let cause = error;
  const seen = new Set<object>();
  while (cause && typeof cause === 'object' && !seen.has(cause)) {
    seen.add(cause);
    if ('code' in cause) {
      const code = cause.code;
      const sqlState = sqlStates.find((allowed) => allowed === code);
      if (sqlState) return { sqlState, constraint: 'constraint' in cause ? cause.constraint : undefined };
    }
    cause = 'cause' in cause ? cause.cause : null;
  }
}

export function logRouteFailure(sqlState: SqlState | null) {
  const errorId = randomUUID();
  console.error('route_error', { category: sqlState ? 'database' : 'unexpected', sqlState, errorId });
  return errorId;
}

export function handleRouteError(error: unknown) {
  if (error instanceof Response) return error;
  if (error instanceof ValidationError) return jsonError(error.message);
  const sqlState = routeDatabaseError(error)?.sqlState ?? null;
  if (sqlState === '23514') return jsonError('Something in this entry is not allowed. Check it and try again.');
  if (sqlState === '23503') return jsonError('Something chosen here no longer exists. Load the page again.');
  if (sqlState === '22P02') return jsonError('Something in this entry is not allowed. Check it and try again.');
  const errorId = logRouteFailure(sqlState);
  const response = jsonError('Something went wrong on our side. Try again.', 500);
  response.headers.set('x-error-id', errorId);
  return response;
}

export async function runRoute<T>(handler: () => Promise<T>) {
  try {
    return await handler();
  } catch (error) {
    return handleRouteError(error);
  }
}
