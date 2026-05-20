import { redirect } from "react-router";

// Auth boundary is the parent layout (`app/routes/app.tsx`). Child loaders
// do not re-call `authenticate.admin` — RR7 invokes them without the
// document request's `shop`/`host`/`id_token` query params, which would
// bounce them to /auth/login on every navigation.

export const loader = async () => {
  throw redirect("/app/drops");
};
