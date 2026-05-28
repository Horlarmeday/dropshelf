// Pure URL builder for the Processing-screen SSE channel (issue #16).
//
// Extracted from useEventSource so it can be unit-tested in the node test env
// (no jsdom / EventSource needed). The stream is authorized by a short-lived
// signed channel token (app/lib/events/channelToken.ts) on the `token` query
// param — a native EventSource can't set the App Bridge Authorization header,
// and authenticate.admin 302-bounces header-less requests, so the channel token
// (minted by an already-authenticated route) is what the SSE endpoint verifies.

/** The query param the SSE endpoint reads the signed channel token from. */
export const CHANNEL_TOKEN_PARAM = "token";

/**
 * Build the SSE events URL for a Drop, carrying the signed channel token on the
 * `token` query param so the endpoint can verify it without authenticate.admin.
 */
export function buildEventsUrl(dropId: string, channelToken: string): string {
  const params = new URLSearchParams({ [CHANNEL_TOKEN_PARAM]: channelToken });
  return `/app/api/drops/${encodeURIComponent(dropId)}/events?${params.toString()}`;
}

/** Path the hook fetches a fresh channel token from before each (re)connect. */
export function channelTokenUrl(dropId: string): string {
  return `/app/api/drops/${encodeURIComponent(dropId)}/channel-token`;
}
