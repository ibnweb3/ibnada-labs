use aiken/collection/dict
use aiken/collection/list
use cardano/address.{Address, Credential, Script, VerificationKey}
use cardano/assets.{AssetName, Assets, PolicyId}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, find_input,
  placeholder,
}
use contracts_library/authorization
use contracts_library/settings/types.{SettingsDatum}
use vault_settings.{VaultProtocolSettings, VaultSettingsParams, bps_denom}

pub const vault_nft_name: AssetName = "VAULT"

pub const share_token_name: AssetName = "SHARE"

pub const virtual_shares: Int = 1_000

pub const virtual_assets: Int = 1

/// On-chain state of a single Liquid Vault UTxO.
pub type VaultDatum {
  underlying_policy: PolicyId,
  underlying_asset: AssetName,
  accounted_assets: Int,
  total_shares: Int,
  accrued_fees: Int,
  strategist: Credential,
  total_yield_harvested: Int,
  total_fees_paid: Int,
}

pub type MintAction {
  InitVault
  SyncShares
}

pub type VaultAction {
  Deposit { amount: Int }
  Redeem { shares: Int }
  Harvest { yield_amount: Int }
  ClaimFees
}

/// Ceil division for protocol fees so dust favours the vault/treasury.
pub fn ceil_bps(amount: Int, bps: Int) -> Int {
  if bps <= 0 || amount <= 0 {
    0
  } else {
    (amount * bps + bps_denom - 1) / bps_denom
  }
}

/// Floor shares minted for `amount` of underlying assets using virtual offsets.
pub fn preview_deposit(
  amount: Int,
  accounted_assets: Int,
  total_shares: Int,
) -> Int {
  amount * (total_shares + virtual_shares) / (accounted_assets + virtual_assets)
}

/// Floor gross underlying assets redeemable for `shares` using virtual offsets.
pub fn preview_redeem(
  shares: Int,
  accounted_assets: Int,
  total_shares: Int,
) -> Int {
  shares * (accounted_assets + virtual_assets) / (total_shares + virtual_shares)
}

fn is_ada_vault(policy: PolicyId, name: AssetName) -> Bool {
  policy == assets.ada_policy_id && name == assets.ada_asset_name
}

fn underlying_qty(val: Assets, policy: PolicyId, name: AssetName) -> Int {
  if is_ada_vault(policy, name) {
    assets.lovelace_of(val)
  } else {
    assets.quantity_of(val, policy, name)
  }
}

fn valid_underlying_pair(
  policy: PolicyId,
  name: AssetName,
  own_policy: PolicyId,
) -> Bool {
  if policy == assets.ada_policy_id {
    name == assets.ada_asset_name
  } else {
    policy != own_policy
  }
}

