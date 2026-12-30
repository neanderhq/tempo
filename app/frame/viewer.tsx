'use client';
import { createContext, use, type ReactNode } from 'react';
import type { Brand, Viewer, Visit } from '../lib/viewer-types';

type Held = { visit: Visit; update: (change: (viewer: Viewer) => Viewer) => void };
const VisitContext = createContext<Held>({ visit: { status: 'error', brand: null }, update: () => {} });
export function VisitProvider({ value, children }: { value: Held; children: ReactNode }) { return <VisitContext value={value}>{children}</VisitContext>; }

export const useVisit = () => use(VisitContext).visit;
/** The signed-in person and their company. Only pages inside the frame ask for it. */
export function useViewer(): Viewer {
  const visit = useVisit();
  if (visit.status !== 'ready') throw new Error('This page needs a signed-in person.');
  return visit.viewer;
}
/** Shows a saved change in the frame at once: a new name, logo or time zone. */
export const useUpdateViewer = () => use(VisitContext).update;
/** On signed-out pages: whose app this is, once the only company here has a logo. */
export const useCompanyBrand = (): Brand => useVisit().brand;
