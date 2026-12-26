#![cfg(test)]
//! Schema-version compatibility checks for indexers.

use crate::contract::{MimirSquad, MimirSquadClient};
use crate::types::{Error, SCHEMA_VERSION};
use soroban_sdk::Env;

#[test]
fn current_schema_version_is_accepted() {
    let env = Env::default();
    let contract_id = env.register(MimirSquad, ());
    let client = MimirSquadClient::new(&env, &contract_id);

    assert_eq!(client.get_schema_version(), SCHEMA_VERSION);
    assert_eq!(
        client.try_require_schema_version(&SCHEMA_VERSION).unwrap(),
        Ok(())
    );
}

#[test]
fn older_and_newer_schema_versions_are_rejected_with_dedicated_error() {
    let env = Env::default();
    let contract_id = env.register(MimirSquad, ());
    let client = MimirSquadClient::new(&env, &contract_id);

    let older = client.try_require_schema_version(&0).unwrap_err().unwrap();
    assert_eq!(older, Error::UnsupportedSchemaVersion);

    let newer = client
        .try_require_schema_version(&(SCHEMA_VERSION + 1))
        .unwrap_err()
        .unwrap();
    assert_eq!(newer, Error::UnsupportedSchemaVersion);
}