validator liquid_vault(
  seed_ref: OutputReference,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) {
  mint(action: MintAction, own_policy: PolicyId, tx: Transaction) {
    when action is {
      InitVault -> {
        expect list.any(tx.inputs, fn(i) { i.output_reference == seed_ref })
        expect [Pair(m_name, m_qty)] =
          tx.mint |> assets.tokens(own_policy) |> dict.to_pairs()
        expect m_name == vault_nft_name && m_qty == 1

        expect [vault_out] =
          list.filter(
            tx.outputs,
            fn(o) {
              assets.quantity_of(o.value, own_policy, vault_nft_name) == 1
            },
          )
        expect vault_out.address.payment_credential == Script(own_policy)
        expect vault_out.reference_script == None
        expect assets.quantity_of(vault_out.value, own_policy, share_token_name) == 0
        expect InlineDatum(raw_d) = vault_out.datum
        expect d: VaultDatum = raw_d
        expect
          valid_underlying_pair(
            d.underlying_policy,
            d.underlying_asset,
            own_policy,
          )
        d.accounted_assets == 0 && d.total_shares == 0 && d.accrued_fees == 0 && d.total_yield_harvested == 0 && d.total_fees_paid == 0
      }

      SyncShares ->
        // Actual share mint/burn math is enforced by the vault spend validator
        // on the authentic VAULT-NFT input.
        list.any(
          tx.inputs,
          fn(input) {
            input.output.address.payment_credential == Script(own_policy) && assets.quantity_of(
              input.output.value,
              own_policy,
              vault_nft_name,
            ) == 1
          },
        )
    }
  }

  spend(
    datum: Option<VaultDatum>,
    action: VaultAction,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(d) = datum
    expect Some(own_input) = find_input(tx.inputs, own_ref)
    expect Script(own_policy) = own_input.output.address.payment_credential
    expect
      assets.quantity_of(own_input.output.value, own_policy, vault_nft_name) == 1

    let cfg = vault_settings.read(tx, settings_policy, settings_token_name)

    expect [cont_out] =
      list.filter(
        tx.outputs,
        fn(o) { assets.quantity_of(o.value, own_policy, vault_nft_name) == 1 },
      )
    expect cont_out.address == own_input.output.address
    expect cont_out.reference_script == None
    expect assets.quantity_of(cont_out.value, own_policy, share_token_name) == 0
    expect InlineDatum(raw_next) = cont_out.datum
    expect next_d: VaultDatum = raw_next

    expect next_d.underlying_policy == d.underlying_policy
    expect next_d.underlying_asset == d.underlying_asset
    expect next_d.strategist == d.strategist

    let mint_pairs = tx.mint |> assets.tokens(own_policy) |> dict.to_pairs()
    let in_u =
      underlying_qty(
        own_input.output.value,
        d.underlying_policy,
        d.underlying_asset,
      )
    let out_u =
      underlying_qty(cont_out.value, d.underlying_policy, d.underlying_asset)

    expect
      is_ada_vault(d.underlying_policy, d.underlying_asset) || assets.lovelace_of(
        cont_out.value,
      ) >= assets.lovelace_of(own_input.output.value)

    when action is {
      Deposit { amount } -> {
        expect !cfg.pause_protocol
        expect amount > 0
        let shares_out =
          preview_deposit(amount, d.accounted_assets, d.total_shares)
        expect shares_out > 0
        expect [Pair(m_name, m_qty)] = mint_pairs
        expect m_name == share_token_name && m_qty == shares_out
        expect next_d.accounted_assets == d.accounted_assets + amount
        expect next_d.total_shares == d.total_shares + shares_out
        expect next_d.accrued_fees == d.accrued_fees
        expect next_d.total_yield_harvested == d.total_yield_harvested
        expect next_d.total_fees_paid == d.total_fees_paid
        expect out_u >= in_u + amount
        out_u >= next_d.accounted_assets + next_d.accrued_fees
      }

      Redeem { shares } -> {
        // Redeem stays open even while paused so depositors are never locked in.
        expect shares > 0 && shares <= d.total_shares
        let gross = preview_redeem(shares, d.accounted_assets, d.total_shares)
        expect gross > 0 && gross <= d.accounted_assets
        let fee = ceil_bps(gross, cfg.exit_fee_bps)
        expect fee <= gross
        let net_out = gross - fee
        expect [Pair(m_name, m_qty)] = mint_pairs
        expect m_name == share_token_name && m_qty == -shares
        expect next_d.accounted_assets == d.accounted_assets - gross
        expect next_d.total_shares == d.total_shares - shares
        expect next_d.accrued_fees == d.accrued_fees + fee
        expect next_d.total_yield_harvested == d.total_yield_harvested
        expect next_d.total_fees_paid == d.total_fees_paid
        expect out_u >= in_u - net_out
        out_u >= next_d.accounted_assets + next_d.accrued_fees
      }

      Harvest { yield_amount } -> {
        expect
          authorization.is_authorized(
            d.strategist,
            tx.extra_signatories,
            tx.withdrawals,
          )
        expect yield_amount > 0
        expect mint_pairs == []
        let fee = ceil_bps(yield_amount, cfg.perf_fee_bps)
        expect fee <= yield_amount
        let net_yield = yield_amount - fee
        expect next_d.accounted_assets == d.accounted_assets + net_yield
        expect next_d.total_shares == d.total_shares
        expect next_d.accrued_fees == d.accrued_fees + fee
        expect
          next_d.total_yield_harvested == d.total_yield_harvested + yield_amount
        expect next_d.total_fees_paid == d.total_fees_paid
        expect out_u >= in_u + yield_amount
        out_u >= next_d.accounted_assets + next_d.accrued_fees
      }

      ClaimFees -> {
        expect d.accrued_fees > 0
        expect mint_pairs == []
        expect next_d.accounted_assets == d.accounted_assets
        expect next_d.total_shares == d.total_shares
        expect next_d.accrued_fees == 0
        expect next_d.total_yield_harvested == d.total_yield_harvested
        expect next_d.total_fees_paid == d.total_fees_paid + d.accrued_fees
        expect out_u >= in_u - d.accrued_fees
        expect out_u >= next_d.accounted_assets
        let tag: Data = own_ref
        list.any(
          tx.outputs,
          fn(o) {
            o.address == cfg.treasury && o.datum == InlineDatum(tag) && underlying_qty(
              o.value,
              d.underlying_policy,
              d.underlying_asset,
            ) >= d.accrued_fees
          },
        )
      }
    }
  }

  else(_) {
    fail
  }
}

