/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_URL?: string;
  readonly VITE_REGISTRY_ADDRESS?: string;
  /** mainnet | testnet; default mainnet once the registry is deployed there (Day 9). */
  readonly VITE_REGISTRY_NETWORK?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
