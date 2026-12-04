#![allow(
    clippy::unwrap_used,
    clippy::panic,
    reason = "synthetic regression tests"
)]
mod support;

use chrono::NaiveDate;
use rust_decimal::Decimal;
use support::{Pipeline, Scenario};
use wealthfolio_portfolio_engine::model::*;

fn scenario() -> Scenario {
    serde_yaml::from_str(r#"
id: MANUAL-ZERO
policy: { base_currency: USD, timezone: UTC, as_of: 2025-01-10 }
accounts:
  - { id: account, currency: USD }
assets:
  - { id: asset, quote_ccy: USD, instrument_type: CRYPTO }
activities:
  - { id: received, account: account, type: UNKNOWN, subtype: UNCLASSIFIED_IN, date: 2025-01-01T10:00:00Z, asset: asset, quantity: 3 }
quotes:
  - { asset: asset, day: 2025-01-05, close: 0, zero_valuation: true }
  - { asset: asset, day: 2025-01-08, close: 20, source: YAHOO }
"#).unwrap()
}

#[test]
fn dated_zero_preserves_unknown_basis_and_units_and_survives_provider_history() {
    let pipeline = Pipeline::from_scenario(&scenario());
    let asset = AssetId::new("asset");
    let account = &pipeline.bundle.final_state.accounts[&AccountId::new("account")];
    assert_eq!(account.positions[&asset].quantity, Decimal::from(3));
    assert!(account.unknown_basis_assets.contains(&asset));
    let days = &pipeline.series[&AccountId::new("account")].days;
    let before = days
        .iter()
        .find(|d| d.date == NaiveDate::from_ymd_opt(2025, 1, 4).unwrap())
        .unwrap();
    let after = days.last().unwrap();
    assert_ne!(before.value_status, ValueStatus::Complete);
    assert_eq!(after.value_status, ValueStatus::Complete);
    assert_eq!(after.investment_market_value, Decimal::ZERO);
    assert_ne!(after.basis_status, BasisStatus::Complete);
    let surface =
        wealthfolio_portfolio_engine::QuoteSurface::from_observations(pipeline.facts().quotes());
    assert!(surface
        .latest_on_or_before(&asset, NaiveDate::from_ymd_opt(2025, 1, 4).unwrap())
        .is_none());
    assert_eq!(
        surface
            .latest_on_or_before(&asset, NaiveDate::from_ymd_opt(2025, 1, 10).unwrap())
            .unwrap()
            .close,
        Decimal::ZERO
    );
}

#[test]
fn provider_and_unmarked_zeroes_remain_invalid() {
    for (source, explicit) in [("YAHOO", true), ("MANUAL", false)] {
        let mut raw = scenario().raw_facts();
        raw.quotes[0].source = source.into();
        raw.quotes[0].zero_valuation = explicit;
        let pipeline = Pipeline::run(raw).unwrap();
        assert_eq!(pipeline.facts().quotes().len(), 1);
        assert!(pipeline
            .diagnostics()
            .iter()
            .any(|d| d.contains("InvalidQuote")));
    }
}

#[test]
fn write_down_preserves_known_basis_without_creating_a_disposal() {
    let mut raw = scenario().raw_facts();
    raw.activities[0].activity_type = "BUY".into();
    raw.activities[0].subtype = None;
    raw.activities[0].unit_price = Some(Decimal::from(10));
    raw.activities[0].amount = Some(Decimal::from(30));
    let pipeline = Pipeline::run(raw).unwrap();
    let account = &pipeline.bundle.final_state.accounts[&AccountId::new("account")];
    let position = &account.positions[&AssetId::new("asset")];
    assert_eq!(position.quantity, Decimal::from(3));
    assert_eq!(position.total_cost_basis, Decimal::from(30));
    assert!(pipeline.bundle.disposals.is_empty());
    let last = pipeline.series[&AccountId::new("account")]
        .days
        .last()
        .unwrap();
    assert_eq!(last.investment_market_value, Decimal::ZERO);
    assert_eq!(last.basis_status, BasisStatus::Complete);
}

#[test]
fn later_manual_price_reverses_the_write_down_without_rewriting_history() {
    let mut raw = scenario().raw_facts();
    raw.quotes.push(RawQuote {
        asset_id: "asset".into(),
        day: NaiveDate::from_ymd_opt(2025, 1, 9).unwrap(),
        close: Decimal::from(4),
        currency: "USD".into(),
        source: "MANUAL".into(),
        zero_valuation: false,
    });
    let pipeline = Pipeline::run(raw).unwrap();
    let surface =
        wealthfolio_portfolio_engine::QuoteSurface::from_observations(pipeline.facts().quotes());
    let asset = AssetId::new("asset");
    assert_eq!(
        surface
            .latest_on_or_before(&asset, NaiveDate::from_ymd_opt(2025, 1, 8).unwrap())
            .unwrap()
            .close,
        Decimal::ZERO
    );
    assert_eq!(
        surface
            .latest_on_or_before(&asset, NaiveDate::from_ymd_opt(2025, 1, 10).unwrap())
            .unwrap()
            .close,
        Decimal::from(4)
    );
}
