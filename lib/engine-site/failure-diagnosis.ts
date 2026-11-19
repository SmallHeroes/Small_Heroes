import { z } from 'zod';

/**
 * A safe, structured record of why an engine invocation stopped, kept beside the mapped stop code. It keeps the original exception's
 * cause chain as error classes and TRUSTED constant identifiers only, plus one source location. No message text is kept for its shape,
 * its class or its character set: a runtime TypeError, for example, quotes the value it failed on.
 *
 * Trusted identifiers (audited sources, 2026-11-19):
 * - engine codes (`engine_*`): EngineSiteError codes, built from literals and constant names;
 * - the shared story/storyboard compilers' refusals: every `fail(code)` helper of storyboard.ts, storyboard-*.ts,
 *   simple-storyboard-diagnostic.ts (personal_storyboard_*, storyboard_<module>_*, simple_storyboard_diagnostic_*) and
 *   simple-story-engine.ts (simple_story_*) prefixes a literal or a closed-set name (stage, check, disposition, recovery code);
 * - library error codes from a fixed list: POSIX network/file codes, undici UND_ERR_*, Node ERR_*, Prisma P1234.
 * Anything else, including any other message or code, is dropped rather than redacted.
 */
export const ENGINE_FAILURE_DIAGNOSIS_VERSION = 'engine-failure-diagnosis/v1' as const;
const MAX_LINKS = 6;
const linkSchema = z.object({ name: z.string().min(1).max(60), code: z.string().max(120).optional() }).strict();
export const engineFailureDiagnosisSchema = z.object({ version: z.literal(ENGINE_FAILURE_DIAGNOSIS_VERSION),
  chain: z.array(linkSchema).min(1).max(MAX_LINKS), at: z.string().max(200).optional() }).strict();
export type EngineFailureDiagnosis = z.infer<typeof engineFailureDiagnosisSchema>;

export const ENGINE_CODE = /^engine_[a-z_]{1,110}$/;
/** The storyboard compiler and driver families (see above). */
export const STORYBOARD_REFUSAL_FAMILY = /^(?:personal_storyboard|storyboard|simple_storyboard_diagnostic)_[a-z0-9_]{1,100}$/;
/** The story writer's family (see above). */
export const STORY_REFUSAL_FAMILY = /^simple_story_[a-z0-9_]{1,100}$/;
const LIBRARY_CODE = /^(?:E(?:CONNRESET|CONNREFUSED|CONNABORTED|TIMEDOUT|NOTFOUND|AI_AGAIN|PIPE|HOSTUNREACH|NETUNREACH|NOENT|ACCES|PERM|MFILE)|UND_ERR_[A-Z_]{2,40}|ERR_[A-Z0-9_]{2,60}|P\d{4})$/;
/** A class name: the conventional *Error / *Exception names only; anything else is reported as Error. */
const NAME = /^[A-Z][A-Za-z0-9]{0,50}(?:Error|Exception)$/;

const trusted = (value: unknown): value is string => typeof value === 'string' &&
  (ENGINE_CODE.test(value) || STORYBOARD_REFUSAL_FAMILY.test(value) || STORY_REFUSAL_FAMILY.test(value) || LIBRARY_CODE.test(value));

/** The error's trusted constant identifier: its code property or its message, whichever is a trusted identifier (code first). */
export function trustedIdentifier(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined;
  const own = (error as { code?: unknown }).code;
  return trusted(own) ? own : trusted(error.message) ? error.message : undefined;
}

function link(error: unknown) {
  if (!(error instanceof Error)) return { name: error === null ? 'null' : typeof error };
  const code = trustedIdentifier(error);
  return { name: NAME.test(error.name) ? error.name : 'Error', ...(code ? { code } : {}) };
}

/** Error constructors and throw helpers: the frame after them is where the stop was decided. */
const HELPER_FRAME = /^(?:new \w+|(?:\w+\.)?(?:engineSiteFail|fail|refuse))$/;
/** The first application frame of the innermost error, as a source location only (path from lib/, app/, scripts/ or .next/ on). */
function frame(error: unknown) {
  const stack = error instanceof Error && typeof error.stack === 'string' ? error.stack.split('\n').slice(1) : [];
  for (const line of stack) {
    const match = /^\s*at (?:(.+?) \()?(.*?):(\d+):(\d+)\)?$/.exec(line);
    if (!match || /node:|node_modules/.test(match[2]) || (match[1] && HELPER_FRAME.test(match[1]))) continue;
    const path = /(?:^|[\\/])((?:lib|app|scripts|\.next)[\\/][\w.\-\\/\[\]]+)$/.exec(match[2])?.[1]?.replace(/\\/g, '/');
    if (path) return `${path}:${match[3]}:${match[4]}`.slice(0, 200);
  }
  return undefined;
}

/** Each link of an error's cause chain, outermost first, bounded and cycle-safe. */
export function engineErrorChain(error: unknown): unknown[] {
  const chain: unknown[] = [], seen = new Set<unknown>();
  for (let current = error; current !== undefined && current !== null && chain.length < MAX_LINKS && !seen.has(current);
    current = current instanceof Error ? (current as { cause?: unknown }).cause : undefined) { seen.add(current); chain.push(current); }
  return chain.length ? chain : [error];
}

export function engineFailureDiagnosis(error: unknown): EngineFailureDiagnosis {
  const chain = engineErrorChain(error);
  const at = frame(chain[chain.length - 1]) ?? frame(error);
  return engineFailureDiagnosisSchema.parse({ version: ENGINE_FAILURE_DIAGNOSIS_VERSION, chain: chain.map(link), ...(at ? { at } : {}) });
}
