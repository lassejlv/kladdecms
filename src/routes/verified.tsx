import { createFileRoute, Link } from "@tanstack/react-router";
import { AuthShell, authLink } from "../components/auth-shell";
import { buttonClass } from "../components/ui/button";

export const Route = createFileRoute("/verified")({
  head: () => ({ meta: [{ title: "Email verified · kladdecms" }] }),
  validateSearch: (search: Record<string, unknown>): { error?: string } =>
    typeof search.error === "string" ? { error: search.error } : {},
  component: Verified,
});

function Verified() {
  const { error } = Route.useSearch();
  if (error) {
    return (
      <AuthShell
        title="This link has expired"
        lede="Verification links work once. Sign in and we'll offer to send a new one."
      >
        <Link to="/sign-in" className={buttonClass({ variant: "primary" }, "w-full")}>
          Back to sign in
        </Link>
      </AuthShell>
    );
  }
  return (
    <AuthShell
      title="Email verified"
      lede="Your account is ready."
      footer={
        <Link to="/sign-in" className={authLink}>
          Sign in with another account
        </Link>
      }
    >
      <Link to="/" className={buttonClass({ variant: "primary" }, "w-full")}>
        Continue to kladdecms
      </Link>
    </AuthShell>
  );
}
