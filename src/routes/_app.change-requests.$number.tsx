import { createFileRoute, notFound } from "@tanstack/react-router";
import { RequestView } from "../components/change-requests";
import { api, signedIn } from "../lib/api";

export const Route = createFileRoute("/_app/change-requests/$number")({
  loader: ({ params }) =>
    signedIn(api.changeRequest(Number(params.number))).catch((error) => {
      if (error?.status === 404 || error?.status === 400) throw notFound();
      throw error;
    }),
  component: ChangeRequestPage,
});

function ChangeRequestPage() {
  const request = Route.useLoaderData();
  return <RequestView key={request.number} request={request} />;
}
