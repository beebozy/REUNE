//! CKB-VM integration tests for the Reune ticket type script.
//!
//! The contract is a RISC-V binary executed by `ckb-testtool`; no native
//! simulator or reimplementation is used. Every "accepted" case is a full
//! transaction verification, and every "rejected" case is the same
//! verification returning an error.

use ckb_testtool::ckb_types::{
    bytes::Bytes,
    core::{Capacity, ScriptHashType},
    packed::{CellOutput, Script},
    prelude::*,
};
use ticket_script_tests::*;

// ---------------------------------------------------------------------------
// Capacity
// ---------------------------------------------------------------------------

#[test]
fn ticket_capacity_breakdown_and_budget() {
    // The type script's code hash is always 32 bytes. The shape below matches
    // the deployed script: 32-byte code hash, 1-byte hash type, 96-byte args.
    let type_script = Script::new_builder()
        .code_hash([0u8; 32].pack())
        .hash_type(ScriptHashType::Type)
        .args(Bytes::from(vec![0u8; ARGS_LEN]))
        .build();

    // Real attendee JoyID lock: 32-byte code hash, 1-byte hash type, 20-byte args.
    let output = CellOutput::new_builder()
        .lock(joyid_lock())
        .type_(Some(type_script).pack())
        .build();

    let occupied = output
        .occupied_capacity(Capacity::bytes(TICKET_DATA_LEN).unwrap())
        .expect("occupied capacity");
    let shannons = occupied.as_u64();

    // 8 + 121 data + 55 lock + 129 type = 313 bytes. CKB charges 1 CKB per byte
    // of occupied cell structure, so 313 bytes = 313 CKB.
    //
    // The JoyID args are 22 bytes: a 2-byte algorithm id plus the 20-byte
    // public-key hash. Counting only the 20-byte hash would understate the
    // minimum by 2 CKB.
    assert_eq!(shannons, 313 * CKB);

    println!("Ticket cell occupied capacity:");
    println!("  capacity field          8 bytes");
    println!("  data                  121 bytes");
    println!("  lock (JoyID)           55 bytes (32 + 1 + 22)");
    println!("  type script           129 bytes (32 + 1 + 96)");
    println!("  total                 313 bytes = 313 CKB = {shannons} shannons");

    let budget = 120_000u64 * CKB;
    let tickets = budget / shannons;
    let used = tickets * 313;
    let spare = 120_000 - used;
    println!("  120,000 CKB supports {tickets} tickets ({used} CKB used, {spare} CKB spare)");
    assert_eq!(tickets, 383);
    assert_eq!(used, 119_879);
    assert_eq!(spare, 121);
}

// ---------------------------------------------------------------------------
// Valid mint
// ---------------------------------------------------------------------------

#[test]
fn valid_mint_is_accepted() {
    let mut fixture = Fixture::new();
    let tx = valid_mint(&mut fixture);
    let cycles = fixture
        .ctx
        .verify_tx(&tx, MAX_CYCLES)
        .expect("valid issuer-authorized mint must pass");
    println!("valid mint cycles: {cycles}");
}

// ---------------------------------------------------------------------------
// Mint authorization
// ---------------------------------------------------------------------------

#[test]
fn non_issuer_mint_is_rejected() {
    let mut fixture = Fixture::new();

    // The only input is owned by the attendee, not the issuer.
    let attendee_cell =
        create_funded_cell(&mut fixture.ctx, &fixture.attendee_lock, INPUT_CAPACITY);
    let input = input_from(attendee_cell);

    let type_id = ticket_type_id(&input, 0);
    let args = ticket_args(&type_id, &fixture.attendee_hash, &fixture.issuer_hash);
    let type_script = fixture.ticket_script(&args);

    let ticket = ticket_output(&fixture.attendee_lock, &type_script, TICKET_CAPACITY);
    let change = plain_output(&fixture.attendee_lock, INPUT_CAPACITY - TICKET_CAPACITY);
    let tx = build_tx(
        &mut fixture.ctx,
        vec![input],
        vec![ticket, change],
        vec![ticket_data(), Bytes::new()],
    );

    assert!(
        fixture.ctx.verify_tx(&tx, MAX_CYCLES).is_err(),
        "mint without an issuer input must be rejected"
    );
}

#[test]
fn mint_with_unrelated_issuer_hash_is_rejected() {
    let mut fixture = Fixture::new();

    let issuer_cell = create_funded_cell(&mut fixture.ctx, &fixture.issuer_lock, INPUT_CAPACITY);
    let input = input_from(issuer_cell);

    let type_id = ticket_type_id(&input, 0);
    // The declared issuer hash does not match any input lock.
    let args = ticket_args(&type_id, &fixture.attendee_hash, &[0x77; 32]);
    let type_script = fixture.ticket_script(&args);

    let ticket = ticket_output(&fixture.attendee_lock, &type_script, TICKET_CAPACITY);
    let change = plain_output(&fixture.issuer_lock, INPUT_CAPACITY - TICKET_CAPACITY);
    let tx = build_tx(
        &mut fixture.ctx,
        vec![input],
        vec![ticket, change],
        vec![ticket_data(), Bytes::new()],
    );

    assert!(
        fixture.ctx.verify_tx(&tx, MAX_CYCLES).is_err(),
        "mint whose declared issuer did not authorize it must be rejected"
    );
}

