import { createFileRoute } from "@tanstack/react-router";
import { Empty } from "../components/empty";
import { SchemaEditor } from "../components/schema-editor";
import { useI18n } from "../i18n/context";
import { Route as AppRoute, useCanEditSchema, useVersionControl } from "./_app";

export const Route = createFileRoute("/_app/collections/$collection/schema")({
  component: EditSchema,
});

function EditSchema() {
  const { collection: slug } = Route.useParams();
  const { collections } = AppRoute.useLoaderData();
  const { t } = useI18n();
  const versionControl = useVersionControl();
  const canEditSchema = useCanEditSchema();
  const collection = collections.find((candidate) => candidate.slug === slug);
  if (!collection) return <Empty>{t("collection.missing")}</Empty>;
  if (!canEditSchema) return <Empty>{t("members.schemaAdminsOnly")}</Empty>;
  return (
    <SchemaEditor key={collection.slug} collection={collection} collections={collections} history={versionControl} />
  );
}
