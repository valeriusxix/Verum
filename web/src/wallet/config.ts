/**
 * wagmi v2 config (§7.2) and the QIE Wallet rules (§4.6, packages/shared/wallet.ts).
 *
 * Loaded only by /register, /claim, the Watch button and the ownership-proof signer, never in the
 * initial bundle (§7.1 budget).
 *
 *  - Chains: `qie` (1990, rpc1–5 via `fallback()`) and `qieTestnet` (1983). Until the Day 9 mainnet
 *    deploy the registry lives on testnet (owner decision 21 Nov).
 *  - Connectors: EIP-6963 discovery is on, so QIE Wallet appears by its rdns `me.qiewallet`. If
 *    it announces nothing, the legacy `window.qie` global is used. A plain `window.ethereum` is
 *    offered as "Browser wallet" only when no EIP-6963 wallet exists. Nothing is ever identified by
 *    `isMetaMask`.
 *  - Disconnect: wagmi's injected connector treats `accountsChanged([])` as a disconnect.
 *  - Chain switch: done on the raw provider so error 4902 (testnet toggle off) surfaces as is,
 *    instead of wagmi falling through to `wallet_addEthereumChain`.
 */
import {
  NETWORKS,
  QIE_TESTNET_TOGGLE_HINT,
  QIE_WALLET_GLOBAL,
  QIE_WALLET_NAME,
  QIE_WALLET_RDNS,
  WALLET_ERROR_UNRECOGNIZED_CHAIN,
  WALLET_ERROR_USER_REJECTED,
  qie,
  qieTestnet,
} from '@verum/shared';
import { BaseError, ContractFunctionRevertedError, UserRejectedRequestError, type EIP1193Provider } from 'viem';
import { createConfig, fallback, http, type Connector } from 'wagmi';
import { switchChain } from 'wagmi/actions';
import { injected } from 'wagmi/connectors';

type WindowWithWallets = Window & { qie?: EIP1193Provider; ethereum?: EIP1193Provider };

const LEGACY_QIE_ID = 'qie-legacy';
const BROWSER_WALLET_ID = 'browser-wallet';

const transports = (net: 'mainnet' | 'testnet') => fallback(NETWORKS[net].readRpcUrls.map((u) => http(u, { timeout: 8_000, retryCount: 1 })));

export const wagmiConfig = createConfig({
  chains: [qie, qieTestnet],
  multiInjectedProviderDiscovery: true,
  connectors: [
    injected({
      target: { id: LEGACY_QIE_ID, name: QIE_WALLET_NAME, provider: (w) => (w as WindowWithWallets | undefined)?.[QIE_WALLET_GLOBAL as 'qie'] },
    }),
    injected({
      target: { id: BROWSER_WALLET_ID, name: 'Browser wallet', provider: (w) => (w as WindowWithWallets | undefined)?.ethereum },
    }),
  ],
  transports: { [qie.id]: transports('mainnet'), [qieTestnet.id]: transports('testnet') },
});

declare module 'wagmi' {
  interface Register {
    config: typeof wagmiConfig;
  }
}

export const isQieWallet = (c: Connector) => c.id === QIE_WALLET_RDNS || c.id === LEGACY_QIE_ID;

/**
 * Connect options in display order: QIE Wallet first (EIP-6963, else legacy global), then other
 * EIP-6963 wallets, then the generic browser wallet only if nothing announced itself.
 */
export const orderConnectors = (all: readonly Connector[]): Connector[] => {
  const w = typeof window === 'undefined' ? undefined : (window as WindowWithWallets);
  const announced = all.filter((c) => c.id !== LEGACY_QIE_ID && c.id !== BROWSER_WALLET_ID);
  const qie6963 = announced.find((c) => c.id === QIE_WALLET_RDNS);
  const legacy = !qie6963 && w?.qie ? all.find((c) => c.id === LEGACY_QIE_ID) : undefined;
  const browser = announced.length === 0 && !w?.qie && w?.ethereum ? all.find((c) => c.id === BROWSER_WALLET_ID) : undefined;
  return [qie6963 ?? legacy, ...announced.filter((c) => c !== qie6963), browser].filter((c): c is Connector => Boolean(c));
};

const errorCode = (e: unknown): number | undefined => {
  let cur: unknown = e;
  for (let i = 0; i < 6 && cur && typeof cur === 'object'; i++) {
    const code = (cur as { code?: unknown }).code;
    if (typeof code === 'number') return code;
    cur = (cur as { cause?: unknown }).cause;
  }
  return undefined;
};

export class WalletHintError extends Error {}

/** Switches the connected wallet to `chainId`. 4902 becomes the testnet-toggle hint. */
export const ensureChain = async (connector: Connector, chainId: number) => {
  const provider = (await connector.getProvider()) as EIP1193Provider;
  const current = Number(await provider.request({ method: 'eth_chainId' }));
  if (current !== chainId) {
    try {
      await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: `0x${chainId.toString(16)}` }] });
    } catch (e) {
      const code = errorCode(e);
      if (code === WALLET_ERROR_UNRECOGNIZED_CHAIN) {
        throw new WalletHintError(
          chainId === qieTestnet.id ? `Your wallet doesn't have QIE Testnet enabled. ${QIE_TESTNET_TOGGLE_HINT}` : 'Your wallet does not know the QIE network.',
        );
      }
      throw e;
    }
  }
  // Sync wagmi's view of the chain (a no-op request if the wallet is already there).
  await switchChain(wagmiConfig, { chainId: chainId as typeof qie.id | typeof qieTestnet.id, connector });
};

/** One line for the user. Contract reverts show their custom error name (SlugTaken, BadSlug, …). */
export const walletErrorMessage = (e: unknown): string => {
  if (e instanceof WalletHintError) return e.message;
  if (errorCode(e) === WALLET_ERROR_USER_REJECTED || (e instanceof BaseError && e.walk((x) => x instanceof UserRejectedRequestError))) {
    return 'Request rejected in the wallet.';
  }
  if (e instanceof BaseError) {
    const revert = e.walk((x) => x instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError && revert.data?.errorName) {
      return `The registry rejected it: ${revert.data.errorName}${revert.data.args?.length ? ` (${revert.data.args.join(', ')})` : ''}.`;
    }
    return e.shortMessage;
  }
  return e instanceof Error ? e.message : String(e);
};

export const chainForNetwork = (net: 'mainnet' | 'testnet') => (net === 'mainnet' ? qie : qieTestnet);
