import { allZones, zoneOffset } from '../../lib/zone';

export const zoneName = (zone: string) => zone.replaceAll('_', ' ');
let list: { value: string; label: string; detail: string }[] | undefined;
/** Every time zone this browser knows, with its difference to world time. A saved one it does not know stays in the list. */
export function zoneChoices(saved?: string | null) {
  list ??= allZones().map((zone) => ({ value: zone, label: zoneName(zone), detail: zoneOffset(zone) }));
  return saved && !list.some((zone) => zone.value === saved) ? [{ value: saved, label: zoneName(saved), detail: zoneOffset(saved) || 'Not a known time zone' }, ...list] : list;
}
