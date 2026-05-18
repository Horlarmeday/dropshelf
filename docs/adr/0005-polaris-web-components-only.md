# ADR 0005: Polaris Web Components Only (No Polaris React)

**Status:** Accepted
**Date:** 2026-05-17

## Context

Shopify has deprecated Polaris React. Polaris Web Components (the framework-agnostic `<s-*>` custom-element library) is the official, supported design system for embedded Shopify apps going forward. Polaris React no longer receives feature updates or design-token alignment.

DropShelf's embedded app runs on the React Router 7 template. The natural temptation is to use Polaris React because it has full component coverage and mature DX, but that path is now unsupported and accumulates tech debt from day one.

## Decision

The DropShelf embedded app uses **Polaris Web Components exclusively** for all UI surfaces. Polaris React is **not** imported anywhere in the project. React is the rendering host only; the design system is owned entirely by Web Components.

Gap-fill policy when a needed pattern is not covered:
1. Compose from existing `<s-*>` primitives.
2. If genuinely impossible, author a custom Web Component matching Polaris design tokens.
3. Never import non-Shopify UI libraries (Material UI, Radix, shadcn, Headless UI).
4. Never use Polaris React as an escape hatch.

## Consequences

**Positive**
- Aligned with Shopify's stated, supported direction; no deprecation debt.
- Future-proof against Polaris React removal.
- Smaller JS bundle (Web Components are lighter than the equivalent React tree).
- Framework-agnostic UI components could be reused if any surface ever moves off React (Admin UI extensions already require Web Components).

**Negative**
- Some advanced patterns (complex tables, resource pickers with deep behaviors) may need composition work that Polaris React would have given for free.
- Smaller community of examples and recipes compared to Polaris React's long-standing footprint.
- React interop quirks: imperative APIs, custom-element lifecycle, event listeners through React refs.

## Alternatives considered

- **Polaris React inside the embedded app**: mature DX, full coverage — but deprecated; accumulates tech debt immediately.
- **Hybrid (Polaris React with Web Components only for Admin UI extensions)**: same deprecation problem; doubles maintenance.
- **Headless behavior libs + custom Polaris-styled CSS**: visual drift as Shopify updates tokens; high authoring cost.
