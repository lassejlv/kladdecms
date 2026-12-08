import { createFileRoute } from "@tanstack/react-router";
import { Empty } from "../components/empty";
import { SchemaEditor } from "../components/schema-editor";
import { Route as AppRoute } from "./_app";

export const Route = createFileRoute("/_app/collections/$collection/schema")({
  component: EditSchema,
});

function EditSchema() {
  const { collection: slug } = Route.useParams();
  const { collections } = AppRoute.useLoaderData();
  const collection = collections.find((candidate) => candidate.slug === slug);
  if (!collection) return <Empty>This collection doesn't exist.</Empty>;
  return <SchemaEditor key={collection.slug} collection={collection} collections={collections} />;
}
