/**
 * Watch button (§7.6 header, §9.5): `watch(id, on)` on the registry, a real user tx. Lazy (wagmi).
 * Reads the current state from `watching(address, id)` when a wallet is connected.
 */
import { verumRegistryAbi } from '@verum/shared';
import { useEffect, useState } from 'react';
import { useAccount, useReadContract } from 'wagmi';
import { connect, waitForTransactionReceipt, writeContract } from 'wagmi/actions';
import { REGISTRY } from '../lib/env';
import { ensureChain, wagmiConfig, walletErrorMessage } from './config';
import { WalletProvider, useOrderedConnectors } from './Wallet';
import s from './Wallet.module.css';

type ChainId = (typeof wagmiConfig.chains)[number]['id'];

const Watch = ({ id }: { id: number }) => {
  const account = useAccount();
  const connectors = useOrderedConnectors();
  const [busy, setBusy] = useState<null | 'connecting' | 'signing' | 'pending'>(null);
  const [error, setError] = useState<string | null>(null);
  const [local, setLocal] = useState<boolean | null>(null);
  // The optimistic value belongs to the account that sent the tx: drop it when the account changes.
  useEffect(() => setLocal(null), [account.address]);
  const chainId = REGISTRY!.chainId as ChainId;
  const watching = useReadContract({
    chainId,
    address: REGISTRY!.address,
    abi: verumRegistryAbi,
    functionName: 'watching',
    args: [account.address ?? '0x0000000000000000000000000000000000000000', BigInt(id)],
    query: { enabled: account.address !== undefined, retry: false },
  });
  const on = local ?? watching.data ?? false;

  const click = async () => {
    setError(null);
    try {
      let connector = account.status === 'connected' ? account.connector : undefined;
      if (!connector) {
        const first = connectors[0];
        if (!first) {
          setError('No wallet found. Install QIE Wallet to watch projects.');
          return;
        }
        setBusy('connecting');
        await connect(wagmiConfig, { connector: first });
        connector = first;
      }
      setBusy('signing');
      await ensureChain(connector, chainId);
      const hash = await writeContract(wagmiConfig, {
        chainId,
        address: REGISTRY!.address,
        abi: verumRegistryAbi,
        functionName: 'watch',
        args: [BigInt(id), !on],
      });
      setBusy('pending');
      const r = await waitForTransactionReceipt(wagmiConfig, { chainId, hash, timeout: 180_000 });
      if (r.status !== 'success') throw new Error('The transaction reverted.');
      setLocal(!on);
      void watching.refetch();
    } catch (e) {
      setError(walletErrorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <span className={s.inline}>
      <button
        type="button"
        className="btn"
        aria-pressed={on}
        disabled={busy !== null}
        onClick={() => void click()}
        title={`An on-chain tx on the QIE ${REGISTRY!.network} registry. Watchers are public.`}
      >
        {busy === 'connecting'
          ? 'Connecting…'
          : busy === 'signing'
            ? 'Confirm in wallet…'
            : busy === 'pending'
              ? 'Pending…'
              : on
                ? 'Watching ✓'
                : 'Watch'}
      </button>
      {error && (
        <span className={`${s.hint} noise`} role="alert">
          {error}
        </span>
      )}
    </span>
  );
};

export default function WatchButton({ onchainId }: { onchainId: number }) {
  if (!REGISTRY) return null;
  return (
    <WalletProvider>
      <Watch id={onchainId} />
    </WalletProvider>
  );
}
