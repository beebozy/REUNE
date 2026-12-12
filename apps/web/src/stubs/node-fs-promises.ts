// Browser stub for the Node-only branch of fiber-lsp-sdk's WASM loader.
// The SDK imports `node:fs/promises` only when `import.meta.url` uses the
// `file:` protocol. In a Vite browser build this branch is never executed, but
// static bundlers still try to resolve the import. This module keeps them happy.
export async function readFile(): Promise<Uint8Array> {
  throw new Error("node:fs/promises is not available in the browser");
}
