import { QueryObserver, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { QueryKeys } from "@/lib/query-keys";
import useGlobalEventListener from "./use-global-event-listener";

const mocks = vi.hoisted(() => ({
  updatePortfolio: vi.fn(),
  error: vi.fn(),
  marketSyncing: vi.fn(),
  syncIdle: vi.fn(),
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
}));

vi.mock("@/adapters", () => {
  const listener = (name: string) =>
    vi.fn(async (callback: (event: { payload: unknown }) => void) => {
      mocks.listeners.set(name, callback);
      return vi.fn();
    });
  return {
    isTauri: false,
    updatePortfolio: mocks.updatePortfolio,
    logger: { error: mocks.error },
    ...Object.fromEntries(
      [
        "listenAssetClassificationsChanged",
        "listenAssetEnrichmentStart",
        "listenAssetEnrichmentComplete",
        "listenBrokerSyncComplete",
        "listenBrokerSyncError",
        "listenDatabaseRestored",
        "listenMarketSyncComplete",
        "listenMarketSyncError",
        "listenMarketSyncStart",
        "listenPortfolioUpdateComplete",
        "listenGoalSummariesUpdated",
        "listenPortfolioUpdateError",
        "listenPortfolioUpdateStart",
      ].map((name) => [name, listener(name)]),
    ),
  };
});
vi.mock("@/context/portfolio-sync-context", () => ({
  usePortfolioSyncOptional: () => ({
    status: "idle",
    message: "",
    setMarketSyncing: mocks.marketSyncing,
    setIdle: mocks.syncIdle,
    setPortfolioCalculating: vi.fn(),
    setEnrichingAssets: vi.fn(),
  }),
}));
vi.mock("@/hooks/use-platform", () => ({ useIsMobileViewport: () => false }));
vi.mock("@/lib/asset-logo-registry", () => ({ assetLogoRegistry: { reset: vi.fn() } }));
vi.mock("react-router-dom", () => ({ useNavigate: () => vi.fn() }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("sonner", () => ({ toast: { loading: vi.fn(), dismiss: vi.fn(), error: vi.fn() } }));

function fire(name: string, payload: unknown = {}) {
  act(() => mocks.listeners.get(name)?.({ payload }));
}

const dayAdvance = {
  holdings: [],
  incompleteAccounts: [{ accountId: "due", status: "pending", reasonCode: "DAY_ADVANCE_PENDING" }],
};

async function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const hook = renderHook(() => useGlobalEventListener(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  await waitFor(() => expect(hook.result.current).toBe(true));
  expect(mocks.updatePortfolio).toHaveBeenCalledTimes(1);
  fire("listenPortfolioUpdateComplete");
  mocks.updatePortfolio.mockClear();
  return { client, ...hook };
}

describe("day-advance recovery through the existing portfolio job", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.listeners.clear();
    mocks.updatePortfolio.mockResolvedValue(undefined);
  });

  it("requests one update across holdings and asset reads, then can advance another day", async () => {
    const { client } = await setup();
    act(() => {
      client.setQueryData([QueryKeys.HOLDINGS, "all"], dayAdvance);
      client.setQueryData([QueryKeys.ASSET_HOLDINGS, "asset"], dayAdvance);
    });
    expect(mocks.updatePortfolio).toHaveBeenCalledTimes(1);
    fire("listenPortfolioUpdateStart");
    act(() => client.setQueryData([QueryKeys.HOLDINGS, "account"], dayAdvance));
    expect(mocks.updatePortfolio).toHaveBeenCalledTimes(1);
    fire("listenPortfolioUpdateComplete");
    act(() =>
      client.setQueryData([QueryKeys.HOLDINGS, "all"], { holdings: [], incompleteAccounts: [] }),
    );
    expect(mocks.updatePortfolio).toHaveBeenCalledTimes(1);
    act(() => client.setQueryData([QueryKeys.HOLDINGS, "all"], dayAdvance));
    expect(mocks.updatePortfolio).toHaveBeenCalledTimes(2);
  });

  it("leaves unchanged, ordinary pending, unavailable, and unrelated reads alone", async () => {
    const { client } = await setup();
    act(() => {
      client.setQueryData([QueryKeys.HOLDINGS, "complete"], {
        holdings: [],
        incompleteAccounts: [],
      });
      for (const status of ["pending", "unavailable"]) {
        client.setQueryData([QueryKeys.HOLDINGS, status], {
          holdings: [],
          incompleteAccounts: [{ accountId: "other", status, reasonCode: "PROJECTION_PENDING" }],
        });
      }
      client.setQueryData(["unrelated"], dayAdvance);
    });
    expect(mocks.updatePortfolio).not.toHaveBeenCalled();
  });
  it("refreshes unowned security history and prices on market completion without a portfolio event", async () => {
    const { client } = await setup();
    const prices = [
      [QueryKeys.QUOTE_HISTORY, "synthetic-unowned"],
      [QueryKeys.ASSET_DATA, "synthetic-unowned"],
      [QueryKeys.LATEST_QUOTES],
    ];
    const holdings = [QueryKeys.HOLDINGS, "all"];
    act(() => {
      for (const key of [...prices, holdings]) client.setQueryData(key, []);
    });
    fire("listenMarketSyncComplete", { failed_syncs: [] });
    await waitFor(() => {
      for (const key of prices) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    });
    expect(client.getQueryState(holdings)?.isInvalidated).toBe(false);
    expect(mocks.updatePortfolio).not.toHaveBeenCalled();
  });
  it("discards an initial pre-sync history response instead of retaining an empty chart", async () => {
    const { client } = await setup();
    const key = [QueryKeys.QUOTE_HISTORY, "synthetic-inflight"];
    let finishInitial!: (value: unknown[]) => void;
    const fresh = [{ close: 10 }];
    const fetch = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<unknown[]>((resolve) => {
            finishInitial = resolve;
          }),
      )
      .mockResolvedValue(fresh);
    const observer = new QueryObserver(client, { queryKey: key, queryFn: fetch });
    const unsubscribe = observer.subscribe(() => undefined);
    expect(fetch).toHaveBeenCalledOnce();
    fire("listenMarketSyncComplete", { failed_syncs: [] });
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(client.getQueryData(key)).toEqual(fresh));
    await act(async () => {
      finishInitial([]);
      await Promise.resolve();
    });
    expect(client.getQueryData(key)).toEqual(fresh);
    unsubscribe();
  });
  it("refreshes About metadata when enrichment finishes, ignoring an earlier blank profile response", async () => {
    const { client } = await setup();
    const key = [QueryKeys.ASSET_DATA, "synthetic-about"];
    let finishInitial!: (value: unknown) => void;
    const enriched = { notes: "Synthetic provider description" };
    const fetch = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishInitial = resolve;
          }),
      )
      .mockResolvedValue(enriched);
    const observer = new QueryObserver(client, { queryKey: key, queryFn: fetch });
    const unsubscribe = observer.subscribe(() => undefined);
    client.setQueryData([QueryKeys.ASSETS], []);
    fire("listenAssetEnrichmentComplete");
    await waitFor(() => expect(client.getQueryData(key)).toEqual(enriched));
    await act(async () => {
      finishInitial({ notes: null });
      await Promise.resolve();
    });
    expect(client.getQueryData(key)).toEqual(enriched);
    expect(client.getQueryState([QueryKeys.ASSETS])?.isInvalidated).toBe(true);
    unsubscribe();
  });
  it("keeps desktop progress state active until market completion or failure", async () => {
    await setup();
    fire("listenMarketSyncStart");
    expect(mocks.marketSyncing).toHaveBeenCalledTimes(1);
    expect(mocks.syncIdle).not.toHaveBeenCalled();
    fire("listenMarketSyncComplete");
    expect(mocks.syncIdle).toHaveBeenCalledTimes(1);
    fire("listenMarketSyncStart");
    fire("listenMarketSyncError", "synthetic failure");
    expect(mocks.syncIdle).toHaveBeenCalledTimes(2);
  });

  it("lets an existing job finish before requesting any still-due work", async () => {
    const { client } = await setup();
    fire("listenPortfolioUpdateStart");
    act(() => client.setQueryData([QueryKeys.HOLDINGS, "all"], dayAdvance));
    expect(mocks.updatePortfolio).not.toHaveBeenCalled();
    fire("listenPortfolioUpdateComplete");
    act(() => client.setQueryData([QueryKeys.HOLDINGS, "all"], dayAdvance));
    expect(mocks.updatePortfolio).toHaveBeenCalledTimes(1);
  });

  it("does not loop on a rejected job request and removes the query subscription on unmount", async () => {
    const { client, unmount } = await setup();
    mocks.updatePortfolio.mockRejectedValue(new Error("request failed"));
    act(() => client.setQueryData([QueryKeys.HOLDINGS, "all"], dayAdvance));
    await waitFor(() => expect(mocks.error).toHaveBeenCalled());
    act(() => client.setQueryData([QueryKeys.ASSET_HOLDINGS, "asset"], dayAdvance));
    expect(mocks.updatePortfolio).toHaveBeenCalledTimes(1);
    unmount();
    act(() => client.setQueryData([QueryKeys.HOLDINGS, "after-unmount"], dayAdvance));
    expect(mocks.updatePortfolio).toHaveBeenCalledTimes(1);
  });
});
