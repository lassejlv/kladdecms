import { createFileRoute } from "@tanstack/react-router";
import { SchemaEditor } from "../components/schema-editor";
import { pageTitle } from "../i18n/head";
import { Route as AppRoute } from "./_app";

export const Route = createFileRoute("/_app/collections/new")({
  head: pageTitle("nav.newCollection"),
  component: NewCollection,
});

function NewCollection() {
  const { collections } = AppRoute.useLoaderData();
  return <SchemaEditor collections={collections} />;
}
