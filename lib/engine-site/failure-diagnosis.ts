import { z } from 'zod';

/**
 * A safe, structured record of why an engine invocation stopped, kept beside the mapped stop code. The mapped code is a category
 * (engine_infrastructure_unavailable covers every non-engine exception); this record keeps the original exception and its cause chain.
 * It holds only error class names, code-shaped values, the messages of the runtime's own TypeError/RangeError/ReferenceError (ASCII,
 * truncated) and one source frame. No story text, request data, image bytes, keys or URLs: other messages are dropped, not redacted.
 */
export const ENGINE_FAILURE_DIAGNOSIS_VERSION = 'engine-failure-diagnosis/v1' as const;
const MAX_LINKS = 6;
const linkSchema = z.object({ name: z.string().min(1).max(60), code: z.string().max(120).optional(),
  message: z.string().max(160).optional() }).strict();
export const engineFailureDiagnosisSchema = z.object({ version: z.literal(ENGINE_FAILURE_DIAGNOSIS_VERSION),
  chain: z.array(linkSchema).min(1).max(MAX_LINKS), at: z.string().max(200).optional() }).strict();
export type EngineFailureDiagnosis = z.infer<typeof engineFailureDiagnosisSchema>;

/** A code-shaped message: lowercase snake case with at least one underscore (a lone word, such as a name, is not kept). */
const CODE = /^(?=.{3,120}$)[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/;
/** Error codes are constants: the engine's own, POSIX/undici transport codes (ECONNRESET, UND_ERR_HEADERS_TIMEOUT) and Prisma's P1234. */
const ERROR_CODE = /^(?:[a-z][a-z0-9_]{0,119}|[A-Z][A-Z0-9_]{1,59}|P\d{4})$/;
const NAME = /^[A-Za-z][A-Za-z0-9_]{0,59}$/;
/** Built-in runtime errors whose messages the JavaScript engine writes (property access, ranges); a JSON SyntaxError can quote input. */
const RUNTIME_MESSAGES = new Set(['TypeError', 'RangeError', 'ReferenceError']);

function link(error: unknown) {
  if (!(error instanceof Error)) return { name: error === null ? 'null' : typeof error };
  const name = NAME.test(error.name) ? error.name : 'Error';
  const own = (error as { code?: unknown }).code;
  const code = typeof own === 'string' && ERROR_CODE.test(own) ? own : undefined;
  const message = CODE.test(error.message) ? error.message
    : RUNTIME_MESSAGES.has(name) ? error.message.replace(/[^\x20-\x7e]/g, '?').replace(/https?:\S+/g, '[url]').slice(0, 160) : undefined;
  return { name, ...(code ? { code } : {}), ...(message ? { message } : {}) };
}

/** Error constructors and throw helpers: the frame after them is where the stop was decided. */
const HELPER_FRAME = /^(?:new \w+|(?:\w+\.)?(?:engineSiteFail|fail|refuse))$/;
/** The first application frame of the innermost error: the function, and the path from lib/, app/, scripts/ or .next/ on. */
function frame(error: unknown) {
  const stack = error instanceof Error && typeof error.stack === 'string' ? error.stack.split('\n').slice(1) : [];
  for (const line of stack) {
    const match = /^\s*at (?:(.+?) \()?(.*?):(\d+):(\d+)\)?$/.exec(line);
    if (!match || /node:|node_modules/.test(match[2]) || (match[1] && HELPER_FRAME.test(match[1]))) continue;
    const path = /(?:^|[\\/])((?:lib|app|scripts|\.next)[\\/].*)$/.exec(match[2])?.[1]?.replace(/\\/g, '/');
    if (!path) continue;
    const fn = match[1] && /^[\w.$<> ]{1,60}$/.test(match[1]) ? match[1] + ' ' : '';
    return `${fn}${path}:${match[3]}:${match[4]}`.slice(0, 200);
  }
  return undefined;
}

export function engineFailureDiagnosis(error: unknown): EngineFailureDiagnosis {
  const chain: ReturnType<typeof link>[] = [];
  let current: unknown = error, innermost: unknown = error;
  const seen = new Set<unknown>();
  while (current !== undefined && chain.length < MAX_LINKS && !seen.has(current)) {
    seen.add(current); chain.push(link(current)); innermost = current;
    current = current instanceof Error ? (current as { cause?: unknown }).cause : undefined;
  }
  const at = frame(innermost) ?? frame(error);
  return engineFailureDiagnosisSchema.parse({ version: ENGINE_FAILURE_DIAGNOSIS_VERSION, chain, ...(at ? { at } : {}) });
}
