"use client"

import { Timer } from "lucide-react"
import { useCompanyBrand } from "@/app/frame/viewer"

// Nothing here belongs to one page: the product's name and icon, in the shell and on account screens.
export const productName = "Neander Time Tracking"
export function ProductIcon() { return <Timer aria-hidden="true" /> }

export function AuthBrand() {
  const company = useCompanyBrand()
  if (company) return (
    <div data-ui="auth-brand">
      <img src={company.logo} alt="" className="size-10 flex-none rounded-lg object-contain" />
      <span data-ui="brand-name">{company.name}</span>
    </div>
  )
  return (
    <div data-ui="auth-brand">
      <span data-ui="brand-mark" aria-hidden="true" className="rounded-full bg-[var(--product-mark)] text-white"><ProductIcon /></span>
      <span data-ui="brand-name">{productName}</span>
    </div>
  )
}
