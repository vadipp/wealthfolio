import { mapQuoteTypeToInstrumentType, stripCryptoQuoteSuffix } from "@/lib/asset-utils";
import type { Asset, SymbolSearchResult } from "@/lib/types";

type Security = Partial<SymbolSearchResult> & Pick<SymbolSearchResult, "symbol">;
export interface SecurityMatch {
  exact?: Asset;
  candidates: Asset[];
}
const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

function normalizeIsin(value: unknown): string {
  const isin = text(value).toUpperCase();
  if (!/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(isin)) return "";
  const digits = isin.replace(/[A-Z]/g, (char) => String(char.charCodeAt(0) - 55));
  const sum = [...digits].reverse().reduce((sum, digit, index) => {
    const value = Number(digit) * (index % 2 ? 2 : 1);
    return sum + (value > 9 ? value - 9 : value);
  }, 0);
  return sum % 10 === 0 ? isin : "";
}

export function securityIsin(asset: Asset): string {
  const metadata = object(asset.metadata);
  return normalizeIsin(
    object(metadata.identifiers).isin || object(metadata.legacy).isin || metadata.isin,
  );
}

/** Only explicit provider overrides are evidence; inferred ticker suffixes are not. */
function providerSymbol(asset: Asset, provider: string): string {
  const overrides = object(object(asset.providerConfig).overrides);
  const value = overrides[provider.toUpperCase()];
  return typeof value === "string" ? text(value) : text(object(value).symbol);
}

export function matchLauncherSecurity(result: Security, assets: Asset[]): SecurityMatch {
  const type = result.quoteType && mapQuoteTypeToInstrumentType(result.quoteType);
  const currency = result.currency;
  const symbol = text(result.canonicalSymbol || result.symbol).toUpperCase();
  const canonical =
    type === "CRYPTO" && currency ? stripCryptoQuoteSuffix(symbol, currency) : symbol;
  const mic = text(result.canonicalExchangeMic || result.exchangeMic).toUpperCase();
  const isin = normalizeIsin(result.isin || result.canonicalSymbol || result.symbol);
  const compatible = assets.filter(
    (asset) =>
      asset.kind === "INVESTMENT" && asset.instrumentType === type && asset.quoteCcy === currency,
  );
  const strong = compatible.filter((asset) => {
    const storedIsin = securityIsin(asset);
    if (isin && storedIsin && isin !== storedIsin) return false;
    // An ISIN identifies the issue, not its trading venue. A known venue
    // conflict still needs review unless a provider-native listing proves it.
    const storedMic = text(asset.instrumentExchangeMic).toUpperCase();
    if (isin && storedIsin === isin && (!mic || !storedMic || storedMic === mic)) return true;
    return Boolean(
      result.providerId &&
      result.providerSymbol &&
      providerSymbol(asset, result.providerId) === result.providerSymbol,
    );
  });
  // Conflicting or duplicated strong claims require a choice, not arbitrary first-match wins.
  if (strong.length === 1) return { exact: strong[0], candidates: [] };
  const listing = compatible.filter(
    (asset) =>
      asset.instrumentSymbol?.toUpperCase() === canonical &&
      (type === "CRYPTO" || text(asset.instrumentExchangeMic).toUpperCase() === mic) &&
      !(isin && securityIsin(asset) && isin !== securityIsin(asset)),
  );
  if (!strong.length && listing.length === 1) return { exact: listing[0], candidates: [] };
  const name = text(result.longName || result.shortName).toLocaleLowerCase();
  const candidates = compatible.filter(
    (asset) =>
      strong.includes(asset) ||
      listing.includes(asset) ||
      asset.instrumentSymbol?.toUpperCase() === canonical ||
      Boolean(name && text(asset.name).toLocaleLowerCase() === name),
  );
  return { candidates };
}

export class LauncherSecurityConflict extends Error {
  constructor(public readonly candidates: Asset[]) {
    super("security_identity_review_required");
  }
}
