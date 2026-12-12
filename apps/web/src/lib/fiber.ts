import { fiberlsp } from "fiber-lsp-sdk";
import type {
  ChainProvider,
  ConfirmationRequest,
  Storage,
} from "fiber-lsp-sdk";

/**
 * Assemble the LSP SDK manager. State (tenant identity, openings, payments) is
 * persisted by `storage`, so a reload can resume an interrupted opening.
 */
export function createFiberLsp(options: {
  storage: Storage;
  chain: ChainProvider;
  onConfirm: (request: ConfirmationRequest) => boolean | Promise<boolean>;
}): fiberlsp {
  return new fiberlsp({
    storage: options.storage,
    chain: options.chain,
    onConfirm: options.onConfirm,
    pollIntervalMs: 1500,
  });
}
