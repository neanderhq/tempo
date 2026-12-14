import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { NextResponse } from 'next/server';
import { DatabaseError } from 'pg';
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
  if (length > maxBytes) throw new Response('Request body too large', { status: 413 });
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
        throw new Response('Request body too large', { status: 413 });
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
  if (!session) throw new Response('Authentication required', { status: 401 });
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
  if (!member) throw new Response('Active company membership required', { status: 403 });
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
  if (!roles.includes(actor.role)) throw new Response('Insufficient role', { status: 403 });
}

export async function requireProjectAccess(db: Database | Tx, actor: Actor, projectId: string, write = false, lock?: 'share') {
  const projectQuery = db.select().from(projects).where(and(eq(projects.companyId, actor.companyId), eq(projects.id, projectId))).limit(1);
  const [project] = await (lock ? projectQuery.for(lock) : projectQuery);
  if (!project) throw new Response('Project not found', { status: 404 });
  if (actor.role === 'admin' || actor.role === 'manager') return project;
  const membershipQuery = db.select().from(projectMembers).where(and(
    eq(projectMembers.companyId, actor.companyId),
    eq(projectMembers.projectId, projectId),
    eq(projectMembers.memberId, actor.memberId),
  )).limit(1);
  const [membership] = await (lock ? membershipQuery.for(lock) : membershipQuery);
  if (!membership) throw new Response(write ? 'Project membership required' : 'Project not found', { status: write ? 403 : 404 });
  return project;
}

export async function requireTeamInCompany(db: Database, actor: Actor, teamId: string) {
  const [team] = await db.select().from(teams).where(and(eq(teams.companyId, actor.companyId), eq(teams.id, teamId))).limit(1);
  if (!team) throw new Response('Team not found', { status: 404 });
  return team;
}

export function handleRouteError(error: unknown, { revealInvitationConflict = false } = {}) {
  if (error instanceof Response) return error;
  if (error instanceof ValidationError) return jsonError(error.message);
  // Drizzle wraps PostgreSQL errors in a query error.
  let cause: unknown = error;
  const seen = new Set();
  let sqlState: string | null = null;
  let pendingInvitationConflict = false;
  while (cause && typeof cause === 'object' && !seen.has(cause)) {
    seen.add(cause);
    if ('code' in cause && cause.code === '23514') return jsonError('The supplied values do not meet the record constraints.');
    // Company-scoped foreign keys refuse references to another company's records.
    if ('code' in cause && cause.code === '23503') return jsonError('A referenced record does not exist in this company.');
    if ('code' in cause && cause.code === '22P02') return jsonError('An id or value has an invalid format.');
    if (cause instanceof DatabaseError && typeof cause.code === 'string' && /^[0-9A-Z]{5}$/.test(cause.code)) {
      sqlState = cause.code;
      if (sqlState === '23505' && cause.constraint === 'company_invitations_company_email_pending') {
        pendingInvitationConflict = true;
        break;
      }
    }
    cause = 'cause' in cause ? cause.cause : null;
  }
  const category = pendingInvitationConflict ? 'invitation_conflict' : sqlState ? 'database_error' : 'unexpected_error';
  console.error('Route error', { category, sqlState, correlationId: randomUUID() });
  if (pendingInvitationConflict && revealInvitationConflict) return jsonError('Invitation conflict', 409);
  return jsonError('Unexpected server error', 500);
}

export async function runRoute<T>(handler: () => Promise<T>) {
  try {
    return await handler();
  } catch (error) {
    return handleRouteError(error);
  }
}
