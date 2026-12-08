import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/")({ component: Home });

function Home() {
  return (
    <main>
      <h1>kladdecms</h1>
      <p>The admin UI lands here. The API lives under /api/v1.</p>
    </main>
  );
}
