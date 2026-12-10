import { eq, or, sql, type SQL } from 'drizzle-orm';
import { companies, members } from '../db/schema';
import type { Database } from '../db';
import type { PolicyActor } from './policy';

type Reader = Pick<Database, 'select'>;

// Mirrors reviewerFor(): prefer the assigned active reviewer, then the company fallback approver.
// Admins already see the whole company, so the final "first active admin" fallback adds nothing here.
export async function reviewedMembersPredicate(db: Reader, actor: PolicyActor): Promise<SQL | undefined> {
  if (actor.role === 'admin') return undefined;
  const [company] = await db.select({ fallbackApproverId: companies.fallbackApproverId }).from(companies).where(eq(companies.id, actor.companyId)).limit(1);
  const assigned = actor.role === 'manager' ? eq(members.managerId, actor.memberId) : sql`false`;
  if (company?.fallbackApproverId !== actor.memberId) return assigned;
  const noEligibleManager = sql`not exists (select 1 from members as assigned_manager where assigned_manager.company_id = ${members.companyId} and assigned_manager.id = ${members.managerId} and assigned_manager.active and assigned_manager.role in ('manager', 'admin'))`;
  return or(assigned, noEligibleManager);
}

// The single visibility rule for reports and exports: admins see the company, everyone else
// sees their own time plus the people whose timesheets they review.
export async function visibleMembersPredicate(db: Reader, actor: PolicyActor): Promise<SQL | undefined> {
  if (actor.role === 'admin') return undefined;
  return or(eq(members.id, actor.memberId), await reviewedMembersPredicate(db, actor));
}
