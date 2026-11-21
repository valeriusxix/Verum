/**
 * Public, browser-visible config (VITE_* only, §12). Data links always point at mainnet, because Verum
 * indexes QIE mainnet. The registry shows its mainnet address once deployed (Day 9), else testnet.
 */
import { QIE_MAINNET_EXPLORER, QIE_TESTNET_EXPLORER, REGISTRY_DEPLOYMENTS } from '@verum/shared';

export const API_URL = (import.meta.env.VITE_API_URL || 'http://localhost:8787').replace(/\/+$/, '');

export const EXPLORER_URL = QIE_MAINNET_EXPLORER.url;
export const EXPLORER_API_V1 = QIE_MAINNET_EXPLORER.apiV1;
export const EXPLORER_API_V2 = QIE_MAINNET_EXPLORER.apiV2;

export const REPO_URL = 'https://github.com/valeriusxix/Verum';

export interface RegistryInfo {
  address: string;
  network: 'mainnet' | 'testnet';
  explorer: string;
}

const envRegistry = import.meta.env.VITE_REGISTRY_ADDRESS?.trim();
const testnet = REGISTRY_DEPLOYMENTS.testnet;
const mainnet = REGISTRY_DEPLOYMENTS.mainnet;

export const REGISTRY: RegistryInfo | null = mainnet
  ? { address: mainnet.address, network: 'mainnet', explorer: QIE_MAINNET_EXPLORER.url }
  : envRegistry && envRegistry.toLowerCase() !== testnet?.address.toLowerCase()
    ? { address: envRegistry, network: 'mainnet', explorer: QIE_MAINNET_EXPLORER.url }
    : testnet
      ? { address: testnet.address, network: 'testnet', explorer: QIE_TESTNET_EXPLORER.url }
      : null;

export const explorerAddress = (address: string, base = EXPLORER_URL) => `${base}/address/${address}`;
export const explorerTx = (hash: string, base = EXPLORER_URL) => `${base}/tx/${hash}`;

export const badgeUrl = (slug: string, metric?: string) =>
  `${API_URL}/badge/${slug}.svg${metric && metric !== 'organic_wau' ? `?metric=${metric}` : ''}`;
export const projectUrl = (slug: string) => `${window.location.origin}/p/${slug}`;
export const badgeMarkdown = (slug: string) => `[![Verum WAU](${badgeUrl(slug)})](${projectUrl(slug)})`;
