"use client";

import { DropdownMenu } from "radix-ui";
import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";

export function Account({ name, email, detail, children }: { name: string; email: string; detail?: string[]; children: ReactNode }) {
  const initials = name.trim().split(/\s+/).slice(0, 2).map(word => word[0]).join("").toUpperCase();
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger data-ui="account" aria-label={`${initials} Account menu for ${name}`}>
        <span aria-hidden="true" data-ui="avatar">{initials}</span>
        <ChevronDown size={16} aria-hidden />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="family-menu" align="end" sideOffset={8} collisionPadding={16}>
          <DropdownMenu.Label><strong data-account-name>{name}</strong><small data-account-email>{email}</small>{detail?.map((line, index) => <small key={index}>{line}</small>)}</DropdownMenu.Label>
          <DropdownMenu.Separator />
          {children}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export const AccountAction = DropdownMenu.Item;