// --------------------------------- TESTS --------------------------------------

const own_policy_id =
  #"7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a"

const settings_policy_id =
  #"11111111111111111111111111111111111111111111111111111111"

const settings_nft_name = "settings"

const lp_policy_id =
  #"22222222222222222222222222222222222222222222222222222222"

const lp_asset_name = "MIN_ADA_USDC_LP"

const strategist_key =
  #"0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a"

const strategist_script =
  #"0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b"

const treasury_key =
  #"3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c"

const user_key = #"4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d"

const stranger_key =
  #"9e9e9e9e9e9e9e9e9e9e9e9e9e9e9e9e9e9e9e9e9e9e9e9e9e9e9e9e"

const stake_key = #"5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f"

const tx_id =
  #"1111111111111111111111111111111111111111111111111111111111111111"

fn ref(index: Int) -> OutputReference {
  OutputReference { transaction_id: tx_id, output_index: index }
}

fn vault_address() -> Address {
  Address {
    payment_credential: Script(own_policy_id),
    stake_credential: Some(address.Inline(VerificationKey(stake_key))),
  }
}

fn treasury_address() -> Address {
  address.from_verification_key(treasury_key)
}

fn seed_input(index: Int) -> Input {
  Input {
    output_reference: ref(index),
    output: Output {
      address: address.from_verification_key(user_key),
      value: assets.from_lovelace(5_000_000),
      datum: NoDatum,
      reference_script: None,
    },
  }
}

fn settings_ref_input(
  paused: Bool,
  perf_bps: Int,
  exit_bps: Int,
) -> Input {
  let current: Data =
    VaultProtocolSettings {
      params: VaultSettingsParams {
        pause_protocol: paused,
        perf_fee_bps: perf_bps,
        exit_fee_bps: exit_bps,
        treasury: treasury_address(),
      },
    }
  Input {
    output_reference: ref(99),
    output: Output {
      address: address.from_script(settings_policy_id),
      value: assets.from_lovelace(2_000_000)
        |> assets.add(settings_policy_id, settings_nft_name, 1),
      datum: InlineDatum(
        SettingsDatum { current, next: None, next_apply: None },
      ),
      reference_script: None,
    },
  }
}

fn empty_ada_datum() -> VaultDatum {
  VaultDatum {
    underlying_policy: assets.ada_policy_id,
    underlying_asset: assets.ada_asset_name,
    accounted_assets: 0,
    total_shares: 0,
    accrued_fees: 0,
    strategist: VerificationKey(strategist_key),
    total_yield_harvested: 0,
    total_fees_paid: 0,
  }
}

fn empty_lp_datum() -> VaultDatum {
  VaultDatum {
    ..empty_ada_datum(),
    underlying_policy: lp_policy_id,
    underlying_asset: lp_asset_name,
  }
}

fn ada_vault_output(d: VaultDatum, lovelace: Int) -> Output {
  Output {
    address: vault_address(),
    value: assets.from_lovelace(lovelace)
      |> assets.add(own_policy_id, vault_nft_name, 1),
    datum: InlineDatum(d),
    reference_script: None,
  }
}

fn lp_vault_output(d: VaultDatum, lovelace: Int, lp_qty: Int) -> Output {
  Output {
    address: vault_address(),
    value: assets.from_lovelace(lovelace)
      |> assets.add(own_policy_id, vault_nft_name, 1)
      |> assets.add(lp_policy_id, lp_asset_name, lp_qty),
    datum: InlineDatum(d),
    reference_script: None,
  }
}

fn vault_input(index: Int, out: Output) -> Input {
  Input { output_reference: ref(index), output: out }
}

fn run_mint(action: MintAction, tx: Transaction) -> Bool {
  liquid_vault.mint(
    ref(0),
    settings_policy_id,
    settings_nft_name,
    action,
    own_policy_id,
    tx,
  )
}

fn run_spend(
  d: VaultDatum,
  action: VaultAction,
  index: Int,
  tx: Transaction,
) -> Bool {
  liquid_vault.spend(
    ref(0),
    settings_policy_id,
    settings_nft_name,
    Some(d),
    action,
    ref(index),
    tx,
  )
}

// ------------------------------------------------------------------- InitVault

test init_ada_vault_succeeds() {
  let tx =
    Transaction {
      ..placeholder,
      inputs: [seed_input(0)],
      outputs: [ada_vault_output(empty_ada_datum(), 2_000_000)],
      mint: assets.from_asset(own_policy_id, vault_nft_name, 1),
    }
  run_mint(InitVault, tx)
}

