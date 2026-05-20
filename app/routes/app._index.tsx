// The /app index renders the Drops empty state directly — same component as
// /app/drops. A server-side `redirect("/app/drops")` would drop the document
// request's session-token query params (embedded=1, host, id_token, shop) and
// the second request would bounce through the SDK's login path. Rendering
// both routes against the same loader/component avoids that hop without
// needing a client-side <Navigate>.

export { default, loader } from "./app.drops._index";
