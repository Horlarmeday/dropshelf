// /app/drops/new/upload — placeholder.
//
// Replaced by #12: the upload drop-zone, presign flow, R2 multipart, and
// the upload-progress UI all land in that issue. For this issue, the
// scope-lock redirect needs to land somewhere that renders the wizard
// header at "Upload" so the user can confirm the redirect happened.

import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { useTranslation } from "react-i18next";

import { authenticate } from "../shopify.server";
import db from "../db.server";
import { DropWizardHeader } from "../components/DropWizardHeader";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);

  const url = new URL(request.url);
  const dropId = url.searchParams.get("dropId");
  if (dropId === null || dropId === "") {
    return new Response(JSON.stringify({ error: "missing dropId" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const shop = await db.shop.findUnique({
    where: { shopifyDomain: session.shop },
  });
  if (shop === null) {
    return new Response(JSON.stringify({ error: "shop not found" }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });
  }

  const drop = await db.drop.findUnique({ where: { id: dropId } });
  if (drop === null || drop.shopId !== shop.id) {
    return new Response(JSON.stringify({ error: "drop not found" }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });
  }

  return {
    drop: { id: drop.id, state: drop.state },
  };
};

export default function DropUploadPage() {
  const data = useLoaderData<typeof loader>() as {
    drop: { id: string; state: import("@prisma/client").DropState };
  };
  const { t } = useTranslation();

  return (
    <s-page heading={t("drops.wizard.steps.upload")}>
      <DropWizardHeader
        currentStep="upload"
        dropId={data.drop.id}
        dropState={data.drop.state}
      />
      <s-banner tone="info">
        <s-paragraph>Upload step lands in #12.</s-paragraph>
      </s-banner>
    </s-page>
  );
}
