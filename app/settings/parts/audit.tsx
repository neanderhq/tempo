'use client';
import { useState } from 'react';
import { History } from 'lucide-react';
import { InitialsAvatar } from '@/components/house/initials-avatar';
import { Empty, TableFrame } from '@/components/ui/display';
import { SettingsSection } from '@/components/ui/settings';
import { Counted, ListTools, matches, NothingFound, Pager, usePages } from '../../frame/list';
import { ListSkeleton, LoadFailed, StaleNote } from '../../frame/load-state';
import { useViewer } from '../../frame/viewer';
import { useData } from '../../lib/data';
import { momentName } from '../../lib/display';
import { workingTimezone } from '../../lib/validation';

type Event = { id: string; actorId: string | null; actorName: string; entityType: string; summary: string; createdAt: string };
export function AuditLog() {
  const { member, company } = useViewer(), zone = workingTimezone(member.timezone, company.timezone), { data, error, reload } = useData<Event[]>('/api/audit?limit=500'), [text, setText] = useState('');
  const found = (data ?? []).filter((event) => matches(text, event.summary, event.actorName, event.entityType)), { shown, ...pages } = usePages(found);
  return <SettingsSection title="Audit log" description="The last 500 things people did here. Entries cannot be changed or deleted.">
    {!data ? error ? <LoadFailed what="The audit log" error={error} retry={reload} /> : <ListSkeleton tools /> : <><StaleNote error={error} retry={reload} />
      {data.length > 0 && <ListTools search={{ label: 'Search the audit log', value: text, onChange: setText }} />}
      <TableFrame label="Audit log" after={!data.length ? <Empty icon={History} title="Nothing yet">Submitted weeks, approvals, changes to people and settings appear here.</Empty> : !found.length && <NothingFound what="entries" clear={() => setText('')} />}>
        <thead><tr><th><Counted count={found.length}>What happened</Counted></th><th className="max-sm:hidden">Who</th><th className="max-md:hidden">When</th></tr></thead>
        <tbody>{shown.map((event) => <tr key={event.id}><td className="[overflow-wrap:anywhere]"><p className="font-medium">{event.summary}</p><p className="text-xs text-muted-foreground md:hidden"><span className="sm:hidden">{event.actorName} · </span>{momentName(event.createdAt, zone)}</p></td>
          <td className="max-sm:hidden"><span className="flex items-center gap-2">{event.actorId && <InitialsAvatar id={event.actorId} name={event.actorName} size="small" />}{event.actorName}</span></td><td className="whitespace-nowrap max-md:hidden">{momentName(event.createdAt, zone)}</td></tr>)}</tbody></TableFrame>
      <Pager label="Pages of the audit log" {...pages} /></>}
  </SettingsSection>;
}