/// Deliberate documentation test for a known limitation.
///
/// The script can only require that the *declared* issuer authorized the mint.
/// It cannot know Reune's canonical issuer hash because the hash is passed in
/// attacker-controlled args. The API/indexer must pin `issuer_lock_hash` to the
/// deployment-time issuer hash and reject any ticket Cell whose args disagree.
/// Without that application-level check, a third party can mint a Cell with the
/// correct type code hash and their own issuer hash.
#[test]
fn script_accepts_mint_with_self_declared_issuer() {
    let mut fixture = Fixture::new();

    let attacker_lock = fixture.build_lock(vec![0x03u8]);
    let attacker_hash = script_hash(&attacker_lock);

    let attacker_cell = create_funded_cell(&mut fixture.ctx, &attacker_lock, INPUT_CAPACITY);
    let input = input_from(attacker_cell);

    let type_id = ticket_type_id(&input, 0);
    let args = ticket_args(&type_id, &fixture.attendee_hash, &attacker_hash);
    let type_script = fixture.ticket_script(&args);

    let ticket = ticket_output(&fixture.attendee_lock, &type_script, TICKET_CAPACITY);
    let change = plain_output(&attacker_lock, INPUT_CAPACITY - TICKET_CAPACITY);
    let tx = build_tx(
        &mut fixture.ctx,
        vec![input],
        vec![ticket, change],
        vec![ticket_data(), Bytes::new()],
    );

    assert!(
        fixture.ctx.verify_tx(&tx, MAX_CYCLES).is_ok(),
        "the script only checks the self-declared issuer; app-level pinning is required"
    );
}

// ---------------------------------------------------------------------------
// Recipient binding and args
// ---------------------------------------------------------------------------

#[test]
fn mint_with_wrong_recipient_is_rejected() {
    let mut fixture = Fixture::new();

    let issuer_cell = create_funded_cell(&mut fixture.ctx, &fixture.issuer_lock, INPUT_CAPACITY);
    let input = input_from(issuer_cell);

    let type_id = ticket_type_id(&input, 0);
    let args = ticket_args(&type_id, &[0x99; 32], &fixture.issuer_hash);
    let type_script = fixture.ticket_script(&args);

    // Output is locked to the attendee, but args commit to a different lock.
    let ticket = ticket_output(&fixture.attendee_lock, &type_script, TICKET_CAPACITY);
    let change = plain_output(&fixture.issuer_lock, INPUT_CAPACITY - TICKET_CAPACITY);
    let tx = build_tx(
        &mut fixture.ctx,
        vec![input],
        vec![ticket, change],
        vec![ticket_data(), Bytes::new()],
    );

    assert!(
        fixture.ctx.verify_tx(&tx, MAX_CYCLES).is_err(),
        "ticket output lock must match the committed recipient hash"
    );
}

#[test]
fn mint_with_invalid_type_id_is_rejected() {
    let mut fixture = Fixture::new();

    let issuer_cell = create_funded_cell(&mut fixture.ctx, &fixture.issuer_lock, INPUT_CAPACITY);
    let input = input_from(issuer_cell);

    // Deliberately not the canonical derivation for this input/output index.
    let args = ticket_args(&[0xAA; 32], &fixture.attendee_hash, &fixture.issuer_hash);
    let type_script = fixture.ticket_script(&args);

    let ticket = ticket_output(&fixture.attendee_lock, &type_script, TICKET_CAPACITY);
    let change = plain_output(&fixture.issuer_lock, INPUT_CAPACITY - TICKET_CAPACITY);
    let tx = build_tx(
        &mut fixture.ctx,
        vec![input],
        vec![ticket, change],
        vec![ticket_data(), Bytes::new()],
    );

    assert!(
        fixture.ctx.verify_tx(&tx, MAX_CYCLES).is_err(),
        "non-canonical type id must be rejected"
    );
}

#[test]
fn mint_with_malformed_args_is_rejected() {
    let mut fixture = Fixture::new();

    let issuer_cell = create_funded_cell(&mut fixture.ctx, &fixture.issuer_lock, INPUT_CAPACITY);
    let input = input_from(issuer_cell);

    let full_args = ticket_args(&[0xAA; 32], &fixture.attendee_hash, &fixture.issuer_hash);
    let malformed_args = &full_args[..ARGS_LEN - 1];
    let type_script = fixture.ticket_script(malformed_args);

    let ticket = ticket_output(&fixture.attendee_lock, &type_script, TICKET_CAPACITY);
    let change = plain_output(&fixture.issuer_lock, INPUT_CAPACITY - TICKET_CAPACITY);
    let tx = build_tx(
        &mut fixture.ctx,
        vec![input],
        vec![ticket, change],
        vec![ticket_data(), Bytes::new()],
    );

    assert!(
        fixture.ctx.verify_tx(&tx, MAX_CYCLES).is_err(),
        "args must be exactly 96 bytes"
    );
}