test init_lp_vault_succeeds() {
  let tx =
    Transaction {
      ..placeholder,
      inputs: [seed_input(0)],
      outputs: [lp_vault_output(empty_lp_datum(), 2_000_000, 0)],
      mint: assets.from_asset(own_policy_id, vault_nft_name, 1),
    }
  run_mint(InitVault, tx)
}

test init_without_seed_utxo_fails() fail {
  let tx =
    Transaction {
      ..placeholder,
      inputs: [seed_input(1)],
      outputs: [ada_vault_output(empty_ada_datum(), 2_000_000)],
      mint: assets.from_asset(own_policy_id, vault_nft_name, 1),
    }
  run_mint(InitVault, tx)
}

test init_minting_shares_alongside_nft_fails() fail {
  let tx =
    Transaction {
      ..placeholder,
      inputs: [seed_input(0)],
      outputs: [ada_vault_output(empty_ada_datum(), 2_000_000)],
      mint: assets.from_asset(own_policy_id, vault_nft_name, 1)
        |> assets.add(own_policy_id, share_token_name, 1_000),
    }
  run_mint(InitVault, tx)
}

test init_nonzero_initial_accounting_fails() fail {
  let bad_d = VaultDatum { ..empty_ada_datum(), accounted_assets: 100 }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [seed_input(0)],
      outputs: [ada_vault_output(bad_d, 2_000_000)],
      mint: assets.from_asset(own_policy_id, vault_nft_name, 1),
    }
  run_mint(InitVault, tx)
}

test init_wrapping_own_policy_fails() fail {
  let bad_d =
    VaultDatum {
      ..empty_ada_datum(),
      underlying_policy: own_policy_id,
      underlying_asset: share_token_name,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [seed_input(0)],
      outputs: [ada_vault_output(bad_d, 2_000_000)],
      mint: assets.from_asset(own_policy_id, vault_nft_name, 1),
    }
  run_mint(InitVault, tx)
}

// --------------------------------------------------------------------- Deposit

test deposit_ada_mints_exact_shares() {
  let d0 = empty_ada_datum()
  let amount = 10_000_000
  let shares = preview_deposit(amount, 0, 0)
  let d1 = VaultDatum { ..d0, accounted_assets: amount, total_shares: shares }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(1, ada_vault_output(d0, 2_000_000))],
      reference_inputs: [settings_ref_input(False, 1_000, 25)],
      outputs: [ada_vault_output(d1, 2_000_000 + amount)],
      mint: assets.from_asset(own_policy_id, share_token_name, shares),
    }
  run_spend(d0, Deposit { amount }, 1, tx) && run_mint(SyncShares, tx)
}

test deposit_lp_token_mints_exact_shares() {
  let d0 = empty_lp_datum()
  let amount = 500
  let shares = preview_deposit(amount, 0, 0)
  let d1 = VaultDatum { ..d0, accounted_assets: amount, total_shares: shares }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(1, lp_vault_output(d0, 2_000_000, 0))],
      reference_inputs: [settings_ref_input(False, 1_000, 25)],
      outputs: [lp_vault_output(d1, 2_000_000, amount)],
      mint: assets.from_asset(own_policy_id, share_token_name, shares),
    }
  run_spend(d0, Deposit { amount }, 1, tx) && run_mint(SyncShares, tx)
}

test deposit_when_paused_fails() fail {
  let d0 = empty_ada_datum()
  let amount = 10_000_000
  let shares = preview_deposit(amount, 0, 0)
  let d1 = VaultDatum { ..d0, accounted_assets: amount, total_shares: shares }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(1, ada_vault_output(d0, 2_000_000))],
      reference_inputs: [settings_ref_input(True, 1_000, 25)],
      outputs: [ada_vault_output(d1, 2_000_000 + amount)],
      mint: assets.from_asset(own_policy_id, share_token_name, shares),
    }
  run_spend(d0, Deposit { amount }, 1, tx)
}

test deposit_overmint_shares_fails() fail {
  let d0 = empty_ada_datum()
  let amount = 10_000_000
  let shares = preview_deposit(amount, 0, 0) + 1
  let d1 = VaultDatum { ..d0, accounted_assets: amount, total_shares: shares }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(1, ada_vault_output(d0, 2_000_000))],
      reference_inputs: [settings_ref_input(False, 1_000, 25)],
      outputs: [ada_vault_output(d1, 2_000_000 + amount)],
      mint: assets.from_asset(own_policy_id, share_token_name, shares),
    }
  run_spend(d0, Deposit { amount }, 1, tx)
}

