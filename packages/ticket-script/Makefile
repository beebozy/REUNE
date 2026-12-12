# Build the RISC-V contract and run the CKB-VM integration tests.
#
# Usage:
#   make test          # build contract, then run tests
#   make build         # build contract only
#   make prepare       # install the RISC-V target
#   make clean

ROOT := $(dir $(abspath $(lastword $(MAKEFILE_LIST))))
TARGET_DIR := $(ROOT)build/target
CONTRACT_TARGET := riscv64imac-unknown-none-elf
RUSTFLAGS := -C target-feature=+zba,+zbb,+zbc,+zbs -C passes=lower-atomic
CONTRACT_BIN := ticket-script
# ckb-std's default `libc` feature compiles a small C shim for the RISC-V
# target. Use LLVM's cross-capable clang instead of requiring a RISC-V GCC.
TARGET_CC ?= clang
TARGET_AR ?= llvm-ar
OBJCOPY ?= llvm-objcopy

.PHONY: all build test prepare clean

all: test

build:
	cd $(ROOT)contract && \
		RUSTFLAGS="$(RUSTFLAGS)" \
		TARGET_CC="$(TARGET_CC)" \
		TARGET_AR="$(TARGET_AR)" \
		CARGO_TARGET_DIR=$(TARGET_DIR) \
		cargo build --target=$(CONTRACT_TARGET) --release
	mkdir -p $(ROOT)build/release
	cp $(TARGET_DIR)/$(CONTRACT_TARGET)/release/$(CONTRACT_BIN) $(ROOT)build/release/$(CONTRACT_BIN)
	cp $(ROOT)build/release/$(CONTRACT_BIN) $(ROOT)build/release/$(CONTRACT_BIN).debug
	$(OBJCOPY) --strip-debug --strip-all $(ROOT)build/release/$(CONTRACT_BIN)

test: build
	CARGO_TARGET_DIR=$(TARGET_DIR) \
		cargo test --manifest-path $(ROOT)Cargo.toml -p ticket-script-tests -- --nocapture

prepare:
	rustup target add $(CONTRACT_TARGET)

clean:
	rm -rf $(ROOT)build
