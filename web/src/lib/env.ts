/**
 * Public, browser-visible config (VITE_* only, §12). Data links always point at mainnet, because Verum
 * indexes QIE mainnet. The registry follows the same rule as the worker and API (owner decision
 * 21 Nov): VITE_REGISTRY_NETWORK, default mainnet once deployed (Day 9), else testnet.
 */
import { NETWORKS, QIE_MAINNET_EXPLORER, REGISTRY_DEPLOYMENTS, resolveRegistry, type QieNetwork } from '@verum/shared';

export const API_URL = (import.meta.env.VITE_API_URL || 'http://localhost:8787').replace(/\/+$/, '');

export const EXPLORER_URL = QIE_MAINNET_EXPLORER.url;
export const EXPLORER_API_V1 = QIE_MAINNET_EXPLORER.apiV1;
export const EXPLORER_API_V2 = QIE_MAINNET_EXPLORER.apiV2;

export const REPO_URL = 'https://github.com/valeriusxix/Verum';

export interface RegistryInfo {
  address: `0x${string}`;
  network: QieNetwork;
  chainId: number;
  explorer: string;
}

const envNetwork = import.meta.env.VITE_REGISTRY_NETWORK?.trim();
const registryNetwork: QieNetwork =
  envNetwork === 'mainnet' || envNetwork === 'testnet' ? envNetwork : REGISTRY_DEPLOYMENTS.mainnet ? 'mainnet' : 'testnet';
const resolved = resolveRegistry(registryNetwork, import.meta.env.VITE_REGISTRY_ADDRESS?.trim());

export const REGISTRY: RegistryInfo | null = resolved
  ? {
      address: resolved.address,
      network: resolved.network,
      chainId: NETWORKS[resolved.network].chain.id,
      explorer: NETWORKS[resolved.network].explorer.url,
    }
  : null;

export const explorerAddress = (address: string, base = EXPLORER_URL) => `${base}/address/${address}`;
export const explorerTx = (hash: string, base = EXPLORER_URL) => `${base}/tx/${hash}`;

export const badgeUrl = (slug: string, metric?: string) =>
  `${API_URL}/badge/${slug}.svg${metric && metric !== 'organic_wau' ? `?metric=${metric}` : ''}`;
export const projectUrl = (slug: string) => `${window.location.origin}/p/${slug}`;
export const badgeMarkdown = (slug: string) => `[![Verum WAU](${badgeUrl(slug)})](${projectUrl(slug)})`;
