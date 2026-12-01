import { searchTicker } from "@/adapters";
import { QueryKeys } from "@/lib/query-keys";
import { usePortfolioSyncOptional } from "@/context/portfolio-sync-context";
import type { Asset } from "@/lib/types";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { LauncherSecurityConflict } from "./launcher-security-identity";
import { openLauncherSecurity, type LauncherSecurity } from "./launcher-security";

const SEARCH_QUERY_KEY = "launcher-security-search";

export function useLauncherSecuritySearch(open: boolean, search: string) {
  const queryClient = useQueryClient();
  const syncContext = usePortfolioSyncOptional();
  const query = search.trim();
  const [debounced, setDebounced] = useState("");
  const [selecting, setSelecting] = useState(false);
  const [selectionError, setSelectionError] = useState(false);
  const [review, setReview] = useState<{
    result: LauncherSecurity;
    candidates: Asset[];
    onOpen: (id: string, symbol: string, name?: string | null, asset?: Asset) => void;
  } | null>(null);
  const busy = useRef(false);
  const generation = useRef(0);
  useEffect(() => {
    generation.current += 1;
    setSelectionError(false);
    setReview(null);
    const timer = setTimeout(() => setDebounced(open ? query : ""), 300);
    return () => clearTimeout(timer);
  }, [open, query]);
  useEffect(
    () => () => {
      generation.current += 1;
    },
    [],
  );
  const enabled = open && query.length > 0 && query === debounced;
  const results = useQuery({
    queryKey: [SEARCH_QUERY_KEY, debounced],
    queryFn: () => searchTicker(debounced),
    enabled,
    staleTime: 30_000,
    retry: false,
  });
  async function select(
    result: LauncherSecurity,
    onOpen: (id: string, symbol: string, name?: string | null, asset?: Asset) => void,
    allowDistinctListing = false,
  ) {
    // State alone does not guard two clicks within the same render.
    if (busy.current) return;
    busy.current = true;
    setSelecting(true);
    setReview(null);
    setSelectionError(false);
    const request = generation.current;
    let historyRequested = false;
    try {
      const asset = await openLauncherSecurity(
        result,
        () => request === generation.current,
        () => {
          historyRequested = true;
          syncContext?.setMarketSyncing();
        },
        allowDistinctListing,
      );
      void queryClient.invalidateQueries({ queryKey: [QueryKeys.ASSETS] });
      void queryClient.invalidateQueries({ queryKey: [SEARCH_QUERY_KEY] });
      void queryClient.invalidateQueries({ queryKey: [QueryKeys.QUOTE_HISTORY, asset.id] });
      if (request === generation.current)
        onOpen(asset.id, asset.displayCode || result.symbol, asset.name, asset);
    } catch (error) {
      // Do not surface provider payloads or instrument/account identifiers in errors.
      if (request === generation.current) {
        if (error instanceof LauncherSecurityConflict) {
          setReview({ result, candidates: error.candidates, onOpen });
        } else setSelectionError(true);
        if (historyRequested) syncContext?.setIdle();
      }
      void queryClient.invalidateQueries({ queryKey: [QueryKeys.ASSETS] });
      void queryClient.invalidateQueries({ queryKey: [SEARCH_QUERY_KEY] });
    } finally {
      busy.current = false;
      setSelecting(false);
    }
  }
  return {
    results: enabled ? (results.data ?? []) : [],
    isLoading: open && query.length > 0 && (!enabled || results.isFetching),
    isError: enabled && results.isError,
    selectionError,
    selecting,
    select,
    review,
    cancelReview: () => setReview(null),
    resolveReview: (asset?: Asset) => {
      if (!review) return;
      return select(
        asset
          ? { symbol: asset.displayCode || asset.instrumentSymbol || "", existingAssetId: asset.id }
          : review.result,
        review.onOpen,
        !asset,
      );
    },
  };
}
