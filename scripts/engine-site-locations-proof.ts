/**
 * Locations-sheet proof of one stopped hosted order (lib/engine-site/locations-sheet-proof.ts).
 *
 *   node --require ./scripts/shims/register-server-only.cjs node_modules/tsx/dist/cli.mjs scripts/engine-site-locations-proof.ts <input.json>
 *
 * input.json (paths relative to it):
 * { orderId, qa: { parentId, origin }, expected: { authoritySha256, policySha256 }, orderCoreFile, policyFile,
 *   manifest: [{ step, asset_id, wire_sha, receipt_sha, bytes_sha, bytes }], prepared: { asset_id, bytes_sha, bytes },
 *   savedParent?: { name, bytes_sha, bytes }, objectsDir, outDir, mode: 'fidelity'|'proof',
 *   orderTotals: { logicalCalls, accountedMicroUsd },
 *   profile?: { locationsSheetDirectionPolicy }, live?: { capMicroUsd, steps: string[], keyEnvFile } }
 * - orderCoreFile: the exported order fields and its wizard data without `options`; the options are the engine's own resolved options,
 *   and the order's own hashes (inputSha256, requestSha256, optionsSha256) must accept the rebuilt data.
 * - objectsDir: private-bucket objects named by their bytes sha256 (optionally + .json).
 * Proof mode reads OPENAI_API_KEY from keyEnvFile only when a claimed live call dispatches. Writes outDir/OUTCOME.json and, per live
 * step, <step>.result.json (+ <step>.png for an image).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { canonicalHash } from '../lib/canonical-json';
import { resolveEngineWizardOptions } from '../lib/engine-site/personal-orders';
import { runLocationsSheetProof } from '../lib/engine-site/locations-sheet-proof';
import { keyReader } from './personal-simple-book-reviewed-audition';

type Row = { step: string; asset_id: string; wire_sha: string; receipt_sha: string; bytes_sha: string; bytes: number };
type Input = { orderId: string; qa: { parentId: string; origin: string }; expected: { authoritySha256: string; policySha256: string };
  orderCoreFile: string; policyFile: string; manifest: Row[]; prepared: { asset_id: string; bytes_sha: string; bytes: number };
  savedParent?: { name: string; bytes_sha: string; bytes: number }; objectsDir: string; outDir: string; mode: 'fidelity' | 'proof';
  orderTotals: { logicalCalls: number; accountedMicroUsd: number };
  priorCalls?: { step: string; wireSha256: string; resultAssetId: string }[];
  profile?: { locationsSheetDirectionPolicy?: 'locations-sheet-direction/v1' };
  live?: { capMicroUsd: number; steps: string[]; keyEnvFile: string } };

async function main() {
  const inputPath = process.argv[2];
  if (!inputPath) throw Error('usage: engine-site-locations-proof.ts <input.json>');
  const at = (file: string) => path.resolve(path.dirname(path.resolve(inputPath)), file);
  const input = JSON.parse(readFileSync(inputPath, 'utf8')) as Input;
  const objectFile = (sha: string) => [sha, `${sha}.json`].map(name => path.join(at(input.objectsDir), name)).find(existsSync);
  const read = async (sha: string) => { const file = objectFile(sha); if (!file) throw Error(`object_missing:${sha}`); return readFileSync(file); };
  const core = JSON.parse(readFileSync(at(input.orderCoreFile), 'utf8'));
  const options = resolveEngineWizardOptions();
  const order = { ...core, wizardSession: { ...core.wizardSession, data: { ...core.wizardSession.data, options } } };
  const out = at(input.outDir); mkdirSync(out, { recursive: true });
  if (input.live && input.mode !== 'proof') throw Error('live_requires_proof_mode');
  const parentBytes = input.savedParent ? await read(input.savedParent.bytes_sha) : null;
  const outcome = await runLocationsSheetProof({
    evidence: { orderId: input.orderId, order, qa: input.qa, policy: JSON.parse(readFileSync(at(input.policyFile), 'utf8')),
      expected: input.expected,
      receipts: input.manifest.map(row => ({ step: row.step, assetId: row.asset_id, wireSha256: row.wire_sha, receiptSha256: row.receipt_sha,
        bytesSha256: row.bytes_sha, bytes: Number(row.bytes) })),
      readObject: receipt => read(receipt.bytesSha256) },
    prepared: { assetId: input.prepared.asset_id, bytesSha256: input.prepared.bytes_sha, bytes: Number(input.prepared.bytes),
      read: () => read(input.prepared.bytes_sha) },
    ...(input.savedParent && parentBytes ? { savedParent: { name: input.savedParent.name, value: JSON.parse(parentBytes.toString('utf8')) } } : {}),
    mode: input.mode, orderTotals: input.orderTotals, ...(input.priorCalls ? { priorCalls: input.priorCalls } : {}),
    ...(input.profile ? { profile: input.profile } : {}),
    ...(input.live ? { live: { capMicroUsd: input.live.capMicroUsd, steps: input.live.steps,
      ports: { fetch, openAIKey: keyReader(input.live.keyEnvFile), anthropicKey: () => { throw Error('anthropic_not_in_scope'); } },
      record: async (step, wire, result) => {
        writeFileSync(path.join(out, `${step}.result.json`), JSON.stringify({ step, wireSha256: canonicalHash(wire), result }, null, 2) + '\n', { flag: 'wx' });
        const b64 = (result.output as { b64?: unknown } | null)?.b64;
        if (typeof b64 === 'string') writeFileSync(path.join(out, `${step}.png`), Buffer.from(b64, 'base64'), { flag: 'wx' });
        console.log(JSON.stringify({ live: step, usable: result.usable !== false, estimatedMicroUsd: result.estimatedMicroUsd }));
      } } } : {}),
  });
  const result = { version: 'engine-locations-proof-result/v1', orderId: input.orderId, recordedAt: new Date().toISOString(), ...outcome };
  writeFileSync(path.join(out, 'OUTCOME.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result, null, 2));
}
main().catch(error => { console.error(error instanceof Error ? `${error.name}: ${error.message}` : String(error)); process.exitCode = 1; });
