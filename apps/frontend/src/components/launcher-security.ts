import {
  createAsset,
  getAssets,
  getAssetProfile,
  getQuoteHistory,
  resolveSymbolQuote,
  syncMarketData,
} from "@/adapters";
import { mapQuoteTypeToInstrumentType, stripCryptoQuoteSuffix } from "@/lib/asset-utils";
import { LauncherSecurityConflict, matchLauncherSecurity } from "./launcher-security-identity";
import type { Asset, SymbolSearchResult } from "@/lib/types";

/** Selection only: search itself must never call this persistence path. */
export type LauncherSecurity = Partial<SymbolSearchResult> & Pick<SymbolSearchResult, "symbol">;

export async function openLauncherSecurity(
  result: LauncherSecurity,
  isCurrent: () => boolean = () => true,
  onHistoryRequested?: () => void,
  allowDistinctListing = false,
): Promise<Asset> {
  const requireCurrent = () => {
    if (!isCurrent()) throw new Error("cancelled");
  };
  requireCurrent();
  let asset: Asset;
  let needsHistory = false;
  if (result.existingAssetId) {
    asset = await getAssetProfile(result.existingAssetId);
  } else {
    const instrumentType = result.quoteType && mapQuoteTypeToInstrumentType(result.quoteType);
    const symbol = (result.canonicalSymbol || result.symbol).trim().toUpperCase();
    const mic = (result.canonicalExchangeMic || result.exchangeMic || "").trim().toUpperCase();
    // Never guess a listing, instrument type, or quote currency from a ticker.
    if (!instrumentType || !symbol || (instrumentType !== "CRYPTO" && !/^[A-Z0-9]{4}$/.test(mic))) {
      throw new Error("identity");
    }
    const resolved = await resolveSymbolQuote(
      symbol,
      mic || undefined,
      result.quoteType,
      result.providerId,
      result.currency,
      result.providerSymbol,
    );
    requireCurrent();
    const currency = resolved?.currency?.trim();
    if (
      !currency ||
      (result.currency &&
        result.currencySource !== "exchange_inferred" &&
        result.currency !== currency)
    ) {
      throw new Error("identity");
    }
    const canonicalSymbol =
      instrumentType === "CRYPTO" ? stripCryptoQuoteSuffix(symbol, currency) : symbol;
    const matchesListing = (candidate: Asset) =>
      candidate.instrumentType === instrumentType &&
      candidate.instrumentSymbol?.toUpperCase() === canonicalSymbol &&
      (instrumentType === "CRYPTO" ||
        (candidate.instrumentExchangeMic || "").toUpperCase() === mic);
    // Refresh before creating: another picker/tab may have saved this listing.
    const allSaved = await getAssets();
    const saved = allSaved.filter(matchesListing);
    requireCurrent();
    const match = matchLauncherSecurity({ ...result, currency }, allSaved);
    const exact = match.exact;
    if (!exact && match.candidates.length && !allowDistinctListing) {
      throw new LauncherSecurityConflict(match.candidates);
    }
    needsHistory = !exact;
    // Equity identity is unique by listing; a conflicting currency needs review.
    if (!exact && instrumentType !== "CRYPTO" && saved.length) throw new Error("identity");
    asset =
      exact ??
      (await createAsset({
        kind: "INVESTMENT",
        name: result.longName || result.shortName || symbol,
        displayCode: canonicalSymbol,
        isActive: true,
        quoteMode: "MARKET",
        quoteCcy: currency,
        instrumentType,
        instrumentTypeLabel: result.quoteType,
        instrumentSymbol: canonicalSymbol,
        instrumentExchangeMic: instrumentType === "CRYPTO" ? undefined : mic,
        providerId: result.providerId || resolved?.resolvedProviderId,
        providerSymbol: result.providerSymbol || result.symbol,
      }));
    // The backend can also return an existing identity. Do not silently open a
    // listing in another currency if it was created concurrently.
    if ((!exact && !matchesListing(asset)) || asset.quoteCcy !== currency)
      throw new Error("identity");
  }
  requireCurrent();
  if (asset.quoteMode === "MARKET" && (needsHistory || !(await getQuoteHistory(asset.id)).length)) {
    requireCurrent();
    onHistoryRequested?.();
    // The existing job/event system refreshes the ordinary asset chart on completion.
    // No holdings, activities or cash flows are created by this path.
    await syncMarketData([asset.id], true);
  }
  requireCurrent();
  return asset;
}