test deposit_without_paying_underlying_fails() fail {
  let d0 = empty_ada_datum()
  let amount = 10_000_000
  let shares = preview_deposit(amount, 0, 0)
  let d1 = VaultDatum { ..d0, accounted_assets: amount, total_shares: shares }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(1, ada_vault_output(d0, 2_000_000))],
      reference_inputs: [settings_ref_input(False, 1_000, 25)],
      outputs: [ada_vault_output(d1, 2_000_000)],
      mint: assets.from_asset(own_policy_id, share_token_name, shares),
    }
  run_spend(d0, Deposit { amount }, 1, tx)
}

test deposit_hijack_stake_credential_fails() fail {
  let d0 = empty_ada_datum()
  let amount = 10_000_000
  let shares = preview_deposit(amount, 0, 0)
  let d1 = VaultDatum { ..d0, accounted_assets: amount, total_shares: shares }
  let hijacked_out =
    Output {
      ..ada_vault_output(d1, 2_000_000 + amount),
      address: Address {
        payment_credential: Script(own_policy_id),
        stake_credential: Some(address.Inline(VerificationKey(stranger_key))),
      },
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(1, ada_vault_output(d0, 2_000_000))],
      reference_inputs: [settings_ref_input(False, 1_000, 25)],
      outputs: [hijacked_out],
      mint: assets.from_asset(own_policy_id, share_token_name, shares),
    }
  run_spend(d0, Deposit { amount }, 1, tx)
}

// --------------------------------------------------------------------- Harvest

test harvest_by_key_strategist_raises_share_price_and_accrues_fee() {
  let d1 =
    VaultDatum {
      ..empty_ada_datum(),
      accounted_assets: 100_000_000,
      total_shares: 100_000_000_000,
    }
  let yield_amount = 10_000_000
  let fee = ceil_bps(yield_amount, 1_000)
  let d2 =
    VaultDatum {
      ..d1,
      accounted_assets: 100_000_000 + yield_amount - fee,
      accrued_fees: fee,
      total_yield_harvested: yield_amount,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(1, ada_vault_output(d1, 102_000_000))],
      reference_inputs: [settings_ref_input(False, 1_000, 25)],
      outputs: [ada_vault_output(d2, 112_000_000)],
      extra_signatories: [strategist_key],
    }
  run_spend(d1, Harvest { yield_amount }, 1, tx)
}

test harvest_by_smart_wallet_script_strategist_succeeds() {
  let d1 =
    VaultDatum {
      ..empty_ada_datum(),
      strategist: Script(strategist_script),
      accounted_assets: 100_000_000,
      total_shares: 100_000_000_000,
    }
  let yield_amount = 10_000_000
  let fee = ceil_bps(yield_amount, 1_000)
  let d2 =
    VaultDatum {
      ..d1,
      accounted_assets: 100_000_000 + yield_amount - fee,
      accrued_fees: fee,
      total_yield_harvested: yield_amount,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(1, ada_vault_output(d1, 102_000_000))],
      reference_inputs: [settings_ref_input(False, 1_000, 25)],
      outputs: [ada_vault_output(d2, 112_000_000)],
      withdrawals: [Pair(Script(strategist_script), 0)],
    }
  run_spend(d1, Harvest { yield_amount }, 1, tx)
}

test harvest_by_stranger_fails() fail {
  let d1 =
    VaultDatum {
      ..empty_ada_datum(),
      accounted_assets: 100_000_000,
      total_shares: 100_000_000_000,
    }
  let yield_amount = 10_000_000
  let fee = ceil_bps(yield_amount, 1_000)
  let d2 =
    VaultDatum {
      ..d1,
      accounted_assets: 100_000_000 + yield_amount - fee,
      accrued_fees: fee,
      total_yield_harvested: yield_amount,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(1, ada_vault_output(d1, 102_000_000))],
      reference_inputs: [settings_ref_input(False, 1_000, 25)],
      outputs: [ada_vault_output(d2, 112_000_000)],
      extra_signatories: [stranger_key],
    }
  run_spend(d1, Harvest { yield_amount }, 1, tx)
}

test harvest_negative_or_zero_yield_fails() fail {
  let d1 =
    VaultDatum {
      ..empty_ada_datum(),
      accounted_assets: 100_000_000,
      total_shares: 100_000_000_000,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(1, ada_vault_output(d1, 102_000_000))],
      reference_inputs: [settings_ref_input(False, 1_000, 25)],
      outputs: [ada_vault_output(d1, 102_000_000)],
      extra_signatories: [strategist_key],
    }
  run_spend(d1, Harvest { yield_amount: 0 }, 1, tx)
}

