import type {
  RegisterLspTenantParams,
  RegisterLspTenantResult,
} from "fiber-lsp-sdk";

/**
 * Tenant registration forwards the SDK-built proof to the Reune API, which holds
 * the LSP operator token. The browser never sees that token.
 */
export function createRegistration(registerUrl: string) {
  return {
    async register(
      params: RegisterLspTenantParams,
    ): Promise<RegisterLspTenantResult> {
      const response = await fetch(registerUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(params),
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => "");
        throw new Error(
          `Tenant registration failed: HTTP ${response.status}${
            detail ? ` — ${detail}` : ""
          }`,
        );
      }
      return (await response.json()) as RegisterLspTenantResult;
    },
  };
}
