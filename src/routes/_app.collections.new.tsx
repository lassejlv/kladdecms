import { createFileRoute } from "@tanstack/react-router";
import { SchemaEditor } from "../components/schema-editor";
import { Route as AppRoute } from "./_app";

export const Route = createFileRoute("/_app/collections/new")({
  head: () => ({ meta: [{ title: "New collection · kladdecms" }] }),
  component: NewCollection,
});

function NewCollection() {
  const { collections } = AppRoute.useLoaderData();
  return <SchemaEditor collections={collections} />;
}