// ---------------------------------------------------------------------- Redeem

test redeem_returns_principal_plus_yield_minus_exit_fee() {
  let d2 =
    VaultDatum {
      ..empty_ada_datum(),
      accounted_assets: 109_000_000,
      total_shares: 100_000_000_000,
      accrued_fees: 1_000_000,
      total_yield_harvested: 10_000_000,
    }
  let shares = 50_000_000_000
  let gross = preview_redeem(shares, d2.accounted_assets, d2.total_shares)
  let exit_fee = ceil_bps(gross, 25)
  let net_out = gross - exit_fee
  let d3 =
    VaultDatum {
      ..d2,
      accounted_assets: d2.accounted_assets - gross,
      total_shares: d2.total_shares - shares,
      accrued_fees: d2.accrued_fees + exit_fee,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(1, ada_vault_output(d2, 112_000_000))],
      reference_inputs: [settings_ref_input(False, 1_000, 25)],
      outputs: [ada_vault_output(d3, 112_000_000 - net_out)],
      mint: assets.from_asset(own_policy_id, share_token_name, -shares),
    }
  run_spend(d2, Redeem { shares }, 1, tx) && run_mint(SyncShares, tx)
}

test redeem_succeeds_even_when_paused() {
  let d2 =
    VaultDatum {
      ..empty_ada_datum(),
      accounted_assets: 109_000_000,
      total_shares: 100_000_000_000,
    }
  let shares = 50_000_000_000
  let gross = preview_redeem(shares, d2.accounted_assets, d2.total_shares)
  let exit_fee = ceil_bps(gross, 25)
  let net_out = gross - exit_fee
  let d3 =
    VaultDatum {
      ..d2,
      accounted_assets: d2.accounted_assets - gross,
      total_shares: d2.total_shares - shares,
      accrued_fees: exit_fee,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(1, ada_vault_output(d2, 111_000_000))],
      reference_inputs: [settings_ref_input(True, 1_000, 25)],
      outputs: [ada_vault_output(d3, 111_000_000 - net_out)],
      mint: assets.from_asset(own_policy_id, share_token_name, -shares),
    }
  run_spend(d2, Redeem { shares }, 1, tx) && run_mint(SyncShares, tx)
}

test redeem_underburn_shares_fails() fail {
  let d2 =
    VaultDatum {
      ..empty_ada_datum(),
      accounted_assets: 100_000_000,
      total_shares: 100_000_000_000,
    }
  let shares = 50_000_000_000
  let gross = preview_redeem(shares, d2.accounted_assets, d2.total_shares)
  let exit_fee = ceil_bps(gross, 25)
  let net_out = gross - exit_fee
  let d3 =
    VaultDatum {
      ..d2,
      accounted_assets: d2.accounted_assets - gross,
      total_shares: d2.total_shares - shares,
      accrued_fees: exit_fee,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(1, ada_vault_output(d2, 102_000_000))],
      reference_inputs: [settings_ref_input(False, 1_000, 25)],
      outputs: [ada_vault_output(d3, 102_000_000 - net_out)],
      mint: assets.from_asset(own_policy_id, share_token_name, -(shares - 1)),
    }
  run_spend(d2, Redeem { shares }, 1, tx)
}

test redeem_drain_more_than_owed_fails() fail {
  let d2 =
    VaultDatum {
      ..empty_ada_datum(),
      accounted_assets: 100_000_000,
      total_shares: 100_000_000_000,
    }
  let shares = 50_000_000_000
  let gross = preview_redeem(shares, d2.accounted_assets, d2.total_shares)
  let exit_fee = ceil_bps(gross, 25)
  let net_out = gross - exit_fee
  let d3 =
    VaultDatum {
      ..d2,
      accounted_assets: d2.accounted_assets - gross,
      total_shares: d2.total_shares - shares,
      accrued_fees: exit_fee,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(1, ada_vault_output(d2, 102_000_000))],
      reference_inputs: [settings_ref_input(False, 1_000, 25)],
      outputs: [ada_vault_output(d3, 102_000_000 - net_out - 1)],
      mint: assets.from_asset(own_policy_id, share_token_name, -shares),
    }
  run_spend(d2, Redeem { shares }, 1, tx)
}

// ------------------------------------------------------------------- ClaimFees

fn fee_payout_output(tag_ref: OutputReference, lovelace: Int) -> Output {
  let tag: Data = tag_ref
  Output {
    address: treasury_address(),
    value: assets.from_lovelace(lovelace),
    datum: InlineDatum(tag),
    reference_script: None,
  }
}

