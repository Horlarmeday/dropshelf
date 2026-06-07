// Unit tests for routeForDrop — the single source of truth for "Open Drop"
// smart routing (issue #20, Q84). Pure function: (state, hasPendingReview) →
// the wizard URL the merchant belongs on. The home loader, the in-progress
// cards, and the summary loader's state-routing all consume this so a click
// never lands somewhere that immediately re-redirects.
//
// Reconciliation note: an existing Drop's upload step lives at
// /app/drops/new/upload?dropId=<id> (the wizard header's hrefFor and the
// upload loader keyed by ?dropId), NOT /app/drops/:dropId/upload. The issue
// body's /:dropId/upload is illustrative; this asserts the route that exists.

import { describe, expect, it } from "vitest";

import { routeForDrop } from "../routeForDrop";

const ID = "drop_abc123";

describe("routeForDrop (issue #20, Q84)", () => {
  it("DRAFT → scope step for the existing drop", () => {
    expect(routeForDrop("DRAFT", ID, false)).toBe(
      `/app/drops/new/scope?dropId=${ID}`,
    );
  });

  it("SCOPED → upload step (existing-drop upload route)", () => {
    expect(routeForDrop("SCOPED", ID, false)).toBe(
      `/app/drops/new/upload?dropId=${ID}`,
    );
  });

  it("UPLOADING → upload step (reconciled to /new/upload?dropId)", () => {
    expect(routeForDrop("UPLOADING", ID, false)).toBe(
      `/app/drops/new/upload?dropId=${ID}`,
    );
  });

  it("PROCESSING with no pending review → processing screen", () => {
    expect(routeForDrop("PROCESSING", ID, false)).toBe(
      `/app/drops/${ID}/processing`,
    );
  });

  it("PROCESSING with any pending review → review queue", () => {
    expect(routeForDrop("PROCESSING", ID, true)).toBe(
      `/app/drops/${ID}/review`,
    );
  });

  it("COMPLETED → summary", () => {
    expect(routeForDrop("COMPLETED", ID, false)).toBe(
      `/app/drops/${ID}/summary`,
    );
  });

  it("ARCHIVED → summary", () => {
    expect(routeForDrop("ARCHIVED", ID, false)).toBe(
      `/app/drops/${ID}/summary`,
    );
  });

  it("hasPendingReview only affects the PROCESSING branch", () => {
    // For non-PROCESSING states the flag is irrelevant — assert it doesn't
    // change the destination.
    expect(routeForDrop("COMPLETED", ID, true)).toBe(
      `/app/drops/${ID}/summary`,
    );
    expect(routeForDrop("SCOPED", ID, true)).toBe(
      `/app/drops/new/upload?dropId=${ID}`,
    );
  });
});
