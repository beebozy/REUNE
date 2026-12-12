//! Reune ticket type script (MVP, ADR-0010 option A).
//!
//! Rules enforced here:
//!
//! 1. Any spend of a cell in this type-script group is rejected. That makes the
//!    ticket non-transferable and deliberately rules out on-chain transfer,
//!    burn, cancellation, and check-in. Those lifecycle states are off-chain
//!    (see `docs/adr/0010-ticket-lifecycle-lock.md`).
//! 2. A mint must create exactly one cell in this group.
//! 3. The mint must carry a canonical CKB Type ID in the first 32 bytes of the
//!    script args.
//! 4. The ticket output must be locked to the lock hash committed in args.
//! 5. The mint must consume at least one input locked to the issuer lock hash
//!    committed in args. The issuer lock itself is responsible for requiring a
//!    signature; this script only checks the committed lock hash.
//!
//! The script deliberately does **not** parse or validate the 121-byte data
//! payload. Data is validated against the backend issuance record. The script
//! also does not know the canonical Reune issuer hash: the API/indexer must
//! pin `issuer_lock_hash` in the ticket args to the issuer lock hash recorded
//! at deployment. Without that application-level check, a third party could
//! mint tickets whose `issuer_lock_hash` points at their own lock.

#![no_std]
#![no_main]

use ckb_std::{
    ckb_constants::Source,
    default_alloc, entry,
    error::SysError,
    high_level::{load_cell_lock_hash, load_script},
    type_id::validate_type_id,
};

entry!(program_entry);
default_alloc!(16384, 1258306, 64);

/// `type_id(32) || recipient_lock_hash(32) || issuer_lock_hash(32)`.
const ARGS_LEN: usize = 96;
const TYPE_ID_OFFSET: usize = 0;
const TYPE_ID_LEN: usize = 32;
const RECIPIENT_OFFSET: usize = 32;
const ISSUER_OFFSET: usize = 64;

// Non-zero exit codes. Tests assert on rejection, not on the exact code, but
// stable codes make failed devnet transactions diagnosable.
const E_SYSCALL: i8 = 1;
const E_INVALID_ARGS: i8 = 2;
const E_NOT_TRANSFERABLE: i8 = 3;
const E_NO_TICKET_OUTPUT: i8 = 4;
const E_DUPLICATE_TICKET_OUTPUT: i8 = 5;
const E_INVALID_TYPE_ID: i8 = 6;
const E_WRONG_RECIPIENT: i8 = 7;
const E_UNAUTHORIZED_ISSUER: i8 = 8;

pub fn program_entry() -> i8 {
    match verify() {
        Ok(()) => 0,
        Err(code) => code,
    }
}

fn verify() -> Result<(), i8> {
    // Check this before parsing args. A cell in the group input set is an
    // existing ticket being spent; option A rejects every such transition
    // regardless of the args it carries.
    if has_group_input()? {
        return Err(E_NOT_TRANSFERABLE);
    }

    let script = load_script().map_err(|_| E_SYSCALL)?;
    let args_data = script.args().raw_data();
    let args: &[u8] = args_data.as_ref();
    if args.len() != ARGS_LEN {
        return Err(E_INVALID_ARGS);
    }

    let type_id = &args[TYPE_ID_OFFSET..TYPE_ID_OFFSET + TYPE_ID_LEN];
    let recipient_lock_hash = &args[RECIPIENT_OFFSET..RECIPIENT_OFFSET + 32];
    let issuer_lock_hash = &args[ISSUER_OFFSET..ISSUER_OFFSET + 32];

    // Mint path: exactly one ticket output.
    let output_lock_hash = single_group_output_lock()?;

    // Canonical Type ID: blake2b(first input || ticket output index as u64 LE).
    validate_type_id(type_id).map_err(|_| E_INVALID_TYPE_ID)?;

    // The ticket Cell must be owned by the committed recipient lock.
    if output_lock_hash.as_slice() != recipient_lock_hash {
        return Err(E_WRONG_RECIPIENT);
    }

    // The mint must consume an input locked to the committed issuer lock.
    // A real signature-requiring issuer lock authorizes the whole transaction.
    if !has_input_with_lock(issuer_lock_hash)? {
        return Err(E_UNAUTHORIZED_ISSUER);
    }

    Ok(())
}

/// Returns true if the current type-script group contains any input.
fn has_group_input() -> Result<bool, i8> {
    match load_cell_lock_hash(0, Source::GroupInput) {
        Ok(_) => Ok(true),
        Err(SysError::IndexOutOfBound) => Ok(false),
        Err(_) => Err(E_SYSCALL),
    }
}

/// Returns the lock hash of the single output in this group, rejecting zero or
/// multiple outputs.
fn single_group_output_lock() -> Result<[u8; 32], i8> {
    let first = match load_cell_lock_hash(0, Source::GroupOutput) {
        Ok(hash) => hash,
        Err(SysError::IndexOutOfBound) => return Err(E_NO_TICKET_OUTPUT),
        Err(_) => return Err(E_SYSCALL),
    };

    match load_cell_lock_hash(1, Source::GroupOutput) {
        Ok(_) => Err(E_DUPLICATE_TICKET_OUTPUT),
        Err(SysError::IndexOutOfBound) => Ok(first),
        Err(_) => Err(E_SYSCALL),
    }
}

/// Returns true if any transaction input is locked to `expected`.
fn has_input_with_lock(expected: &[u8]) -> Result<bool, i8> {
    let mut index = 0usize;
    loop {
        match load_cell_lock_hash(index, Source::Input) {
            Ok(hash) => {
                if hash.as_slice() == expected {
                    return Ok(true);
                }
                index += 1;
            }
            Err(SysError::IndexOutOfBound) => return Ok(false),
            Err(_) => return Err(E_SYSCALL),
        }
    }
}