test claim_fees_pays_tagged_treasury() {
  let d2 =
    VaultDatum {
      ..empty_ada_datum(),
      accounted_assets: 100_000_000,
      total_shares: 100_000_000_000,
      accrued_fees: 2_000_000,
    }
  let d3 = VaultDatum { ..d2, accrued_fees: 0, total_fees_paid: 2_000_000 }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(1, ada_vault_output(d2, 104_000_000))],
      reference_inputs: [settings_ref_input(False, 1_000, 25)],
      outputs: [
        ada_vault_output(d3, 102_000_000),
        fee_payout_output(ref(1), 2_000_000),
      ],
    }
  run_spend(d2, ClaimFees, 1, tx)
}

test claim_fees_without_ref_tag_fails() fail {
  let d2 =
    VaultDatum {
      ..empty_ada_datum(),
      accounted_assets: 100_000_000,
      total_shares: 100_000_000_000,
      accrued_fees: 2_000_000,
    }
  let d3 = VaultDatum { ..d2, accrued_fees: 0, total_fees_paid: 2_000_000 }
  let untagged =
    Output {
      address: treasury_address(),
      value: assets.from_lovelace(2_000_000),
      datum: NoDatum,
      reference_script: None,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(1, ada_vault_output(d2, 104_000_000))],
      reference_inputs: [settings_ref_input(False, 1_000, 25)],
      outputs: [ada_vault_output(d3, 102_000_000), untagged],
    }
  run_spend(d2, ClaimFees, 1, tx)
}

test claim_fees_double_satisfaction_two_vaults_one_payout_fails() fail {
  let d2 =
    VaultDatum {
      ..empty_ada_datum(),
      accounted_assets: 100_000_000,
      total_shares: 100_000_000_000,
      accrued_fees: 2_000_000,
    }
  let d3 = VaultDatum { ..d2, accrued_fees: 0, total_fees_paid: 2_000_000 }
  // Two identical vault UTxOs both claiming 2 ADA, with only ONE 4 ADA output
  // tagged for ref(1): ref(1) passes, ref(2) must fail!
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        vault_input(1, ada_vault_output(d2, 104_000_000)),
        vault_input(2, ada_vault_output(d2, 104_000_000)),
      ],
      reference_inputs: [settings_ref_input(False, 1_000, 25)],
      outputs: [
        ada_vault_output(d3, 102_000_000),
        fee_payout_output(ref(1), 4_000_000),
      ],
    }
  run_spend(d2, ClaimFees, 1, tx) && run_spend(d2, ClaimFees, 2, tx)
}

// --------------------------------------------------- Adversarial Attack Tests

// Attacker deposits 1 lovelace and donates 10,000 ADA directly to the vault
// UTxO before the victim deposits 5 ADA. Because pricing reads `accounted_assets`
// + virtual offsets instead of raw UTxO lovelace, the victim still gets full
// fair shares and cannot be zeroed out.
test attack_first_depositor_donation_inflation_blocked() {
  let d_after_attacker =
    VaultDatum {
      ..empty_ada_datum(),
      accounted_assets: 1,
      total_shares: 1_000,
    }
  let victim_deposit = 5_000_000
  let victim_shares =
    preview_deposit(
      victim_deposit,
      d_after_attacker.accounted_assets,
      d_after_attacker.total_shares,
    )
  let d_after_victim =
    VaultDatum {
      ..d_after_attacker,
      accounted_assets: d_after_attacker.accounted_assets + victim_deposit,
      total_shares: d_after_attacker.total_shares + victim_shares,
    }
  // Vault UTxO holds 10,000 ADA unsolicited donation + 2 ADA reserve + 1 lovelace.
  let donated_utxo_lovelace = 10_002_000_001
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        vault_input(1, ada_vault_output(d_after_attacker, donated_utxo_lovelace)),
      ],
      reference_inputs: [settings_ref_input(False, 1_000, 25)],
      outputs: [
        ada_vault_output(
          d_after_victim,
          donated_utxo_lovelace + victim_deposit,
        ),
      ],
      mint: assets.from_asset(own_policy_id, share_token_name, victim_shares),
    }
  victim_shares == 5_000_000_000 && run_spend(
    d_after_attacker,
    Deposit { amount: victim_deposit },
    1,
    tx,
  )
}

// Even with 0% fees, depositing and immediately redeeming across arbitrary
// amounts never returns more underlying assets than deposited.
test attack_rounding_deposit_redeem_loop_never_profits() {
  let amounts = [1, 7, 13, 99, 1_000, 999_999, 5_000_000]
  list.all(
    amounts,
    fn(amt) {
      let s = preview_deposit(amt, 123_456, 789_012)
      let back = preview_redeem(s, 123_456 + amt, 789_012 + s)
      back <= amt
    },
  )
}

