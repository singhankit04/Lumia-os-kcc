"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import { llmApi } from "@/lib/api";
import type {
  CredentialSource,
  KeyProvider,
  LLMModelDoc,
  LLMProviderId,
  LLMProviderStatusDoc,
  LLMSelectionDoc,
} from "@/lib/types";

interface CatalogState {
  providers: LLMProviderStatusDoc[];
  models: LLMModelDoc[];
  selection: LLMSelectionDoc;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  loaded: boolean;
}

let state: CatalogState = {
  providers: [],
  models: [],
  selection: { provider: "auto", model: "auto", credential_source: "auto" },
  loading: false,
  refreshing: false,
  error: null,
  loaded: false,
};

const listeners = new Set<() => void>();
let inflightLoad: Promise<void> | null = null;

function setState(patch: Partial<CatalogState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

export function resetLLMCatalog(): void {
  inflightLoad = null;
  setState({
    providers: [],
    models: [],
    selection: { provider: "auto", model: "auto", credential_source: "auto" },
    loading: false,
    refreshing: false,
    error: null,
    loaded: false,
  });
}

export async function refreshLLMCatalog(forceRefresh = false): Promise<void> {
  if (inflightLoad && !forceRefresh) return inflightLoad;
  setState({ loading: !state.loaded, refreshing: forceRefresh, error: null });
  inflightLoad = (async () => {
    try {
      const [provRes, modRes, selRes] = await Promise.all([
        llmApi.providers(),
        llmApi.models({ refresh: forceRefresh }),
        llmApi.getSelection(),
      ]);
      setState({
        providers: provRes.providers,
        models: modRes.models,
        selection: selRes,
        loading: false,
        refreshing: false,
        loaded: true,
        error: null,
      });
    } catch (e) {
      setState({
        loading: false,
        refreshing: false,
        loaded: true,
        error: e instanceof Error ? e.message : "Could not load LLM catalog",
      });
    } finally {
      inflightLoad = null;
    }
  })();
  return inflightLoad;
}

export async function updateLLMSelection(
  provider: LLMProviderId,
  model: string,
  credentialSource?: CredentialSource,
): Promise<LLMSelectionDoc> {
  const next = await llmApi.setSelection({
    provider,
    model,
    credential_source: credentialSource ?? state.selection.credential_source ?? "auto",
  });
  setState({ selection: next });
  return next;
}

export async function discoverProviderModels(provider: KeyProvider, apiKey?: string, accountId?: string): Promise<number> {
  const res = await llmApi.discover({ provider, api_key: apiKey, account_id: accountId });
  await refreshLLMCatalog(false);
  return res.count;
}

export function useLLMCatalog() {
  const snap = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state,
    () => state,
  );

  useEffect(() => {
    if (!state.loaded && !state.loading) {
      void refreshLLMCatalog(false);
    }
  }, []);

  const refresh = useCallback((force = true) => refreshLLMCatalog(force), []);
  const select = useCallback(
    (provider: LLMProviderId, model: string, credentialSource?: CredentialSource) =>
      updateLLMSelection(provider, model, credentialSource),
    [],
  );

  return {
    ...snap,
    refresh,
    select,
    discover: discoverProviderModels,
  };
}
