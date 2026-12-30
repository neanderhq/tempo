"use client"

import { useState, type ComponentProps, type FormEvent, type ReactNode } from "react"
import { Eye, EyeOff } from "lucide-react"
import { AuthBrand } from "./shell"
import "./auth.css"

// One frame for every signed-out account screen. Products change the words and
// the options, never the layout. Render it at the protected route's entry point.
export function AuthFrame({ title, description, options, footer, children }: {
  title: string; description: string; options?: ReactNode; footer: ReactNode; children: ReactNode
}) {
  return (
    <main data-auth-page="">
      <div data-auth-column="">
        <AuthBrand />
        <section data-auth-card="">
          <header data-auth-heading="">
            <h1 tabIndex={-1}>{title}</h1>
            <p>{description}</p>
          </header>
          {children}
          {options && <div data-auth-options="">{options}</div>}
        </section>
        <p data-auth-footer="">{footer}</p>
      </div>
    </main>
  )
}

// Use for every password on an account screen: sign in, registration, invitation and reset.
// It starts hidden on each visit and keeps the typed value when it switches.
export function PasswordField({ label = "Password", id = "password", children, ...input }: Omit<ComponentProps<"input">, "type"> & { label?: string }) {
  const [shown, setShown] = useState(false)
  const Icon = shown ? EyeOff : Eye
  return (
    <div data-auth-field="">
      <label htmlFor={id}>{label}</label>
      <input id={id} name={id} required {...input} type={shown ? "text" : "password"} autoCapitalize="none" spellCheck={false} />
      <button type="button" data-auth-reveal="" aria-controls={id} aria-label={shown ? "Hide password" : "Show password"} onClick={() => setShown(!shown)}><Icon aria-hidden /></button>
      {children}
    </div>
  )
}

/** One plain sentence. When it names the right address of the app, that address is a link to the same page there. */
export function AuthMessage({ kind = "error", children, ...props }: Omit<ComponentProps<"p">, "children"> & { kind?: "error" | "notice"; children: string }) {
  const [before, address, after] = children.split(/(https?:\/\/\S*[^\s.,])/)
  return (
    <p data-auth-message={kind} role={kind === "error" ? "alert" : "status"} {...props}>
      {before}{address && <a href={address + window.location.pathname + window.location.search}>{address}</a>}{after}
    </p>
  )
}

export function SignInPage({ busy, error, notice, onSubmit, onRecover, onCreate }: {
  busy: boolean; error?: string; notice?: string
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
  // Validates the email on click and explains what is missing. Never disabled for an empty field.
  onRecover?: () => void
  // Omit when the product has no self-service registration.
  onCreate?: () => void
}) {
  return (
    <AuthFrame title="Welcome back" description="Sign in to your workspace."
      footer="Invoices and payments in one place."
      options={onCreate && <button type="button" data-action="secondary" disabled={busy} onClick={onCreate}>Create an account</button>}>
      {/* method="post" keeps a password out of the address if someone submits before scripts load. */}
      <form data-auth-form="" method="post" onSubmit={onSubmit}>
        <div data-auth-field="">
          <label htmlFor="email">Email address</label>
          <input id="email" name="email" type="email" autoComplete="username" required />
        </div>
        <PasswordField autoComplete="current-password">
          {/* After the input, so Tab moves from email to password. The CSS places it on the label's line. */}
          {onRecover && <button type="button" data-auth-link="" disabled={busy} onClick={onRecover}>Forgot password?</button>}
        </PasswordField>
        {error && <AuthMessage>{error}</AuthMessage>}
        {notice && <AuthMessage kind="notice">{notice}</AuthMessage>}
        <button type="submit" data-action="primary" disabled={busy} aria-busy={busy}>{busy ? "Signing in…" : "Sign in"}</button>
      </form>
    </AuthFrame>
  )
}
