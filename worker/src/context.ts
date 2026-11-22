import { NETWORKS, resolveRegistry } from '@verum/shared';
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
  const deps: SyncDeps = { sql, api, rpc, log: logger('sync') };

  const registryNetwork = env.REGISTRY_NETWORK ?? env.VERUM_NETWORK;
  const registry = resolveRegistry(registryNetwork, env.REGISTRY_ADDRESS);
  const registryDeps: RegistryDeps | null = registry
    ? {
        sql,
        client: createRegistryClient(registryNetwork),
        api,
        log: logger('registry'),
        registry,
      }
    : null;
  return { env, sql, api, rpc, deps, registryDeps };
};