#[test]
fn mint_with_duplicate_ticket_outputs_is_rejected() {
    let mut fixture = Fixture::new();

    let issuer_cell = create_funded_cell(&mut fixture.ctx, &fixture.issuer_lock, INPUT_CAPACITY);
    let input = input_from(issuer_cell);

    let type_id = ticket_type_id(&input, 0);
    let args = ticket_args(&type_id, &fixture.attendee_hash, &fixture.issuer_hash);
    let type_script = fixture.ticket_script(&args);

    let ticket_a = ticket_output(&fixture.attendee_lock, &type_script, TICKET_CAPACITY);
    let ticket_b = ticket_output(&fixture.attendee_lock, &type_script, TICKET_CAPACITY);
    let change = plain_output(&fixture.issuer_lock, INPUT_CAPACITY - (2 * TICKET_CAPACITY));

    let tx = build_tx(
        &mut fixture.ctx,
        vec![input],
        vec![ticket_a, ticket_b, change],
        vec![ticket_data(), ticket_data(), Bytes::new()],
    );

    assert!(
        fixture.ctx.verify_tx(&tx, MAX_CYCLES).is_err(),
        "a mint must produce exactly one ticket output"
    );
}

// ---------------------------------------------------------------------------
// Non-transferability / option A lifecycle
// ---------------------------------------------------------------------------

fn existing_ticket(
    fixture: &mut Fixture,
    args: &[u8],
) -> ckb_testtool::ckb_types::packed::OutPoint {
    let type_script = fixture.ticket_script(args);
    fixture.ctx.create_cell(
        ticket_output(&fixture.attendee_lock, &type_script, TICKET_CAPACITY),
        ticket_data(),
    )
}

#[test]
fn transfer_of_an_existing_ticket_is_rejected() {
    let mut fixture = Fixture::new();

    let args = ticket_args(&[0xAA; 32], &fixture.attendee_hash, &fixture.issuer_hash);
    let ticket_cell = existing_ticket(&mut fixture, &args);
    let input = input_from(ticket_cell);

    // Even a "transfer" to a new owner must be rejected by the type script.
    let recipient = plain_output(&fixture.issuer_lock, TICKET_CAPACITY);
    let tx = build_tx(
        &mut fixture.ctx,
        vec![input],
        vec![recipient],
        vec![Bytes::new()],
    );

    assert!(
        fixture.ctx.verify_tx(&tx, MAX_CYCLES).is_err(),
        "any spend of an existing ticket must be rejected"
    );
}

#[test]
fn on_chain_cancellation_or_burn_is_rejected() {
    let mut fixture = Fixture::new();

    let args = ticket_args(&[0xAA; 32], &fixture.attendee_hash, &fixture.issuer_hash);
    let ticket_cell = existing_ticket(&mut fixture, &args);
    let input = input_from(ticket_cell);

    // Option A: cancellation is off-chain. A burn (input, no ticket output) is
    // still a spend of the ticket Cell and must be rejected.
    let change = plain_output(&fixture.attendee_lock, TICKET_CAPACITY);
    let tx = build_tx(
        &mut fixture.ctx,
        vec![input],
        vec![change],
        vec![Bytes::new()],
    );

    assert!(
        fixture.ctx.verify_tx(&tx, MAX_CYCLES).is_err(),
        "on-chain cancellation/burn is not part of option A"
    );
}

#[test]
fn spend_with_malformed_args_is_still_rejected() {
    let mut fixture = Fixture::new();

    let full_args = ticket_args(&[0xAA; 32], &fixture.attendee_hash, &fixture.issuer_hash);
    let malformed_args = &full_args[..ARGS_LEN - 1];
    let ticket_cell = existing_ticket(&mut fixture, malformed_args);
    let input = input_from(ticket_cell);

    // The group-input rejection happens before args parsing, so malformed args
    // cannot be used to bypass non-transferability.
    let output = plain_output(&fixture.attendee_lock, TICKET_CAPACITY);
    let tx = build_tx(
        &mut fixture.ctx,
        vec![input],
        vec![output],
        vec![Bytes::new()],
    );

    assert!(
        fixture.ctx.verify_tx(&tx, MAX_CYCLES).is_err(),
        "a spend with malformed args must still be rejected"
    );
}

#[test]
fn control_spend_without_ticket_type_passes() {
    let mut fixture = Fixture::new();

    // Same lock/capacity/data shape as an existing ticket, but no ticket type
    // script. This proves the spend transaction is otherwise valid and that the
    // rejection above comes from the ticket type script itself.
    let cell = fixture.ctx.create_cell(
        plain_output(&fixture.attendee_lock, TICKET_CAPACITY),
        ticket_data(),
    );
    let input = input_from(cell);
    let output = plain_output(&fixture.issuer_lock, TICKET_CAPACITY);
    let tx = build_tx(
        &mut fixture.ctx,
        vec![input],
        vec![output],
        vec![ticket_data()],
    );

    fixture
        .ctx
        .verify_tx(&tx, MAX_CYCLES)
        .expect("control spend without the ticket type must pass");
}
