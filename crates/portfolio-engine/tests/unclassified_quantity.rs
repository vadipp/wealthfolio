//! Known quantities must survive without turning missing economics into gains.
#![allow(clippy::unwrap_used, clippy::panic, reason = "test code")]

mod support;

use chrono::NaiveDate;
use rust_decimal::Decimal;
use support::{Pipeline, Scenario};
use wealthfolio_portfolio_engine::{measure_account, model::*, project, MeasureProfile, Window};

fn scenario() -> Scenario {
    serde_yaml::from_str(r#"
id: UNCLASSIFIED-UNITS-01
policy: { base_currency: USD, timezone: UTC, as_of: 2025-01-06 }
accounts:
  - { id: acc-a, currency: USD }
  - { id: acc-b, currency: USD }
assets:
  - { id: synthetic, quote_ccy: USD }
activities:
  - { id: dep, account: acc-a, type: DEPOSIT, date: 2025-01-01T10:00:00Z, amount: 100 }
  - { id: buy, account: acc-a, type: BUY, date: 2025-01-01T11:00:00Z, asset: synthetic, quantity: 2, unit_price: 10, amount: 20 }
  - { id: unexplained-in, account: acc-a, type: UNKNOWN, subtype: UNCLASSIFIED_IN, date: 2025-01-02T10:00:00Z, asset: synthetic, quantity: 1 }
  - { id: unexplained-out, account: acc-a, type: UNKNOWN, subtype: UNCLASSIFIED_OUT, date: 2025-01-03T10:00:00Z, asset: synthetic, quantity: 0.5 }
  - { id: inert, account: acc-a, type: UNKNOWN, date: 2025-01-04T10:00:00Z, asset: synthetic, quantity: 100 }
  - { id: out, account: acc-a, type: TRANSFER_OUT, date: 2025-01-05T10:00:00Z, asset: synthetic, quantity: 1, source_group_id: synthetic-transfer }
  - { id: in, account: acc-b, type: TRANSFER_IN, date: 2025-01-06T10:00:00Z, asset: synthetic, quantity: 1, source_group_id: synthetic-transfer }
quotes:
  - { asset: synthetic, day: 2025-01-01, close: 10 }
  - { asset: synthetic, day: 2025-01-06, close: 12 }
"#).expect("synthetic scenario")
}

#[test]
fn known_units_remain_unclassified_and_never_report_complete_basis() {
    let pipeline = Pipeline::from_scenario(&scenario());
    let asset = AssetId::new("synthetic");
    let a = AccountId::new("acc-a");
    let b = AccountId::new("acc-b");
    let states = &pipeline.bundle.final_state.accounts;
    assert_eq!(states[&a].positions[&asset].quantity, Decimal::new(15, 1));
    assert_eq!(states[&b].positions[&asset].quantity, Decimal::ONE);
    assert!(states[&a].unknown_basis_assets.contains(&asset));
    assert!(states[&b].unknown_basis_assets.contains(&asset));
    assert_eq!(
        states
            .values()
            .map(|state| state.net_contribution)
            .sum::<Decimal>(),
        Decimal::from(100)
    );
    for id in [&a, &b] {
        assert_eq!(
            pipeline.series[id].days.last().unwrap().basis_status,
            BasisStatus::Unknown
        );
    }
    for event in pipeline
        .ledger()
        .events
        .iter()
        .filter(|event| event.kind == ActivityKind::Unknown)
    {
        assert!(event.cash.is_none());
        assert_eq!(event.attribution.income, Decimal::ZERO);
        assert_eq!(event.contribution, Contribution::None);
        if matches!(event.action, Action::SecurityTransfer { .. }) {
            assert_eq!(event.flow.boundary, Boundary::Unknown);
        }
    }
}

#[test]
fn checkpoints_and_in_flight_transfers_preserve_missing_basis() {
    let pipeline = Pipeline::from_scenario(&scenario());
    let range = pipeline.range();
    let split = NaiveDate::from_ymd_opt(2025, 1, 5).unwrap();
    let first = project(
        pipeline.ledger(),
        pipeline.facts(),
        &pipeline.fx(),
        None,
        DateRange {
            start: range.start,
            end: split,
        },
    )
    .unwrap();
    assert!(first.final_state.transfer_cache["synthetic-transfer"].unknown_basis);
    let checkpoint =
        serde_json::from_slice(&serde_json::to_vec(&first.final_state).unwrap()).unwrap();
    let second = project(
        pipeline.ledger(),
        pipeline.facts(),
        &pipeline.fx(),
        Some(checkpoint),
        DateRange {
            start: split.succ_opt().unwrap(),
            end: range.end,
        },
    )
    .unwrap();
    assert_eq!(second.final_state, pipeline.bundle.final_state);
}

#[test]
fn a_user_classification_rebuilds_known_basis() {
    let mut raw = scenario().raw_facts();
    for row in &mut raw.activities {
        if row.id == "unexplained-in" {
            row.activity_type_override = Some("BUY".into());
            row.unit_price = Some(Decimal::from(10));
            row.amount = Some(Decimal::from(10));
        } else if row.id == "unexplained-out" {
            row.activity_type_override = Some("SELL".into());
            row.unit_price = Some(Decimal::from(12));
            row.amount = Some(Decimal::from(6));
        }
    }
    let pipeline = Pipeline::run(raw).unwrap();
    assert!(pipeline
        .bundle
        .final_state
        .accounts
        .values()
        .all(|state| state.unknown_basis_assets.is_empty()));
    assert!(pipeline
        .series
        .values()
        .all(|series| series.days.last().unwrap().basis_status == BasisStatus::Complete));
}

#[test]
fn an_unclassified_outflow_cannot_partially_apply_and_lose_source_units() {
    let mut raw = scenario().raw_facts();
    raw.activities
        .retain(|row| matches!(row.id.as_str(), "dep" | "buy" | "unexplained-out"));
    raw.activities
        .iter_mut()
        .find(|row| row.id == "unexplained-out")
        .unwrap()
        .quantity = Some(Decimal::from(5));
    let pipeline = Pipeline::run(raw).unwrap();
    assert!(pipeline
        .bundle
        .rejected_activities()
        .contains(&ActivityId::new("unexplained-out")));
    let state = &pipeline.bundle.final_state.accounts[&AccountId::new("acc-a")];
    assert_eq!(
        state.positions[&AssetId::new("synthetic")].quantity,
        Decimal::from(2)
    );
    assert!(state.unknown_basis_assets.is_empty());
}

#[test]
fn known_units_do_not_require_a_fabricated_acquisition_fx_rate() {
    let mut raw = scenario().raw_facts();
    raw.activities.retain(|row| row.id == "unexplained-in");
    raw.assets[0].quote_currency = "EUR".into();
    let pipeline = Pipeline::run(raw).unwrap();
    assert!(pipeline.bundle.rejected_activities().is_empty());
    let state = &pipeline.bundle.final_state.accounts[&AccountId::new("acc-a")];
    assert_eq!(
        state.positions[&AssetId::new("synthetic")].quantity,
        Decimal::ONE
    );
    assert!(state
        .unknown_basis_assets
        .contains(&AssetId::new("synthetic")));
}

#[test]
fn an_unrecognized_type_cannot_accidentally_enable_quantity_effects() {
    let mut raw = scenario().raw_facts();
    raw.activities
        .retain(|row| matches!(row.id.as_str(), "dep" | "buy" | "unexplained-in"));
    raw.activities
        .iter_mut()
        .find(|row| row.id == "unexplained-in")
        .unwrap()
        .activity_type = "SYNTHETIC_UNMAPPED_TYPE".into();
    let pipeline = Pipeline::run(raw).unwrap();
    let state = &pipeline.bundle.final_state.accounts[&AccountId::new("acc-a")];
    assert_eq!(
        state.positions[&AssetId::new("synthetic")].quantity,
        Decimal::from(2)
    );
    assert!(state.unknown_basis_assets.is_empty());
}

#[test]
fn unclassified_movements_cannot_be_reported_as_confirmed_investment_returns() {
    let pipeline = Pipeline::from_scenario(&scenario());
    let lots = pipeline.lots();
    let inputs = pipeline.measure_inputs(&lots);
    let result = measure_account(
        &inputs,
        &AccountId::new("acc-a"),
        Window {
            start: None,
            end: None,
        },
        MeasureProfile::Full,
        true,
    )
    .unwrap();
    assert!(result.returns.twr.period.is_none());
    assert!(result.returns.money_weighted.period.is_none());
    assert!(result.amounts.gain.is_none());
    assert_eq!(result.amounts.flows, FlowKnowledge::Missing);
}
