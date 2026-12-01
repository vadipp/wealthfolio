import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createAsset,
  getAssets,
  getAssetProfile,
  getQuoteHistory,
  resolveSymbolQuote,
  syncMarketData,
} from "@/adapters";
import type { Asset, SymbolSearchResult } from "@/lib/types";
import { openLauncherSecurity } from "./launcher-security";
vi.mock("@/adapters", () => ({
  createAsset: vi.fn(),
  getAssets: vi.fn(),
  getAssetProfile: vi.fn(),
  getQuoteHistory: vi.fn(),
  resolveSymbolQuote: vi.fn(),
  syncMarketData: vi.fn(),
}));
const result = {
  symbol: "DEMO.TO",
  canonicalSymbol: "DEMO",
  canonicalExchangeMic: "XTSE",
  quoteType: "EQUITY",
  currency: "CAD",
  providerId: "YAHOO",
  providerSymbol: "DEMO.TO",
  longName: "Synthetic Demo",
} as SymbolSearchResult;
const asset = {
  id: "synthetic-asset",
  kind: "INVESTMENT",
  instrumentType: "EQUITY",
  instrumentSymbol: "DEMO",
  instrumentExchangeMic: "XTSE",
  quoteCcy: "CAD",
  quoteMode: "MARKET",
} as Asset;
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getAssets).mockResolvedValue([]);
  vi.mocked(resolveSymbolQuote).mockResolvedValue({ currency: "CAD" });
  vi.mocked(createAsset).mockResolvedValue(asset);
  vi.mocked(getAssetProfile).mockResolvedValue(asset);
  vi.mocked(getQuoteHistory).mockResolvedValue([]);
  vi.mocked(syncMarketData).mockResolvedValue();
});
describe("launcher security selection", () => {
  it("creates the exact selected listing and requests its history only", async () => {
    expect(await openLauncherSecurity(result)).toEqual(asset);
    expect(resolveSymbolQuote).toHaveBeenCalledWith(
      "DEMO",
      "XTSE",
      "EQUITY",
      "YAHOO",
      "CAD",
      "DEMO.TO",
    );
    expect(createAsset).toHaveBeenCalledWith(
      expect.objectContaining({
        instrumentSymbol: "DEMO",
        instrumentExchangeMic: "XTSE",
        quoteCcy: "CAD",
        providerSymbol: "DEMO.TO",
      }),
    );
    expect(syncMarketData).toHaveBeenCalledWith([asset.id], true);
  });
  it("reuses an unowned saved security and its prices without resolution or writes", async () => {
    vi.mocked(getQuoteHistory).mockResolvedValue([{ close: 10 }] as never);
    expect(await openLauncherSecurity({ ...result, existingAssetId: asset.id })).toEqual(asset);
    expect(createAsset).not.toHaveBeenCalled();
    expect(resolveSymbolQuote).not.toHaveBeenCalled();
    expect(syncMarketData).not.toHaveBeenCalled();
  });
  it("always backfills a newly selected security even if a latest quote arrived during creation", async () => {
    vi.mocked(getQuoteHistory).mockResolvedValue([{ close: 10 }] as never);
    await openLauncherSecurity(result);
    expect(syncMarketData).toHaveBeenCalledWith([asset.id], true);
  });
  it("announces background history work before waiting for its queue acknowledgement", async () => {
    const requested = vi.fn();
    vi.mocked(syncMarketData).mockImplementation(() => {
      expect(requested).toHaveBeenCalledOnce();
      return Promise.resolve();
    });
    await openLauncherSecurity(result, () => true, requested);
  });
  it("refreshes the saved list and reuses an existing exact listing", async () => {
    vi.mocked(getAssets).mockResolvedValue([asset]);
    await openLauncherSecurity(result);
    expect(createAsset).not.toHaveBeenCalled();
  });
  it("accepts provider stock types and retains the resolved provider identity", async () => {
    vi.mocked(resolveSymbolQuote).mockResolvedValue({
      currency: "CAD",
      resolvedProviderId: "YAHOO",
    });
    await openLauncherSecurity({
      ...result,
      quoteType: "STOCK",
      providerId: undefined,
      providerSymbol: undefined,
    });
    expect(createAsset).toHaveBeenCalledWith(
      expect.objectContaining({
        instrumentType: "EQUITY",
        providerId: "YAHOO",
        providerSymbol: "DEMO.TO",
      }),
    );
  });
  it("does not conflate listings sharing a ticker", async () => {
    vi.mocked(getAssets).mockResolvedValue([
      { ...asset, id: "synthetic-us", instrumentExchangeMic: "XNAS", quoteCcy: "USD" },
    ]);
    await openLauncherSecurity(result);
    expect(createAsset).toHaveBeenCalledOnce();
  });
  it.each([
    { ...result, canonicalExchangeMic: undefined },
    { ...result, quoteType: "UNKNOWN" },
  ])("rejects incomplete identity", async (input) => {
    await expect(openLauncherSecurity(input)).rejects.toThrow("identity");
    expect(createAsset).not.toHaveBeenCalled();
  });
  it("rejects unresolved or contradictory currency", async () => {
    vi.mocked(resolveSymbolQuote).mockResolvedValue(null);
    await expect(openLauncherSecurity(result)).rejects.toThrow("identity");
    vi.mocked(resolveSymbolQuote).mockResolvedValue({ currency: "USD" });
    await expect(openLauncherSecurity(result)).rejects.toThrow("identity");
    expect(createAsset).not.toHaveBeenCalled();
  });
  it("rejects saved listing currency conflicts instead of changing its settings", async () => {
    vi.mocked(getAssets).mockResolvedValue([{ ...asset, quoteCcy: "USD" }]);
    await expect(openLauncherSecurity(result)).rejects.toThrow("identity");
    expect(createAsset).not.toHaveBeenCalled();
  });
  it("uses provider-confirmed currency rather than an exchange-inferred provisional value", async () => {
    vi.mocked(resolveSymbolQuote).mockResolvedValue({ currency: "GBp" });
    vi.mocked(createAsset).mockResolvedValue({ ...asset, quoteCcy: "GBp" });
    await openLauncherSecurity({ ...result, currency: "GBP", currencySource: "exchange_inferred" });
    expect(createAsset).toHaveBeenCalledWith(expect.objectContaining({ quoteCcy: "GBp" }));
  });
  it("preserves crypto quote-pair identity", async () => {
    const crypto = {
      ...asset,
      instrumentType: "CRYPTO",
      instrumentSymbol: "COIN",
      instrumentExchangeMic: null,
      quoteCcy: "EUR",
    };
    vi.mocked(resolveSymbolQuote).mockResolvedValue({ currency: "EUR" });
    vi.mocked(createAsset).mockResolvedValue(crypto);
    vi.mocked(getAssets).mockResolvedValue([{ ...crypto, quoteCcy: "USD" }]);
    await openLauncherSecurity({
      ...result,
      symbol: "COIN-EUR",
      canonicalSymbol: "COIN",
      canonicalExchangeMic: undefined,
      quoteType: "CRYPTOCURRENCY",
      currency: "EUR",
    });
    expect(createAsset).toHaveBeenCalledWith(
      expect.objectContaining({
        instrumentType: "CRYPTO",
        instrumentSymbol: "COIN",
        quoteCcy: "EUR",
        instrumentExchangeMic: undefined,
      }),
    );
  });
  it("can retry a failed backfill without creating a duplicate", async () => {
    vi.mocked(syncMarketData).mockRejectedValueOnce(new Error("synthetic"));
    await expect(openLauncherSecurity(result)).rejects.toThrow();
    vi.mocked(getAssets).mockResolvedValue([asset]);
    await openLauncherSecurity(result);
    expect(createAsset).toHaveBeenCalledOnce();
    expect(syncMarketData).toHaveBeenCalledTimes(2);
  });
  it("does not request history if creation fails", async () => {
    vi.mocked(createAsset).mockRejectedValue(new Error("synthetic"));
    await expect(openLauncherSecurity(result)).rejects.toThrow();
    expect(syncMarketData).not.toHaveBeenCalled();
  });
  it("does not create after the query or profile context is dismissed during resolution", async () => {
    let current = true;
    vi.mocked(resolveSymbolQuote).mockImplementation(() => {
      current = false;
      return Promise.resolve({ currency: "CAD" });
    });
    await expect(openLauncherSecurity(result, () => current)).rejects.toThrow("cancelled");
    expect(createAsset).not.toHaveBeenCalled();
    expect(getAssets).not.toHaveBeenCalled();
  });
  it("does not queue history in a changed context after an in-flight creation", async () => {
    let current = true;
    vi.mocked(createAsset).mockImplementation(() => {
      current = false;
      return Promise.resolve(asset);
    });
    await expect(openLauncherSecurity(result, () => current)).rejects.toThrow("cancelled");
    expect(syncMarketData).not.toHaveBeenCalled();
  });
});

it("does not create another same-currency listing until the conflict is explicitly resolved", async () => {
  vi.mocked(getAssets).mockResolvedValue([{ ...asset, instrumentExchangeMic: "XNAS" }]);
  await expect(openLauncherSecurity(result)).rejects.toThrow("security_identity_review_required");
  expect(createAsset).not.toHaveBeenCalled();
  await openLauncherSecurity(result, () => true, undefined, true);
  expect(createAsset).toHaveBeenCalledOnce();
});

it("reuses a saved explicit provider identity without rewriting its metadata or listing", async () => {
  const saved = {
    ...asset,
    instrumentExchangeMic: "XNAS",
    providerConfig: { overrides: { YAHOO: { type: "equity_symbol", symbol: "DEMO.TO" } } },
  };
  vi.mocked(getAssets).mockResolvedValue([saved]);
  expect(await openLauncherSecurity(result)).toEqual(saved);
  expect(createAsset).not.toHaveBeenCalled();
});
