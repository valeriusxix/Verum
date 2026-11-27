/**
 * VerumRegistry deployments. Source of truth for worker/api/web defaults; env `REGISTRY_ADDRESS`
 * overrides. Every value was read back from chain + explorer after deploy.
 */
import type { Address, Hash } from 'viem';
import type { QieNetwork } from './chains';

export interface RegistryDeployment {
  readonly address: Address;
  readonly deployTx: Hash;
  /** First block to scan for registry events. */
  readonly deployBlock: number;
  readonly admin: Address;
  readonly attester: Address;
}

export const REGISTRY_DEPLOYMENTS: Readonly<Partial<Record<QieNetwork, RegistryDeployment>>> = {
  // Day 2, 19 Nov 2026. Verified on testnet.qie.digital (solc 0.8.24, shanghai, 200 runs).
  testnet: {
    address: '0xF5B151fCcf3C4b79345643f634f29A584d461390',
    deployTx: '0x8c079c96923fe1cabf39f47a4705c4be9a44c649905ec8f55044c987b4f7c0c0',
    deployBlock: 9_862_511,
    admin: '0x7bb1c5aaB342892829e7d845bF094CA4a3a12465',
    attester: '0xcA2088DdEF3d868e56905957600950a840FeCCC0',
  },
  // Day 9, 27 Nov 2026 08:25 UTC. Verified on mainnet.qie.digital (solc 0.8.24). Same address as
  // testnet: same deployer at the same nonce. Always pair the address with its network.
  mainnet: {
    address: '0xF5B151fCcf3C4b79345643f634f29A584d461390',
    deployTx: '0xe0ba5dd69bdaac950d8e9743977f7f306174f0de2dd062d974235f16759cd0c9',
    deployBlock: 12_205_932,
    admin: '0x7bb1c5aaB342892829e7d845bF094CA4a3a12465',
    attester: '0xcA2088DdEF3d868e56905957600950a840FeCCC0',
  },
};

/**
 * The registry for a network: an explicit override (env `REGISTRY_ADDRESS`) wins, else the
 * recorded deployment. Before the Day 9 mainnet deploy (27 Nov), registrations ran on the testnet
 * registry while Verum indexed mainnet contracts (`REGISTRY_NETWORK=testnet`, owner decision 21 Nov).
 */
export const resolveRegistry = (
  network: QieNetwork,
  override?: string | null,
): { network: QieNetwork; address: Address; deployBlock: number } | null => {
  const dep = REGISTRY_DEPLOYMENTS[network];
  if (override && /^0x[0-9a-fA-F]{40}$/.test(override)) {
    const same = dep && dep.address.toLowerCase() === override.toLowerCase();
    return { network, address: override.toLowerCase() as Address, deployBlock: same ? dep.deployBlock : 0 };
  }
  return dep ? { network, address: dep.address.toLowerCase() as Address, deployBlock: dep.deployBlock } : null;
};