test attack_sync_shares_mint_without_vault_input_fails() fail {
  let tx =
    Transaction {
      ..placeholder,
      inputs: [seed_input(1)],
      outputs: [],
      mint: assets.from_asset(own_policy_id, share_token_name, 1_000_000),
    }
  run_mint(SyncShares, tx)
}

test attack_excessive_fee_bps_in_settings_rejected() fail {
  let d0 = empty_ada_datum()
  let amount = 10_000_000
  let shares = preview_deposit(amount, 0, 0)
  let d1 = VaultDatum { ..d0, accounted_assets: amount, total_shares: shares }
  // 5000 bps = 50% > max_perf_fee_bps (3000 bps) -> must fail.
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(1, ada_vault_output(d0, 2_000_000))],
      reference_inputs: [settings_ref_input(False, 5_000, 25)],
      outputs: [ada_vault_output(d1, 2_000_000 + amount)],
      mint: assets.from_asset(own_policy_id, share_token_name, shares),
    }
  run_spend(d0, Deposit { amount }, 1, tx)
}

// ---------------------------------------------- Same-Tx Composability Tests

const foreign_protocol_id =
  #"abababababababababababababababababababababababababababab"

test composable_deposit_with_foreign_script_and_mint_succeeds() {
  let d0 = empty_ada_datum()
  let amount = 10_000_000
  let shares = preview_deposit(amount, 0, 0)
  let d1 = VaultDatum { ..d0, accounted_assets: amount, total_shares: shares }
  let foreign_in =
    Input {
      output_reference: ref(5),
      output: Output {
        address: address.from_script(foreign_protocol_id),
        value: assets.from_lovelace(5_000_000),
        datum: NoDatum,
        reference_script: None,
      },
    }
  let router_out =
    Output {
      address: address.from_script(foreign_protocol_id),
      value: assets.from_lovelace(2_000_000)
        |> assets.add(own_policy_id, share_token_name, shares)
        |> assets.add(foreign_protocol_id, "DEBT", 500),
      datum: NoDatum,
      reference_script: None,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(1, ada_vault_output(d0, 2_000_000)), foreign_in],
      reference_inputs: [settings_ref_input(False, 1_000, 25)],
      outputs: [ada_vault_output(d1, 2_000_000 + amount), router_out],
      mint: assets.from_asset(own_policy_id, share_token_name, shares)
        |> assets.add(foreign_protocol_id, "DEBT", 500),
    }
  run_mint(SyncShares, tx) && run_spend(d0, Deposit { amount }, 1, tx)
}

test composable_harvest_with_foreign_mint_and_script_strategist_succeeds() {
  let d1 =
    VaultDatum {
      ..empty_ada_datum(),
      accounted_assets: 100_000_000,
      total_shares: 100_000_000_000,
      strategist: Script(strategist_script),
    }
  let yield_amount = 10_000_000
  let fee = ceil_bps(yield_amount, 1_000)
  let d2 =
    VaultDatum {
      ..d1,
      accounted_assets: 100_000_000 + yield_amount - fee,
      accrued_fees: fee,
      total_yield_harvested: yield_amount,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(1, ada_vault_output(d1, 102_000_000))],
      reference_inputs: [settings_ref_input(False, 1_000, 25)],
      outputs: [ada_vault_output(d2, 112_000_000)],
      mint: assets.from_asset(foreign_protocol_id, "ZAP_RECEIPT", 1),
      withdrawals: [Pair(Script(strategist_script), 0)],
    }
  run_spend(d1, Harvest { yield_amount }, 1, tx)
}

test composable_dual_vault_claim_fees_isolated_by_own_ref_succeeds() {
  let d2 =
    VaultDatum {
      ..empty_ada_datum(),
      accounted_assets: 100_000_000,
      total_shares: 100_000_000_000,
      accrued_fees: 2_000_000,
    }
  let d3 = VaultDatum { ..d2, accrued_fees: 0, total_fees_paid: 2_000_000 }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        vault_input(1, ada_vault_output(d2, 104_000_000)),
        vault_input(2, ada_vault_output(d2, 104_000_000)),
      ],
      reference_inputs: [settings_ref_input(False, 1_000, 25)],
      outputs: [
        ada_vault_output(d3, 102_000_000),
        fee_payout_output(ref(1), 2_000_000),
        fee_payout_output(ref(2), 2_000_000),
      ],
    }
  run_spend(d2, ClaimFees, 1, tx) && run_spend(d2, ClaimFees, 2, tx)
}
