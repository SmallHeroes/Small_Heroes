/**
 * Offline replay of one stopped order's saved receipts (lib/engine-site/receipt-replay.ts). Provider-, key-, network- and write-free.
 *
 *   node --require ./scripts/shims/register-server-only.cjs node_modules/tsx/dist/cli.mjs scripts/engine-site-replay-order.ts <input.json>
 *
 * input.json: { orderId, qa: { parentId, origin }, expected: { authoritySha256, policySha256 },
 *   orderFile, policyFile, manifestFile, objectsDir, outDir }
 * - orderFile: the Order row with its WizardSession ({ ..., wizardSession: { sessionId, data } }), exported read-only.
 * - policyFile: the deployment's spend policy JSON. manifestFile: [{ step, asset_id, wire_sha, receipt_sha, bytes_sha, bytes }].
 * - objectsDir: each receipt's bytes as downloaded from the private bucket, named by its asset id or its bytes sha256 (optionally + .json).
 * Writes outDir/REPLAY-RESULT.json (safe fields) and outDir/REPLAY-ERROR.txt (the full local error chain with stacks).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ReplayEvidenceRefused, replayEngineOrderReceipts, type ReplayReceipt } from '../lib/engine-site/receipt-replay';

type Input = { orderId: string; qa: { parentId: string; origin: string }; expected: { authoritySha256: string; policySha256: string };
  orderFile: string; policyFile: string; manifestFile: string; objectsDir: string; outDir: string };
type ManifestRow = { step: string; asset_id: string; wire_sha: string; receipt_sha: string; bytes_sha: string; bytes: string | number };

function errorChain(error: unknown) {
  const lines: string[] = [], seen = new Set<unknown>();
  for (let current = error, depth = 0; current !== undefined && depth < 8 && !seen.has(current); depth += 1) {
    seen.add(current);
    if (current instanceof Error) {
      lines.push(`[${depth}] ${current.name}${(current as { code?: unknown }).code !== undefined ? ` code=${String((current as { code?: unknown }).code)}` : ''}: ${current.message}`);
      lines.push(...(current.stack ?? '').split('\n').slice(1, 14));
      current = (current as { cause?: unknown }).cause;
    } else { lines.push(`[${depth}] ${typeof current}: ${String(current)}`); break; }
  }
  return lines.join('\n');
}

async function main() {
  const inputPath = process.argv[2];
  if (!inputPath) throw Error('usage: engine-site-replay-order.ts <input.json>');
  const base = path.dirname(path.resolve(inputPath));
  const at = (file: string) => path.resolve(base, file);
  const input = JSON.parse(readFileSync(inputPath, 'utf8')) as Input;
  const manifest = JSON.parse(readFileSync(at(input.manifestFile), 'utf8')) as ManifestRow[];
  const receipts: ReplayReceipt[] = manifest.map(row => ({ step: row.step, assetId: row.asset_id, wireSha256: row.wire_sha,
    receiptSha256: row.receipt_sha, bytesSha256: row.bytes_sha, bytes: Number(row.bytes) }));
  // A dashboard download may add a .json suffix; the bytes are still checked against the manifest.
  const objectFile = (receipt: ReplayReceipt) => [receipt.assetId, receipt.bytesSha256].flatMap(name => [name, `${name}.json`])
    .map(name => path.join(at(input.objectsDir), name)).find(existsSync);
  const outcome = await replayEngineOrderReceipts({
    orderId: input.orderId, qa: input.qa, expected: input.expected, receipts,
    order: JSON.parse(readFileSync(at(input.orderFile), 'utf8')),
    policy: JSON.parse(readFileSync(at(input.policyFile), 'utf8')),
    readObject: async receipt => {
      const file = objectFile(receipt);
      if (!file) throw new ReplayEvidenceRefused(`receipt_object_missing:${receipt.step}`);
      return readFileSync(file);
    },
  });
  const { error, ...safe } = outcome as typeof outcome & { error?: unknown };
  const result = { version: 'engine-receipt-replay-result/v1', orderId: input.orderId, recordedAt: new Date().toISOString(), ...safe };
  writeFileSync(path.join(at(input.outDir), 'REPLAY-RESULT.json'), JSON.stringify(result, null, 2) + '\n');
  if (error !== undefined) writeFileSync(path.join(at(input.outDir), 'REPLAY-ERROR.txt'), errorChain(error) + '\n');
  console.log(JSON.stringify(result));
  process.exitCode = outcome.status === 'evidence_refused' ? 2 : 0;
}

main().catch(error => { console.error(errorChain(error)); process.exitCode = 1; });
