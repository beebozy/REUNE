import { ccc } from "@ckb-ccc/ccc";
import { config } from "./config";

/** Testnet CKB client. The JoyID signer derives its network (and popup origin) from it. */
export function createCkbClient(): ccc.Client {
  return new ccc.ClientPublicTestnet();
}

/**
 * Create the official CCC JoyID CKB signer.
 *
 * This is the popup path: `connect()` and `signOnlyTransaction()` both open the
 * JoyID testnet app. It reuses the same CCC witness-signing path validated with
 * a private-key signer in the Phase-0 harness.
 */
export function createJoyIdSigner(client: ccc.Client): ccc.Signer {
  const icon = "https://testnet.joyid.dev/favicon.ico";
  return new ccc.JoyId.CkbSigner(
    client,
    "JoyID",
    icon,
    config.joyIdAppUrl || undefined,
  );
}
