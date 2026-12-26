//! Regression guard for the crate's module wiring (#1130).
//!
//! `lib.rs` once declared `contract` twice and never declared
//! `settlement_verifier`, so the verifier and its tests were not compiled.
//! Dropping both verifier declarations together still builds, so this test
//! reads the source instead of relying on the compiler to notice.

const LIB: &str = include_str!("lib.rs");
const VERIFIER: &str = include_str!("settlement_verifier.rs");

/// How many times `name` is declared as a file module, public or private.
fn declarations(source: &str, name: &str) -> usize {
    source
        .lines()
        .filter_map(|line| {
            let line = line.trim();
            line.strip_prefix("pub ").unwrap_or(line).strip_prefix("mod ")
        })
        .filter(|rest| rest.strip_suffix(';') == Some(name))
        .count()
}

fn check_wiring(source: &str) -> Result<(), &'static str> {
    if declarations(source, "contract") != 1
        || !source.lines().any(|line| line.trim() == "pub mod contract;")
    {
        return Err("contract must be declared once, as `pub mod contract;`");
    }
    if declarations(source, "settlement_verifier") != 1 {
        return Err("settlement_verifier must be declared once");
    }
    let mut previous = "";
    let mut gated = 0;
    for line in source.lines().map(str::trim) {
        if line == "mod test_settlement_verifier;" && previous == "#[cfg(test)]" {
            gated += 1;
        }
        previous = line;
    }
    if gated != 1 || declarations(source, "test_settlement_verifier") != 1 {
        return Err("test_settlement_verifier must be declared once under cfg(test)");
    }
    Ok(())
}

#[test]
fn contract_and_settlement_verifier_are_each_wired_once() {
    assert_eq!(check_wiring(LIB), Ok(()));
}

#[test]
fn a_second_contract_declaration_is_rejected() {
    let source = "pub mod contract;\nmod contract;\npub mod settlement_verifier;\n\
                  #[cfg(test)]\nmod test_settlement_verifier;\n";
    assert_eq!(
        check_wiring(source),
        Err("contract must be declared once, as `pub mod contract;`")
    );
}

#[test]
fn an_undeclared_verifier_is_rejected() {
    assert_eq!(
        check_wiring("pub mod contract;\n"),
        Err("settlement_verifier must be declared once")
    );
}

#[test]
fn verifier_tests_must_be_registered_under_cfg_test() {
    let expected = Err("test_settlement_verifier must be declared once under cfg(test)");
    let base = "pub mod contract;\npub mod settlement_verifier;\n";
    assert_eq!(check_wiring(base), expected);
    assert_eq!(
        check_wiring(
            "pub mod contract;\npub mod settlement_verifier;\nmod test_settlement_verifier;\n"
        ),
        expected
    );
}

#[test]
fn verifier_has_no_route_to_move_value() {
    for line in VERIFIER.lines().map(str::trim) {
        if line.starts_with("//") {
            continue;
        }
        for forbidden in ["soroban_sdk", "crate::escrow", "crate::storage", "token::"] {
            assert!(
                !line.contains(forbidden),
                "settlement_verifier must stay offline, found `{forbidden}`"
            );
        }
    }
}
