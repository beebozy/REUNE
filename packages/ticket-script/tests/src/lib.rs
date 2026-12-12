//! Shared helpers for the CKB-VM integration tests.
//!
//! These tests execute the RISC-V contract binary through `ckb-testtool`, so
//! they exercise the real CKB syscalls and script-group semantics rather than a
//! native reimplementation of the rules.

use ckb_testtool::ckb_types::{
    bytes::Bytes,
    core::{ScriptHashType, TransactionBuilder, TransactionView},
    packed::{Byte32, CellInput, CellOutput, OutPoint, Script},
    prelude::*,
};
use ckb_testtool::context::Context;

/// Maximum cycles allowed for one transaction verification.
pub const MAX_CYCLES: u64 = 10_000_000;

/// Shannons per CKB. CKB occupies one byte of the cell structure per CKB.
pub const CKB: u64 = 100_000_000;

/// Occupied capacity of the ticket cell computed from the real lock shape and
/// the 96-byte type arguments. See `ticket_capacity_breakdown` in the tests.
///
/// The observed JoyID lock args are 22 bytes (2-byte algorithm id + 20-byte
/// public-key hash), so the lock is 55 bytes, not 53. The total is
/// 8 + 121 + 55 + 129 = 313 CKB.
pub const TICKET_CAPACITY_CKB: u64 = 313;
pub const TICKET_CAPACITY: u64 = TICKET_CAPACITY_CKB * CKB;

/// A deliberately generous issuer input for tests. Only the ticket output
/// capacity matters for the script rules.
pub const INPUT_CAPACITY: u64 = 1_000 * CKB;

pub const TICKET_DATA_LEN: usize = 121;
pub const ARGS_LEN: usize = 96;

/// The live JoyID lock observed for the attendee wallet on CKB testnet.
/// Only the shape (code hash + hash type + 20-byte args) affects capacity.
pub const JOYID_CODE_HASH_HEX: &str =
    "0xd23761b364210735c19c60561d213fb3beae2fd6172743719eff6920e020baac";
pub const JOYID_ARGS_HEX: &str = "0x0001bcf4cf9e96da0ae092074fe6d537bd72b55a3a77";

pub fn hex_to_bytes(input: &str) -> Vec<u8> {
    let input = input.strip_prefix("0x").unwrap_or(input);
    assert!(
        input.len().is_multiple_of(2),
        "hex input must have an even length"
    );
    (0..input.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&input[i..i + 2], 16).expect("valid hex"))
        .collect()
}

pub fn byte32_from_hex(input: &str) -> Byte32 {
    let bytes = hex_to_bytes(input);
    assert_eq!(bytes.len(), 32, "expected a 32-byte hash");
    let array: [u8; 32] = bytes.try_into().expect("32 bytes");
    array.pack()
}

pub fn script_hash(script: &Script) -> [u8; 32] {
    script
        .calc_script_hash()
        .as_slice()
        .try_into()
        .expect("script hash is 32 bytes")
}

/// Build the real attendee JoyID lock script. The contract does not require a
/// JoyID lock; this shape is used for the capacity calculation.
pub fn joyid_lock() -> Script {
    Script::new_builder()
        .code_hash(byte32_from_hex(JOYID_CODE_HASH_HEX))
        .hash_type(ScriptHashType::Type)
        .args(Bytes::from(hex_to_bytes(JOYID_ARGS_HEX)))
        .build()
}

/// Minimal fixed-size ticket data payload (121 bytes, Molecule-compatible for
/// fixed-size fields).
///
/// ```text
/// version          u8          1
/// event_id         [u8; 32]   32
/// ticket_type_id   [u8; 16]   16
/// ticket_uid       [u8; 32]   32
/// issued_at        u64 LE      8
/// metadata_hash    [u8; 32]   32
/// total                       121
/// ```
pub fn ticket_data() -> Bytes {
    let mut data = Vec::with_capacity(TICKET_DATA_LEN);
    data.push(1);
    data.extend_from_slice(&[0x11; 32]);
    data.extend_from_slice(&[0x22; 16]);
    data.extend_from_slice(&[0x33; 32]);
    data.extend_from_slice(&1_700_000_000u64.to_le_bytes());
    data.extend_from_slice(&[0x44; 32]);
    assert_eq!(data.len(), TICKET_DATA_LEN);
    Bytes::from(data)
}

/// Canonical CKB Type ID: blake2b(first input || output index as u64 LE).
pub fn ticket_type_id(first_input: &CellInput, output_index: usize) -> [u8; 32] {
    let mut hasher = ckb_testtool::ckb_hash::new_blake2b();
    hasher.update(first_input.as_slice());
    hasher.update(&(output_index as u64).to_le_bytes());
    let mut type_id = [0u8; 32];
    hasher.finalize(&mut type_id);
    type_id
}

