/**
 * Wallet UI pieces shared by /register, /claim, Watch and the ownership-proof signer.
 * Lazy: importing this module pulls in wagmi.
 */
import { QIE_WALLET_NAME } from '@verum/shared';
import { useMemo, type ReactNode } from 'react';
import { WagmiProvider, useAccount, useConnect, useConnectors, useDisconnect, type Connector } from 'wagmi';
import { Address } from '../components/bits';
import { REGISTRY } from '../lib/env';
import { isQieWallet, orderConnectors, wagmiConfig, walletErrorMessage } from './config';
import s from './Wallet.module.css';

export const WalletProvider = ({ children }: { children: ReactNode }) => (
  <WagmiProvider config={wagmiConfig} reconnectOnMount>
    {children}
  </WagmiProvider>
);

export const useOrderedConnectors = (): Connector[] => {
  const all = useConnectors();
  return useMemo(() => orderConnectors(all), [all]);
};

const chainName = (id: number | undefined) =>
  id === undefined ? 'unknown network' : (wagmiConfig.chains.find((c) => c.id === id)?.name ?? `chain ${id}`);

/** Connect step (§7.6): QIE Wallet first and labelled; other wallets after. */
export const ConnectPanel = () => {
  const account = useAccount();
  const connectors = useOrderedConnectors();
  const connect = useConnect();
  const disconnect = useDisconnect();

  if (account.status === 'connected') {
    const wrongChain = REGISTRY && account.chainId !== REGISTRY.chainId;
    return (
      <div className={s.connected}>
        <div>
          <div className={s.label}>Connected with {account.connector.name}</div>
          <Address address={account.address} />
          <span className="muted"> · {chainName(account.chainId)}</span>
          {wrongChain && (
            <div className="muted">The registry is on {chainName(REGISTRY?.chainId)}. Verum asks your wallet to switch when you sign.</div>
          )}
        </div>
        <button type="button" className="btn btn-sm" onClick={() => disconnect.disconnect()}>
          Disconnect
        </button>
      </div>
    );
  }

  return (
    <div className={s.connect}>
      {connectors.length === 0 ? (
        <p className="muted">
          No wallet found in this browser. Install the {QIE_WALLET_NAME} extension, then reload this page.
        </p>
      ) : (
        <div className={s.connectors}>
          {connectors.map((c) => (
            <button
              key={c.uid}
              type="button"
              className={`btn ${isQieWallet(c) ? s.primaryWallet : ''}`}
              disabled={connect.isPending}
              onClick={() => connect.connect({ connector: c })}
            >
              {c.icon && <img src={c.icon} alt="" width={20} height={20} />}
              {c.name}
              {isQieWallet(c) && <span className={s.tag}>recommended</span>}
            </button>
          ))}
        </div>
      )}
      {account.status === 'connecting' || account.status === 'reconnecting' ? <p className="muted">Waiting for the wallet…</p> : null}
      {connect.error && (
        <p className="noise" role="alert">
          {walletErrorMessage(connect.error)}
        </p>
      )}
    </div>
  );
};
