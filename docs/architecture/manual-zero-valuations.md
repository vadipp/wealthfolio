# Manual zero valuations

A manual write-down values an asset at zero from a chosen UTC quote date. It
does not dispose of units, change acquisition cost, or establish a realized loss.
Missing earlier prices and unknown basis remain unavailable.

The existing quote edit API and manual quote storage are reused. An explicit
write-down is a `MANUAL` quote whose OHLC, adjusted close and volume are all zero,
with notes starting `[zero-valuation] ` followed by a nonempty reason (at most
1024 characters). The interactive write door rejects future-dated write-downs.
Ordinary zero-price CSV imports remain invalid. A zero from a provider, an
unannotated manual zero, or a request flag without the annotation grants no
zero-valuation semantics.

Core verifies this envelope and passes `RawQuote.zero_valuation` to the engine.
That fact defaults to false for older inputs. The engine's ordinary positive
price validation is unchanged. A validated manual zero is carried forward until
a later valid manual quote changes it. Provider observations can still be stored
without revoking the write-down. Current, sparse and historical-window reads use
the same precedence, including an override older than the requested window.
Manual observations are indexed separately in the engine to avoid scanning a
whole provider history for every valuation date.

The quote editor offers the dated, reasoned action in manual pricing mode and
shows the reason in desktop and mobile history. A later manual price preserves
the historical write-down; deleting its quote removes the write-down entirely.
Both use the existing quote mutation, invalidation and recalculation paths.
No new network dependency, background worker, table or migration is introduced.

The annotation is retained in the existing encrypted database and consistent
database backups. Price-only CSV export is not a write-down recovery format.
Older application versions ignore the zero as an unusable price; image rollback
retains the current records but may show unavailable valuation until upgraded.

Regressions cover invalid provider/unmarked zeroes, dated value, known and
unknown basis, unchanged inventory/disposals, manual reversal, old historical
seeds, and SQLite preservation across provider upserts and history refresh.
