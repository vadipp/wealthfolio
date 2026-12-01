# Unclassified quantity movements

An ordinary `UNKNOWN` activity remains inert. An explicitly recorded `UNKNOWN`
activity with subtype `UNCLASSIFIED_IN` or `UNCLASSIFIED_OUT` moves the supplied
asset quantity while preserving its unclassified economic purpose. It requires
an asset and positive quantity. Price, cash amount, fee and tax must be absent
or zero; classify the activity to supply those economics.

These movements record no income, sale proceeds or contribution. Their flow
boundary remains unknown, and affected cost basis and gains remain unavailable.
Known quantities and market values remain visible. Missing acquisition cost must
never be presented as a zero-cost gain, including when a position also contains
acquisitions with known costs.

The derived account state retains the affected asset identities after a position
closes. This conservative marker survives checkpoints, internal transfers and
asset conversions. Holdings and lot-detail reads withhold incomplete cost and
gain figures. Classifying the activity and rebuilding its history removes the
marker when no other unclassified movements affect that history. A rejected
outflow cannot silently apply only part of its supplied quantity.

## Architecture impact

The portfolio engine owns quantity effects and basis completeness. Existing
position JSON carries a backward-compatible optional unknown-basis flag, and
engine checkpoints carry the affected asset identities. Normalized position
reads restore this flag from the position JSON written in the same transaction;
no database migration or raw activity rewrite is required. Existing persisted
positions default to an absent marker and keep the existing basis rules. A
lot-detail read additionally checks the existing latest snapshot reader for its
participating accounts before returning cost figures. There are no new
market-data requests, providers, secret-store operations, queues or retries.
Existing user type overrides take precedence. Both runtimes' existing app-info
response advertises `unclassifiedQuantityVersion: 1`; import clients must verify
this contract before writing quantity-bearing unknown activities. This adds no
new route or provider request.

New activity fingerprints include these subtypes' directions so equal incoming
and outgoing quantities cannot collapse into one row. Other activity
fingerprints retain their existing form. Deployments importing these subtypes
must retain their accounting support during later upgrades and recovery.

Synthetic validation covers units, inert ordinary unknown rows, unknown flow and
basis, checkpoint and transfer propagation, classification rebuilds, rejected
outflows, snapshot compatibility and direction-aware activity fingerprints.
