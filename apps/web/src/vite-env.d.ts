/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_LSP_NODE_PUBKEY?: string;
  readonly VITE_API_BASE_URL?: string;
  readonly VITE_CKB_RPC_URL?: string;
  readonly VITE_CHANNEL_CKB?: string;
  readonly VITE_LSP_REMOTE_FUNDING_CKB?: string;
  readonly VITE_JOYID_APP_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
