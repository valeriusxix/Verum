import { z } from 'zod';

const envSchema = z.object({
  VERUM_NETWORK: z.enum(['mainnet', 'testnet']).default('mainnet'),
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'DATABASE_URL must be a postgres:// connection string'),
  /** Optional path to Supabase's CA certificate; enables full TLS verification. */
  DATABASE_CA_CERT: z
    .string()
    .optional()
    .transform((s) => (s && s.trim() !== '' ? s.trim() : undefined)),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  /**
   * Network of the VerumRegistry the listener reads. Defaults to VERUM_NETWORK. Until the Day 9
   * mainnet deploy it's `testnet` while VERUM_NETWORK (the data) stays `mainnet` (owner, 21 Nov).
   */
  REGISTRY_NETWORK: z.enum(['mainnet', 'testnet']).optional(),
  /** Overrides the recorded deployment (packages/shared/deployments.ts). */
  REGISTRY_ADDRESS: z
    .string()
    .optional()
    .transform((s) => (s && s.trim() !== '' ? s.trim() : undefined))
    .refine((s) => s === undefined || /^0x[0-9a-fA-F]{40}$/.test(s), 'REGISTRY_ADDRESS must be a 0x address'),
  /** Attester key (§6). Empty = no Seals or milestone marks are sent. Never logged. */
  ATTESTER_PK: z
    .string()
    .optional()
    .transform((s) => (s && s.trim() !== '' ? s.trim() : undefined))
    .refine((s) => s === undefined || /^(0x)?[0-9a-fA-F]{64}$/.test(s), 'ATTESTER_PK must be a 32-byte hex private key'),
  /** Warn when the attester balance drops below this many QIE. */
  ATTESTER_MIN_BALANCE_QIE: z
    .string()
    .optional()
    .transform((s) => (s && s.trim() !== '' ? Number(s) : undefined))
    .refine((n) => n === undefined || (Number.isFinite(n) && n >= 0), 'ATTESTER_MIN_BALANCE_QIE must be a number'),
});

export type Env = z.infer<typeof envSchema>;

/** Parses process.env once; exits with a readable message instead of a stack trace. */
/** Stray spaces in .env ("testnet ") would fail the enum checks; values are trimmed first. */
const trimAll = (src: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(src).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]));

export const loadEnv = (source: NodeJS.ProcessEnv = process.env): Env => {
  const parsed = envSchema.safeParse(trimAll(source));
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    console.error(`[worker] invalid environment (see .env.example):\n${issues}`);
    process.exit(1);
  }
  return parsed.data;
};
