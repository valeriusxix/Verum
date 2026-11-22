/**
 * Ownership proof (§6): the contract's CREATOR wallet signs an EIP-191 message that binds the
 * contract, the project, its current owner and the registry; the API verifies and stores it
 * (POST /v1/ownership-proofs, owner decision 21 Nov). Lazy (wagmi). No chain switch is needed.
 */
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { getAddress } from 'viem';
import { useAccount } from 'wagmi';
import { connect, signMessage } from 'wagmi/actions';
import { api } from '../lib/api';
import { shortAddress } from '../lib/format';
import { wagmiConfig, walletErrorMessage } from './config';
import { WalletProvider, useOrderedConnectors } from './Wallet';
import s from './Wallet.module.css';

const Prove = ({ slug, contract, creator }: { slug: string; contract: string; creator: string }) => {
  const account = useAccount();
  const connectors = useOrderedConnectors();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'noise' | 'verum' | 'muted'; text: string } | null>(null);

  const click = async () => {
    setMsg(null);
    setBusy(true);
    try {
      let address = account.address?.toLowerCase();
      if (!address) {
        const first = connectors[0];
        if (!first) {
          setMsg({ tone: 'noise', text: 'No wallet found. Install QIE Wallet.' });
          return;
        }
        const r = await connect(wagmiConfig, { connector: first });
        address = r.accounts[0]?.toLowerCase();
      }
      if (address !== creator) {
        setMsg({
          tone: 'muted',
          text: `Switch your wallet to the creator account ${shortAddress(creator)} (now ${address ? shortAddress(address) : 'none'}), then sign again.`,
        });
        return;
      }
      const { data } = await api.ownershipMessage(slug, contract);
      const signature = await signMessage(wagmiConfig, { account: getAddress(creator), message: data.message });
      await api.submitOwnershipProof({ slug, contract: contract as `0x${string}`, signature });
      setMsg({ tone: 'verum', text: 'Proof stored. The dashboard shows it within a minute.' });
      void qc.invalidateQueries({ queryKey: ['project', slug] });
    } catch (e) {
      setMsg({ tone: 'noise', text: walletErrorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className={s.inline}>
      <button
        type="button"
        className="btn btn-sm"
        disabled={busy}
        onClick={() => void click()}
        title="Sign a message from the wallet that deployed this contract, proving it belongs to this project. No transaction, no gas."
      >
        {busy ? 'Waiting for wallet…' : 'Sign as creator'}
      </button>
      {msg && (
        <span className={`${s.hint} ${msg.tone}`} role={msg.tone === 'noise' ? 'alert' : 'status'}>
          {msg.text}
        </span>
      )}
    </span>
  );
};

export default function ProveOwnership(props: { slug: string; contract: string; creator: string }) {
  return (
    <WalletProvider>
      <Prove {...props} />
    </WalletProvider>
  );
}
