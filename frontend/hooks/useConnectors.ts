"use client";

import { useCallback, useEffect, useState } from "react";
import { ApiError, connectorsApi } from "@/lib/api";
import { mergeCatalog } from "@/lib/connectors";
import type { ConnectorDoc } from "@/lib/types";

/** Catalog + connections merged for the directory. An absent backend route is an empty state, not an error. */
export function useConnectors() {
  const [items, setItems] = useState<ConnectorDoc[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const [catalog, connections] = await Promise.all([connectorsApi.catalog(), connectorsApi.connections()]);
      setItems(mergeCatalog(catalog, connections));
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not reach Lumia.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // Deferred so the fetch and its state updates run after the effect, not inside it.
    const t = setTimeout(() => void reload(), 0);
    return () => clearTimeout(t);
  }, [reload]);

  return { items, loading, error, reload };
}
