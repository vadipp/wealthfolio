//! Recorded native units remain inventory even below a display dust threshold.
#![allow(
    clippy::unwrap_used,
    clippy::panic,
    reason = "synthetic regression tests"
)]

mod support;

use rust_decimal::Decimal;
use std::str::FromStr;
use support::{Pipeline, Scenario};
use wealthfolio_portfolio_engine::model::*;

fn d(value: &str) -> Decimal {
    Decimal::from_str(value).unwrap()
}

fn run(activities: &str, method: CostBasisMethod) -> Pipeline {
    let source = format!(
        r#"
id: NATIVE-UNIT-PRECISION
policy: {{ base_currency: USD, timezone: UTC, as_of: 2025-01-10 }}
accounts:
  - {{ id: acc-a, currency: USD }}
  - {{ id: acc-b, currency: USD }}
assets:
  - {{ id: synthetic, quote_ccy: USD, instrument_type: CRYPTO }}
activities:
  - {{ id: deposit, account: acc-a, type: DEPOSIT, date: 2025-01-01T00:00:00Z, amount: 1000 }}
{activities}
quotes:
  - {{ asset: synthetic, day: 2025-01-01, close: 10 }}
  - {{ asset: synthetic, day: 2025-01-10, close: 10 }}
"#
    );
    let scenario: Scenario = serde_yaml::from_str(&source).unwrap();
    Pipeline::from_scenario(&scenario.with_cost_basis_method(method))
}

fn methods() -> [CostBasisMethod; 4] {
    [
        CostBasisMethod::Fifo,
        CostBasisMethod::Lifo,
        CostBasisMethod::Hifo,
        CostBasisMethod::Wac,
    ]
}

#[test]
fn a_partial_disposal_retains_native_remainder_and_basis() {
    for method in methods() {
        let pipeline = run(
            r#"
  - { id: buy, account: acc-a, type: BUY, date: 2025-01-01T10:00:00Z, asset: synthetic, quantity: 1.000000003, unit_price: 10, amount: 10.00000003 }
  - { id: sell, account: acc-a, type: SELL, date: 2025-01-02T10:00:00Z, asset: synthetic, quantity: 1, unit_price: 10, amount: 10 }
"#,
            method,
        );
        let position = &pipeline.bundle.final_state.accounts[&AccountId::new("acc-a")].positions
            [&AssetId::new("synthetic")];
        assert_eq!(position.quantity, d("0.000000003"), "{method:?}");
        assert_eq!(position.total_cost_basis, d("0.00000003"), "{method:?}");
        assert_eq!(
            position
                .lots
                .iter()
                .map(Lot::effective_quantity)
                .sum::<Decimal>(),
            position.quantity
        );
    }
}

#[test]
fn repeated_partial_disposals_do_not_accumulate_native_unit_loss() {
    let mut activities = String::new();
    for cycle in 0..4 {
        let day = cycle * 2 + 1;
        activities.push_str(&format!(
            "  - {{ id: buy-{cycle}, account: acc-a, type: BUY, date: 2025-01-{day:02}T10:00:00Z, asset: synthetic, quantity: 1.000000003, unit_price: 10, amount: 10.00000003 }}\n  - {{ id: sell-{cycle}, account: acc-a, type: SELL, date: 2025-01-{day:02}T11:00:00Z, asset: synthetic, quantity: 1, unit_price: 10, amount: 10 }}\n"
        ));
    }
    for method in methods() {
        let pipeline = run(&activities, method);
        let position = &pipeline.bundle.final_state.accounts[&AccountId::new("acc-a")].positions
            [&AssetId::new("synthetic")];
        assert_eq!(position.quantity, d("0.000000012"), "{method:?}");
        assert_eq!(position.total_cost_basis, d("0.00000012"), "{method:?}");
    }
}

