// The Shopify React Router SDK derives its `loginPath` as
// `${authPathPrefix}/login` (here: `/auth/login`) and 302s to it whenever a
// request reaches `authenticate.admin()` without valid `shop` + `host` query
// params. This route is the SDK's required handler for that path — it must
// call `shopify.login()` (NOT `authenticate.admin()`), otherwise the SDK
// detects a self-loop and throws a 500.
//
// For an embedded App Store app with managed installation, this surface is
// only reachable during local development before Shopify CLI has written the
// real tunnel URL into shopify.app.toml, or if the merchant lands on the app
// URL outside the Admin context. In normal operation merchants enter via the
// Admin iframe with shop+host params present and never see this form.

import { AppProvider } from "@shopify/shopify-app-react-router/react";
import { useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";

import { login } from "../../shopify.server";
import { loginErrorMessage } from "./error.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const errors = loginErrorMessage(await login(request));
  return { errors };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const errors = loginErrorMessage(await login(request));
  return { errors };
};

export default function Auth() {
  const loaderData = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const [shop, setShop] = useState("");
  const { errors } = actionData || loaderData;

  return (
    <AppProvider embedded={false}>
      <s-page>
        <Form method="post">
          <s-section heading="Log in">
            <s-text-field
              name="shop"
              label="Shop domain"
              details="example.myshopify.com"
              value={shop}
              onChange={(e) => setShop(e.currentTarget.value)}
              autocomplete="on"
              error={errors.shop}
            ></s-text-field>
            <s-button type="submit">Log in</s-button>
          </s-section>
        </Form>
      </s-page>
    </AppProvider>
  );
}
