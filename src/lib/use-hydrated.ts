import { useEffect, useState } from "react";

/** False during SSR and the first client render; forms keep submit disabled until then. */
export const useHydrated = () => {
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  return hydrated;
};
