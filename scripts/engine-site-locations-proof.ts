/**
 * Locations-sheet proof of one stopped hosted order (lib/engine-site/locations-sheet-proof.ts).
 *
 *   npx tsx --require ./scripts/shims/register-server-only.cjs scripts/engine-site-locations-proof.ts <input.json>
 *
 * input.json (strict; paths relative to it):
 * { orderId, qa: { parentId, origin }, expected: { authoritySha256, policySha256 }, orderCoreFile, policyFile,
 *   manifest: [{ step, asset_id, wire_sha, receipt_sha, bytes_sha, bytes }], prepared: { asset_id, bytes_sha, bytes },
 *   savedParent?: { name, bytes_sha, bytes }, objectsDir, outDir, mode: 'fidelity'|'plan'|'proof',
 *   orderTotals: { logicalCalls, accountedMicroUsd }, priorCalls?: [{ step, wireSha256, resultAssetId }],
 *   profile?: { locationsSheetDirectionPolicy }, live?: { capMicroUsd, steps, keyEnvFile, pollMs?, pendingDeadlineMs? },
 *   settledProjection?: { receiptSha256, outcomeSha256 } }
 * - orderCoreFile: the exported order fields and its wizard data without `options`; the options are the engine's own resolved options,
 *   and the order's own hashes (inputSha256, requestSha256, optionsSha256) must accept the rebuilt data.
 * - objectsDir: private-bucket objects named by their bytes sha256 (optionally + .json).
 * - outDir: a new directory for this run; an existing one is refused before anything runs. OUTCOME.json is written exclusively.
 * - The claim ledger is not an input: the runner uses the order's directory under the machine's fixed ledger root
 *   (lib/engine-site/locations-proof-ledger.ts), shared by every proof run of the order (a claim is used once).
 * Proof mode reads OPENAI_API_KEY from keyEnvFile only when a claimed live call dispatches. Per live step the runner writes
 * <step>.result.json (+ <step>.png for an image) into outDir.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { resolveEngineWizardOptions } from '../lib/engine-site/personal-orders';
import { LOCATIONS_PROOF_MAX_CAP_MICRO_USD, LOCATIONS_PROOF_STEPS, runLocationsSheetProof } from '../lib/engine-site/locations-sheet-proof';
import { locationsSheetDirectionPolicySchema } from '../lib/engine-site/hosted-locations-policy';
import { keyReader } from './personal-simple-book-reviewed-audition';

const sha = z.string().regex(/^[a-f0-9]{64}$/);
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const file = z.string().min(1).max(512);
const id = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
const step = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);
const inputSchema = z.object({
  orderId: id,
  qa: z.object({ parentId: id, origin: z.string().url().max(300) }).strict(),
  expected: z.object({ authoritySha256: sha, policySha256: sha }).strict(),
  orderCoreFile: file, policyFile: file,
  manifest: z.array(z.object({ step, asset_id: id, wire_sha: sha, receipt_sha: sha, bytes_sha: sha, bytes: count }).strict()).max(64),
  prepared: z.object({ asset_id: id, bytes_sha: sha, bytes: count }).strict(),
  savedParent: z.object({ name: step, bytes_sha: sha, bytes: count }).strict().optional(),
  objectsDir: file, outDir: file,
  mode: z.enum(['fidelity', 'plan', 'proof']),
  orderTotals: z.object({ logicalCalls: count, accountedMicroUsd: count }).strict(),
  priorCalls: z.array(z.object({ step, wireSha256: sha, resultAssetId: id }).strict()).max(64).optional(),
  profile: z.object({ locationsSheetDirectionPolicy: locationsSheetDirectionPolicySchema }).strict().optional(),
  settledProjection: z.object({ receiptSha256: sha, outcomeSha256: sha }).strict().optional(),
  live: z.object({
    capMicroUsd: z.number().int().positive().max(LOCATIONS_PROOF_MAX_CAP_MICRO_USD),
    steps: z.array(z.enum(LOCATIONS_PROOF_STEPS)).min(1).max(LOCATIONS_PROOF_STEPS.length),
    keyEnvFile: file,
    pollMs: z.number().int().positive().optional(), pendingDeadlineMs: z.number().int().positive().optional(),
  }).strict().optional(),
}).strict();

async function main() {
  const inputPath = process.argv[2];
  if (!inputPath || process.argv.length !== 3) throw Error('usage: engine-site-locations-proof.ts <input.json>');
  const at = (name: string) => path.resolve(path.dirname(path.resolve(inputPath)), name);
  const input = inputSchema.parse(JSON.parse(readFileSync(inputPath, 'utf8')));
  if ((input.mode === 'proof') !== !!input.live) throw Error('live_requires_proof_mode');
  const out = at(input.outDir);
  if (existsSync(out)) throw Error(`output_slot_used:${input.outDir}`);
  mkdirSync(path.dirname(out), { recursive: true }); mkdirSync(out);
  const objectFile = (bytesSha: string) => [bytesSha, `${bytesSha}.json`].map(name => path.join(at(input.objectsDir), name)).find(existsSync);
  const read = async (bytesSha: string) => { const found = objectFile(bytesSha); if (!found) throw Error(`object_missing:${bytesSha}`); return readFileSync(found); };
  const core = JSON.parse(readFileSync(at(input.orderCoreFile), 'utf8'));
  const options = resolveEngineWizardOptions();
  const order = { ...core, wizardSession: { ...core.wizardSession, data: { ...core.wizardSession.data, options } } };
  const parentBytes = input.savedParent ? await read(input.savedParent.bytes_sha) : null;
  const outcome = await runLocationsSheetProof({
    evidence: { orderId: input.orderId, order, qa: input.qa, policy: JSON.parse(readFileSync(at(input.policyFile), 'utf8')),
      expected: input.expected,
      receipts: input.manifest.map(row => ({ step: row.step, assetId: row.asset_id, wireSha256: row.wire_sha, receiptSha256: row.receipt_sha,
        bytesSha256: row.bytes_sha, bytes: row.bytes })),
      readObject: receipt => read(receipt.bytesSha256) },
    prepared: { assetId: input.prepared.asset_id, bytesSha256: input.prepared.bytes_sha, bytes: input.prepared.bytes,
      read: () => read(input.prepared.bytes_sha) },
    ...(input.savedParent && parentBytes ? { savedParent: { name: input.savedParent.name, value: JSON.parse(parentBytes.toString('utf8')) } } : {}),
    mode: input.mode, orderTotals: input.orderTotals, ...(input.priorCalls ? { priorCalls: input.priorCalls } : {}),
    ...(input.settledProjection ? { settledProjection: input.settledProjection } : {}),
    ...(input.profile ? { profile: input.profile } : {}),
    ...(input.live ? { live: { capMicroUsd: input.live.capMicroUsd, steps: input.live.steps, outDir: out,
      ...(input.live.pollMs ? { pollMs: input.live.pollMs } : {}),
      ...(input.live.pendingDeadlineMs ? { pendingDeadlineMs: input.live.pendingDeadlineMs } : {}),
      ports: { fetch, openAIKey: keyReader(at(input.live.keyEnvFile)), anthropicKey: () => { throw Error('anthropic_not_in_scope'); } } } } : {}),
  });
  const result = { version: 'engine-locations-proof-result/v2', orderId: input.orderId, recordedAt: new Date().toISOString(), ...outcome };
  writeFileSync(path.join(out, 'OUTCOME.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify(result, null, 2));
}
main().catch(error => { console.error(error instanceof Error ? `${error.name}: ${error.message}` : String(error)); process.exitCode = 1; });
