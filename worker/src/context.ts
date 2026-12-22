import { NETWORKS, resolveRegistry } from '@verum/shared';
import { createPublicClient, createWalletClient, fallback, http, type Hex, type PublicClient } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import type { AttesterDeps } from './attester';
import { createDb } from './db';
import { loadEnv } from './env';
import { ExplorerClient } from './explorer/client';
import { createExplorerApi } from './explorer/api';
import { logger, setLogLevel } from './log';
import { createRegistryClient, createRpc } from './rpc';
import type { SyncDeps } from './ingest/sync';
import type { RegistryDeps } from './registry/listener';

/** Wires env -> db, explorer (throttled), rpc. Shared by the daemon and the CLI commands. */
export const createContext = () => {
  const env = loadEnv();
  setLogLevel(env.LOG_LEVEL);
  const sql = createDb(env.DATABASE_URL, env.DATABASE_CA_CERT);
  const api = createExplorerApi(new ExplorerClient({ explorer: NETWORKS[env.VERUM_NETWORK].explorer }));
  const rpc = createRpc(env.VERUM_NETWORK);
  const deps: SyncDeps = { sql, api, rpc, log: logger('sync'), maxRows: env.MAX_ROWS_PER_PROJECT };

  const registryNetwork = env.REGISTRY_NETWORK ?? env.VERUM_NETWORK;
  const registry = resolveRegistry(registryNetwork, env.REGISTRY_ADDRESS);
  const registryDeps: RegistryDeps | null = registry
    ? {
        sql,
        client: createRegistryClient(registryNetwork),
        api,
        dataClient: rpc.client,
        log: logger('registry'),
        registry,
      }
    : null;

  // Attester: a wallet on the REGISTRY network. Only built when a key is set.
  let attesterDeps: AttesterDeps | null = null;
  if (registry && env.ATTESTER_PK) {
    const net = NETWORKS[registryNetwork];
    const transport = fallback(net.readRpcUrls.map((u) => http(u, { timeout: 15_000, retryCount: 1 })));
    const pk = (env.ATTESTER_PK.startsWith('0x') ? env.ATTESTER_PK : `0x${env.ATTESTER_PK}`) as Hex;
    attesterDeps = {
      sql,
      api,
      rollup: { sql, rpc, log: logger('rollup'), maxRows: env.MAX_ROWS_PER_PROJECT },
      log: logger('attester'),
      registry: { network: registry.network, address: registry.address },
      publicClient: createPublicClient({ chain: net.chain, transport }) as PublicClient,
      wallet: createWalletClient({ account: privateKeyToAccount(pk), chain: net.chain, transport }),
      minBalanceQie: env.ATTESTER_MIN_BALANCE_QIE ?? null,
      maxTxsPerDay: env.ATTESTER_MAX_TXS_PER_DAY,
    };
  }
  return { env, sql, api, rpc, deps, registryDeps, attesterDeps };
};
