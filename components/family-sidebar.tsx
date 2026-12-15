"use client";

import { useState, type ReactNode } from "react";
import { PanelLeftClose, PanelLeftOpen, Timer } from "lucide-react";

export function Sidebar({ brand, children }: { brand: ReactNode; children: ReactNode }) {
  const [compact, setCompact] = useState(false);
  const label = compact ? "Expand navigation" : "Collapse navigation";
  return (
    <aside className="family-sidebar" data-ui="sidebar" data-compact={compact}>
      <div className="family-brand">
        {!compact && brand}
        <button type="button" data-ui="rail-toggle" aria-label={label} title={label}
          aria-expanded={!compact} onClick={() => setCompact(!compact)}>
          {compact ? <span data-ui="brand-mark" aria-hidden="true">
            <Timer /><PanelLeftOpen />
          </span> : <PanelLeftClose aria-hidden />}
        </button>
      </div>
      {children}
    </aside>
  );
}

import { Dialog } from "radix-ui";
import { Menu, X } from "lucide-react";

export function Drawer({ brand, children }: { brand: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger className="family-mobile" aria-label="Open navigation"><Menu size={18} /></Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="family-overlay" />
        <Dialog.Content className="family-sidebar family-drawer" aria-describedby={undefined}>
          <Dialog.Title asChild><div className="family-brand">{brand}
            <Dialog.Close aria-label="Close navigation"><X size={18} /></Dialog.Close>
          </div></Dialog.Title>
          <div onClick={event => {
            if (event.target instanceof Element && event.target.closest("a,button")) setOpen(false);
          }}>{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
