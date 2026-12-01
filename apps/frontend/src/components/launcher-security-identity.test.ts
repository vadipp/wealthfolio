import { describe, expect, it } from "vitest";
import type { Asset } from "@/lib/types";
import { matchLauncherSecurity } from "./launcher-security-identity";

const asset = {
  id: "synthetic-existing",
  kind: "INVESTMENT",
  instrumentType: "EQUITY",
  instrumentSymbol: "DEMO",
  instrumentExchangeMic: "XNAS",
  quoteCcy: "USD",
  name: "Synthetic company",
  quoteMode: "MARKET",
} as Asset;
const result = {
  symbol: "DEMO",
  canonicalExchangeMic: "ARCX",
  quoteType: "ETF",
  currency: "USD",
  providerId: "YAHOO",
  providerSymbol: "DEMO",
  longName: "Synthetic company",
};
describe("launcher identity evidence", () => {
  it("requires review for a ticker/name match with conflicting listing metadata", () => {
    expect(matchLauncherSecurity(result, [asset])).toEqual({ candidates: [asset] });
  });
  it("reuses a unique explicit provider instrument, despite legacy exchange metadata", () => {
    const saved = {
      ...asset,
      providerConfig: { overrides: { YAHOO: { type: "equity_symbol", symbol: "DEMO" } } },
    };
    expect(matchLauncherSecurity(result, [saved]).exact).toEqual(saved);
  });
  it("does not mistake a preferred provider or inferred bare ticker for verified identity", () => {
    const saved = { ...asset, providerConfig: { preferred_provider: "YAHOO" } };
    expect(matchLauncherSecurity(result, [saved]).exact).toBeUndefined();
  });
  it("reuses a unique ISIN with matching currency and type", () => {
    const saved = {
      ...asset,
      instrumentExchangeMic: "ARCX",
      metadata: { identifiers: { isin: "US0000000002" } },
    };
    expect(
      matchLauncherSecurity({ ...result, symbol: "RENAMED", isin: "US0000000002" }, [saved]).exact,
    ).toEqual(saved);
  });
  it("does not collapse genuinely different venues just because their ISINs match", () => {
    const saved = { ...asset, metadata: { identifiers: { isin: "US0000000002" } } };
    const match = matchLauncherSecurity({ ...result, isin: "US0000000002" }, [saved]);
    expect(match.exact).toBeUndefined();
    expect(match.candidates).toEqual([saved]);
  });
  it("never lets a provider override defeat conflicting identifiers", () => {
    const saved = {
      ...asset,
      metadata: { identifiers: { isin: "US0000000002" } },
      providerConfig: { overrides: { YAHOO: { type: "equity_symbol", symbol: "DEMO" } } },
    };
    expect(
      matchLauncherSecurity({ ...result, isin: "US0000000010" }, [saved]).exact,
    ).toBeUndefined();
  });
  it("requires review for duplicated strong identity claims", () => {
    const saved = {
      ...asset,
      providerConfig: { overrides: { YAHOO: { type: "equity_symbol", symbol: "DEMO" } } },
    };
    const match = matchLauncherSecurity(result, [
      saved,
      { ...saved, id: "synthetic-second", instrumentExchangeMic: "ARCX" },
    ]);
    expect(match.exact).toBeUndefined();
    expect(match.candidates).toHaveLength(2);
  });
  it("keeps different currencies and instrument types separate", () => {
    expect(
      matchLauncherSecurity(result, [
        { ...asset, quoteCcy: "CAD" },
        { ...asset, instrumentType: "BOND" },
      ]).candidates,
    ).toEqual([]);
  });
  it("matches the selected exact listing, leaving another listing separate", () => {
    const selected = { ...asset, id: "synthetic-selected", instrumentExchangeMic: "ARCX" };
    expect(matchLauncherSecurity(result, [asset, selected]).exact).toEqual(selected);
  });
});
