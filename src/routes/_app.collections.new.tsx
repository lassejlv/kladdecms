import { createFileRoute } from "@tanstack/react-router";
import { Empty } from "../components/empty";
import { SchemaEditor } from "../components/schema-editor";
import { useI18n } from "../i18n/context";
import { pageTitle } from "../i18n/head";
import { Route as AppRoute, useCanEditSchema } from "./_app";

export const Route = createFileRoute("/_app/collections/new")({
  head: pageTitle("nav.newCollection"),
  component: NewCollection,
});

function NewCollection() {
  const { collections } = AppRoute.useLoaderData();
  const { t } = useI18n();
  if (!useCanEditSchema()) return <Empty>{t("members.schemaAdminsOnly")}</Empty>;
  return <SchemaEditor collections={collections} />;
}