#[test]
fn a_tiny_transfer_preserves_units_and_carried_basis_between_accounts() {
    for method in methods() {
        let pipeline = run(
            r#"
  - { id: buy, account: acc-a, type: BUY, date: 2025-01-01T10:00:00Z, asset: synthetic, quantity: 1, unit_price: 10, amount: 10 }
  - { id: out, account: acc-a, type: TRANSFER_OUT, date: 2025-01-02T10:00:00Z, asset: synthetic, quantity: 0.000000003, source_group_id: synthetic-pair }
  - { id: in, account: acc-b, type: TRANSFER_IN, date: 2025-01-02T10:00:00Z, asset: synthetic, quantity: 0.000000003, source_group_id: synthetic-pair }
"#,
            method,
        );
        let asset = AssetId::new("synthetic");
        let accounts = &pipeline.bundle.final_state.accounts;
        assert_eq!(
            accounts[&AccountId::new("acc-b")].positions[&asset].quantity,
            d("0.000000003")
        );
        assert_eq!(
            accounts
                .values()
                .filter_map(|a| a.positions.get(&asset))
                .map(|p| p.quantity)
                .sum::<Decimal>(),
            Decimal::ONE
        );
        assert_eq!(
            accounts
                .values()
                .filter_map(|a| a.positions.get(&asset))
                .map(|p| p.total_cost_basis)
                .sum::<Decimal>(),
            d("10")
        );
    }
}

#[test]
fn tiny_unclassified_units_remain_present_with_unknown_basis() {
    let pipeline = run(
        r#"
  - { id: unknown-in, account: acc-a, type: UNKNOWN, subtype: UNCLASSIFIED_IN, date: 2025-01-01T10:00:00Z, asset: synthetic, quantity: 0.000000003 }
"#,
        CostBasisMethod::Fifo,
    );
    let account = &pipeline.bundle.final_state.accounts[&AccountId::new("acc-a")];
    let asset = AssetId::new("synthetic");
    assert_eq!(account.positions[&asset].quantity, d("0.000000003"));
    assert!(account.unknown_basis_assets.contains(&asset));
}

#[test]
fn a_small_lot_remainder_survives_inside_a_larger_position() {
    let pipeline = run(
        r#"
  - { id: buy-first, account: acc-a, type: BUY, date: 2025-01-01T10:00:00Z, asset: synthetic, quantity: 1.000000003, unit_price: 10, amount: 10.00000003 }
  - { id: buy-second, account: acc-a, type: BUY, date: 2025-01-02T10:00:00Z, asset: synthetic, quantity: 10, unit_price: 10, amount: 100 }
  - { id: sell, account: acc-a, type: SELL, date: 2025-01-03T10:00:00Z, asset: synthetic, quantity: 1, unit_price: 10, amount: 10 }
"#,
        CostBasisMethod::Fifo,
    );
    let position = &pipeline.bundle.final_state.accounts[&AccountId::new("acc-a")].positions
        [&AssetId::new("synthetic")];
    assert_eq!(position.quantity, d("10.000000003"));
    assert_eq!(position.total_cost_basis, d("100.00000003"));
    assert_eq!(position.lots.len(), 2);
}

#[test]
fn a_tiny_position_can_be_partially_disposed() {
    for method in methods() {
        let pipeline = run(
            r#"
  - { id: buy, account: acc-a, type: BUY, date: 2025-01-01T10:00:00Z, asset: synthetic, quantity: 0.000000003, unit_price: 10, amount: 0.00000003 }
  - { id: sell, account: acc-a, type: SELL, date: 2025-01-02T10:00:00Z, asset: synthetic, quantity: 0.000000001, unit_price: 10, amount: 0.00000001 }
"#,
            method,
        );
        let position = &pipeline.bundle.final_state.accounts[&AccountId::new("acc-a")].positions
            [&AssetId::new("synthetic")];
        assert_eq!(position.quantity, d("0.000000002"), "{method:?}");
        assert_eq!(position.total_cost_basis, d("0.00000002"), "{method:?}");
        assert!(pipeline.bundle.rejected_activities().is_empty());
    }
}

#[test]
fn a_full_disposal_still_closes_the_position_without_dividing_by_zero() {
    for method in methods() {
        let pipeline = run(
            r#"
  - { id: buy, account: acc-a, type: BUY, date: 2025-01-01T10:00:00Z, asset: synthetic, quantity: 1, unit_price: 10, amount: 10 }
  - { id: sell, account: acc-a, type: SELL, date: 2025-01-02T10:00:00Z, asset: synthetic, quantity: 1, unit_price: 10, amount: 10 }
"#,
            method,
        );
        let position = &pipeline.bundle.final_state.accounts[&AccountId::new("acc-a")].positions
            [&AssetId::new("synthetic")];
        assert_eq!(position.quantity, Decimal::ZERO);
        assert_eq!(position.total_cost_basis, Decimal::ZERO);
        assert_eq!(position.average_cost, Decimal::ZERO);
        assert!(position.lots.is_empty());
        assert!(pipeline.bundle.rejected_activities().is_empty());
    }
}
