use cardano/address.{Address}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{Transaction}
use contracts_library/settings/utils.{get_settings_datum}

pub const bps_denom: Int = 10_000

pub const max_perf_fee_bps: Int = 3_000

pub const max_exit_fee_bps: Int = 500

/// Protocol parameters stored inside the single-field `VaultProtocolSettings`
/// wrapper so the datum's `current` field encodes as `Constr(0, [_])`, matching
/// `@contracts-library/meshjs`'s precompiled `settingsTypedScript`.
pub type VaultSettingsParams {
  pause_protocol: Bool,
  perf_fee_bps: Int,
  exit_fee_bps: Int,
  treasury: Address,
}

/// Single-field wrapper required by `contracts-library` `settings_typed`.
pub type VaultProtocolSettings {
  params: VaultSettingsParams,
}

/// Read and bounds-check the vault settings from the transaction's reference
/// input holding the settings NFT.
pub fn read(
  tx: Transaction,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) -> VaultSettingsParams {
  let datum = get_settings_datum(tx, settings_policy, settings_token_name)
  expect wrapped: VaultProtocolSettings = datum.current
  let p = wrapped.params
  expect p.perf_fee_bps >= 0 && p.perf_fee_bps <= max_perf_fee_bps
  expect p.exit_fee_bps >= 0 && p.exit_fee_bps <= max_exit_fee_bps
  p
}
