import { z } from 'zod';

const envSchema = z.object({
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'DATABASE_URL must be a postgres:// connection string'),
  DATABASE_CA_CERT: z
    .string()
    .optional()
    .transform((s) => (s && s.trim() !== '' ? s.trim() : undefined)),
  PORT: z.coerce.number().int().positive().default(8787),
  /** Proxies in front of the API that append to X-Forwarded-For (Railway: 1). 0 = use the socket address. */
  TRUSTED_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),
  VERUM_NETWORK: z.enum(['mainnet', 'testnet']).default('mainnet'),
  /** Registry that ownership proofs are bound to (same rule as the worker: defaults to VERUM_NETWORK). */
  REGISTRY_NETWORK: z.enum(['mainnet', 'testnet']).optional(),
  REGISTRY_ADDRESS: z
    .string()
    .optional()
    .transform((s) => (s && s.trim() !== '' ? s.trim() : undefined)),
});

export type Env = z.infer<typeof envSchema>;

/** Stray spaces in .env ("testnet ") would fail the enum checks; values are trimmed first. */
const trimAll = (src: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(src).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]));

export const loadEnv = (source: NodeJS.ProcessEnv = process.env): Env => {
  const parsed = envSchema.safeParse(trimAll(source));
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    console.error(`[api] invalid environment (see .env.example):\n${issues}`);
    process.exit(1);
  }
  return parsed.data;
};