pub fn ticket_args(
    type_id: &[u8],
    recipient_lock_hash: &[u8; 32],
    issuer_lock_hash: &[u8; 32],
) -> Vec<u8> {
    assert_eq!(type_id.len(), 32, "type id must be 32 bytes");
    let mut args = Vec::with_capacity(ARGS_LEN);
    args.extend_from_slice(type_id);
    args.extend_from_slice(recipient_lock_hash);
    args.extend_from_slice(issuer_lock_hash);
    args
}

pub fn ticket_output(lock: &Script, type_script: &Script, capacity: u64) -> CellOutput {
    CellOutput::new_builder()
        .capacity(capacity)
        .lock(lock.clone())
        .type_(Some(type_script.clone()).pack())
        .build()
}

pub fn plain_output(lock: &Script, capacity: u64) -> CellOutput {
    CellOutput::new_builder()
        .capacity(capacity)
        .lock(lock.clone())
        .build()
}

pub fn create_funded_cell(ctx: &mut Context, lock: &Script, capacity: u64) -> OutPoint {
    ctx.create_cell(plain_output(lock, capacity), Bytes::new())
}

pub fn input_from(out_point: OutPoint) -> CellInput {
    CellInput::new_builder().previous_output(out_point).build()
}

pub fn build_tx(
    ctx: &mut Context,
    inputs: Vec<CellInput>,
    outputs: Vec<CellOutput>,
    outputs_data: Vec<Bytes>,
) -> TransactionView {
    let packed_outputs_data: Vec<ckb_testtool::ckb_types::packed::Bytes> =
        outputs_data.into_iter().map(Into::into).collect();
    let tx = TransactionBuilder::default()
        .inputs(inputs)
        .outputs(outputs)
        .outputs_data(packed_outputs_data)
        .build();
    ctx.complete_tx(tx)
}

/// Test fixture with the deployed contract and distinct issuer/attendee locks.
pub struct Fixture {
    pub ctx: Context,
    pub ticket_out_point: OutPoint,
    pub always_success_out_point: OutPoint,
    pub issuer_lock: Script,
    pub attendee_lock: Script,
    pub issuer_hash: [u8; 32],
    pub attendee_hash: [u8; 32],
}

impl Default for Fixture {
    fn default() -> Self {
        Self::new()
    }
}

impl Fixture {
    pub fn new() -> Self {
        let mut ctx = Context::new_with_deterministic_rng();
        // Make the contract search path independent of the process CWD.
        ctx.add_contract_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/../build/release"));

        let ticket_out_point = ctx.deploy_cell_by_name("ticket-script");
        let always_success_out_point =
            ctx.deploy_cell((*ckb_testtool::builtin::ALWAYS_SUCCESS).clone());

        // Distinct args give distinct lock hashes while both locks accept any
        // spend. The type script, not the lock, is what these tests exercise.
        let issuer_lock = ctx
            .build_script(&always_success_out_point, Bytes::from(vec![0x01u8]))
            .expect("issuer lock");
        let attendee_lock = ctx
            .build_script(&always_success_out_point, Bytes::from(vec![0x02u8]))
            .expect("attendee lock");

        let issuer_hash = script_hash(&issuer_lock);
        let attendee_hash = script_hash(&attendee_lock);

        Self {
            ctx,
            ticket_out_point,
            always_success_out_point,
            issuer_lock,
            attendee_lock,
            issuer_hash,
            attendee_hash,
        }
    }

    /// Build an always-success lock with the supplied args. The tests use this
    /// to create distinct issuer/attendee/attacker lock hashes.
    pub fn build_lock(&mut self, args: Vec<u8>) -> Script {
        self.ctx
            .build_script(&self.always_success_out_point, Bytes::from(args))
            .expect("lock script")
    }

    pub fn ticket_script(&mut self, args: &[u8]) -> Script {
        self.ctx
            .build_script(&self.ticket_out_point, Bytes::from(args.to_vec()))
            .expect("ticket type script")
    }
}

/// Build a valid mint transaction and return it. Callers may then tamper with
/// one rule to assert rejection.
pub fn valid_mint(fixture: &mut Fixture) -> TransactionView {
    let issuer_cell = create_funded_cell(&mut fixture.ctx, &fixture.issuer_lock, INPUT_CAPACITY);
    let input = input_from(issuer_cell);

    let type_id = ticket_type_id(&input, 0);
    let args = ticket_args(&type_id, &fixture.attendee_hash, &fixture.issuer_hash);
    let type_script = fixture.ticket_script(&args);

    let ticket = ticket_output(&fixture.attendee_lock, &type_script, TICKET_CAPACITY);
    let change = plain_output(&fixture.issuer_lock, INPUT_CAPACITY - TICKET_CAPACITY);

    build_tx(
        &mut fixture.ctx,
        vec![input],
        vec![ticket, change],
        vec![ticket_data(), Bytes::new()],
    )
}
