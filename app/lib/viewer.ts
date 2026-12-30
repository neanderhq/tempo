import { cookies, headers } from 'next/headers';
import { and, asc, eq } from 'drizzle-orm';
import { getDatabase } from '../db';
import { authUser, companies, members } from '../db/schema';
import { auth } from './auth';
import { isEmpty, setupIsOpen } from './first-company';
import { companyLogo, soleCompanyBrand } from './logo';
import type { Company, Membership, Visit } from './viewer-types';

export const companyCookie = 'tempo.companyId';

const companyFields = (company: typeof companies.$inferSelect): Company => {
  const { id, name, timezone, weekStart, cutoffLockDate, fallbackApproverId, reminderSubmitEnabled, reminderSubmitWeekday, reminderSubmitHour, reminderSubmitMinute, reminderReviewEnabled, reminderReviewWeekday, reminderReviewHour, reminderReviewMinute } = company;
  return { id, name, timezone, weekStart, cutoffLockDate, fallbackApproverId, reminderSubmitEnabled, reminderSubmitWeekday, reminderSubmitHour, reminderSubmitMinute, reminderReviewEnabled, reminderReviewWeekday, reminderReviewHour, reminderReviewMinute };
};
const memberFields = ({ id, role, timezone, managerId, notifyDue, notifyReturned, notifyReview }: typeof members.$inferSelect): Membership => ({ id, role, timezone, managerId, notifyDue, notifyReturned, notifyReview });

/** Who opens the page and in which company. The frame draws itself from this; every API call still checks access itself. */
export async function visit(): Promise<Visit> {
  try {
    const { db } = getDatabase();
    const session = await auth.api.getSession({ headers: await headers() });
    if (!session) return { status: 'signed-out', setupOpen: await setupIsOpen(db), empty: await isEmpty(db), brand: await soleCompanyBrand(db) };
    const [rows, [user]] = await Promise.all([
      db.select({ company: companies, member: members }).from(members).innerJoin(companies, eq(companies.id, members.companyId))
        .where(and(eq(members.userId, session.user.id), eq(members.active, true))).orderBy(asc(companies.name), asc(companies.id)),
      db.select({ name: authUser.name, email: authUser.email }).from(authUser).where(eq(authUser.id, session.user.id)).limit(1),
    ]);
    if (!rows.length) return { status: 'no-company', email: user?.email ?? session.user.email, brand: null };
    const list = rows.map(({ company, member }) => ({ id: company.id, name: company.name, role: member.role }));
    const wanted = (await cookies()).get(companyCookie)?.value;
    const chosen = rows.length === 1 ? rows[0] : rows.find(({ company }) => company.id === wanted);
    if (!chosen) return { status: 'choose', companies: list, brand: null };
    return {
      status: 'ready', brand: null,
      viewer: {
        user: { id: session.user.id, name: user?.name ?? session.user.name, email: user?.email ?? session.user.email },
        company: companyFields(chosen.company), member: memberFields(chosen.member), companies: list, logo: await companyLogo(db, chosen.company.id),
      },
    };
  } catch (error) {
    // Next stops a page this way when it must be drawn per request. Everything else is a real failure.
    if (error && typeof error === 'object' && 'digest' in error) throw error;
    console.error('viewer_error', { message: error instanceof Error ? error.name : 'unknown' });
    // Nobody is signed in on this device: the sign-in page needs nothing from the database.
    if (!(await cookies()).getAll().some(({ name }) => name.endsWith('.session_token'))) return { status: 'signed-out', setupOpen: false, empty: false, brand: null };
    return { status: 'error', brand: null };
  }
}
