#![cfg(test)]
//! Deposit, claimed-flag and parked-payout reads extend the entry's TTL, so a
//! position stays live from deposit through claim (#1129).

extern crate std;

use soroban_sdk::testutils::storage::Persistent as _;
use soroban_sdk::testutils::Ledger;

use crate::storage::{DataKey, BUMP_EXTEND, BUMP_THRESHOLD};
use crate::test_common::{Fixture, DEFAULT_DURATION, USDC};
use crate::types::{SIDE_A, SIDE_B};

fn ttl(f: &Fixture, key: &DataKey) -> u32 {
    f.env
        .as_contract(&f.contract_id, || f.env.storage().persistent().get_ttl(key))
}

fn advance_ledgers(f: &Fixture, ledgers: u32) {
    f.env.ledger().with_mut(|li| li.sequence_number += ledgers);
}

#[test]
fn reading_a_deposit_past_the_bump_threshold_extends_it_and_the_claim_succeeds() {
    let f = Fixture::new();
    let captain = f.user(0);
    let a1 = f.user(100 * USDC);
    let b1 = f.user(100 * USDC);
    let id = f.market(&captain, 0);

    f.client().deposit(&a1, &id, &SIDE_A, &(10 * USDC));
    f.client().deposit(&b1, &id, &SIDE_B, &(10 * USDC));
    let key = DataKey::Deposit(id, SIDE_A, a1.clone());
    assert_eq!(ttl(&f, &key), BUMP_EXTEND);

    // Below the bump threshold, but not yet archived.
    advance_ledgers(&f, BUMP_EXTEND - BUMP_THRESHOLD + 100);
    assert!(ttl(&f, &key) < BUMP_THRESHOLD);

    assert_eq!(f.client().get_deposit(&id, &SIDE_A, &a1), 10 * USDC);
    assert_eq!(ttl(&f, &key), BUMP_EXTEND, "a present deposit must be bumped on read");

    f.advance_by(DEFAULT_DURATION);
    f.client().resolve(&id, &SIDE_A);
    assert_eq!(f.client().claim(&a1, &id, &SIDE_A), 20 * USDC);

    let claimed = DataKey::Claimed(id, SIDE_A, a1.clone());
    advance_ledgers(&f, BUMP_EXTEND - BUMP_THRESHOLD + 100);
    assert!(ttl(&f, &claimed) < BUMP_THRESHOLD);
    assert!(f.client().has_claimed(&id, &SIDE_A, &a1));
    assert_eq!(ttl(&f, &claimed), BUMP_EXTEND, "a present claimed flag must be bumped on read");
}

#[test]
fn reading_an_absent_entry_does_not_create_it() {
    let f = Fixture::new();
    let captain = f.user(0);
    let a1 = f.user(100 * USDC);
    let id = f.market(&captain, 0);

    assert_eq!(f.client().get_deposit(&id, &SIDE_A, &a1), 0);
    assert!(!f.client().has_claimed(&id, &SIDE_A, &a1));
    assert_eq!(f.client().parked_payout(&id, &SIDE_A, &a1), 0);
    f.env.as_contract(&f.contract_id, || {
        assert!(!f.env.storage().persistent().has(&DataKey::Deposit(id, SIDE_A, a1.clone())));
        assert!(!f.env.storage().persistent().has(&DataKey::Claimed(id, SIDE_A, a1.clone())));
        assert!(!f.env.storage().persistent().has(&DataKey::Payout(id, SIDE_A, a1.clone())));
    });
}
