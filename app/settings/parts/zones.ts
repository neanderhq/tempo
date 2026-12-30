import { allZones, zoneOffset } from '../../lib/zone';

/** The place alone, as people say it: "Europe/Rome" is "Rome". */
export const zoneName = (zone: string) => zone.split('/').at(-1)!.replaceAll('_', ' ');
const zoneArea = (zone: string) => [zone.split('/').slice(0, -1).reverse().join(', ').replaceAll('_', ' '), zoneOffset(zone)].filter(Boolean).join(' · ');
let list: { value: string; label: string; detail: string }[] | undefined;
/** Every time zone this browser knows, with its difference to world time. A saved one it does not know stays in the list. */
export function zoneChoices(saved?: string | null) {
  list ??= allZones().map((zone) => ({ value: zone, label: zoneName(zone), detail: zoneArea(zone) })).sort((a, b) => a.label.localeCompare(b.label));
  return saved && !list.some((zone) => zone.value === saved) ? [{ value: saved, label: zoneName(saved), detail: zoneOffset(saved) ? zoneArea(saved) : 'Not a known time zone' }, ...list] : list;
}
