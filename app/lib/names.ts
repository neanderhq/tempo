import { sql } from 'drizzle-orm';
import type { Tx } from './timesheet';
import { ValidationError } from './validation';

/** A name as somebody typed it, without spaces around it. Undefined means it was not sent; an empty one is refused. */
export function cleanName(value: unknown, what: string, most = 120) {
  if (value === undefined) return undefined;
  const name = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (!name) throw new ValidationError(`Enter a name for the ${what}.`);
  if (name.length > most) throw new ValidationError(`Use at most ${most} characters for the name.`);
  return name;
}
/** Two people adding the same name at the same moment wait for each other, so only one of them succeeds. */
export const holdNames = (tx: Tx, companyId: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtext('tempo-names'), hashtext(${companyId}))`);
/** "Design" and "design " are the same name. */
export const sameName = (one: string, other: string) => one.trim().toLowerCase() === other.trim().toLowerCase();
export const nameTaken = (what: string, name: string, archived: boolean) => new Response(archived
  ? `There is an archived ${what} called “${name}”. Restore that one, or choose another name.`
  : `There is already a ${what} called “${name}”. Choose another name.`, { status: 409 });
