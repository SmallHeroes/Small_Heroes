import 'server-only';
import type { PrismaClient } from '@prisma/client';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { enforceRateLimit } from '@/lib/request-security';
import { parseEngineCheckpoint } from './durable-worker';
import { assetBytesSha256, loadEnginePrivateAsset, readEnginePrivateBytes } from './private-assets';
import type { EnginePrivateStorage } from './private-storage';
import { ENGINE_QA_FAKE_PROVIDER, engineOrderPaymentAccepted, engineQaScope } from './qa-order-policy';
import { readQaSettledResult } from './qa-storyboard-reviews';
import { engineOperatorIds } from './reader';

/**
 * QA-only "drawing attempts" view (Guy 12/01: "תבנה את העמוד"): for a fictional QA order, every page's drawing attempts, INCLUDING the
 * ones the review rejected, with the review's checks, the identity result and which attempt the book uses. Read-only diagnostics; it
 * grants nothing and never reaches a customer:
 * - the protected QA Preview only (engineQaScope, its exact origin; never production);
 * - a fake-payment QA order (qa_fake, accepted fake payment);
 * - the signed-in QA parent or a configured engine operator;
 * - images only for this order's own page-drawing steps (page_N_k), re-verified from the bound receipt like the readmission check.
 * Works while the order is still generating: it shows what is settled so far.
 */
type Env = Readonly<Record<string, string | undefined>>;
export type QaAttemptsPorts = {
  db: PrismaClient;
  storage: () => EnginePrivateStorage;
  parent: (req: NextRequest) => Promise<{ id: string } | null>;
  operatorIds?: () => string[];
  env?: Env;
};
const headers = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' };
const PAGE_STEP = /^page_([0-8])_(\d{1,2})$/;
export const QA_ATTEMPTS_API = '/api/engine-site/v1/qa/attempts';

type Checkpoint = ReturnType<typeof parseEngineCheckpoint>;
type Gate = { ok: true; checkpoint: Checkpoint; orderStatus: string } | { ok: false; status: 401 | 403 | 404; error: string };

/** Every gate before any storage read. 404 = not a QA surface / not a QA order; 401 = no session; 403 = another account. */
export async function qaAttemptsGate(req: NextRequest, orderId: string, ports: QaAttemptsPorts): Promise<Gate> {
  const env = ports.env ?? process.env;
  const qa = engineQaScope(env);
  if (!qa || env.VERCEL_ENV === 'production' || env.ENGINE_SITE_ENVIRONMENT === 'production' || req.nextUrl.origin !== qa.origin ||
      !/^[A-Za-z0-9_-]{1,120}$/.test(orderId)) return { ok: false, status: 404, error: 'not_found' };
  let user: { id: string } | null;
  try { user = await ports.parent(req); } catch { return { ok: false, status: 404, error: 'not_found' }; }
  if (!user) return { ok: false, status: 401, error: 'sign_in_required' };
  if (user.id !== qa.parentId && !(ports.operatorIds ?? (() => engineOperatorIds(env)))().includes(user.id))
    return { ok: false, status: 403, error: 'not_qa_reviewer' };
  const order = await ports.db.order.findUnique({ where: { id: orderId }, include: { wizardSession: true, generationJob: true } });
  if (!order || order.paymentProvider !== ENGINE_QA_FAKE_PROVIDER || !engineOrderPaymentAccepted(order, order.wizardSession?.sessionId, env) ||
      !order.generationJob) return { ok: false, status: 404, error: 'not_found' };
  let checkpoint: Checkpoint;
  try { checkpoint = parseEngineCheckpoint(order.generationJob.pipelineCache); } catch { return { ok: false, status: 404, error: 'not_found' }; }
  if (checkpoint.authority.orderId !== orderId) return { ok: false, status: 404, error: 'not_found' };
  return { ok: true, checkpoint, orderStatus: String(order.status) };
}

// The review answer, read leniently for display (the engine itself validates it strictly when it decides).
const reviewChecks = z.object({ checks: z.array(z.object({ category: z.string(), verdict: z.string(), observation: z.string().optional(),
  correction: z.string().optional(), issues: z.array(z.object({ impact: z.string(), requirement: z.string(), note: z.string() }).passthrough()).optional() })
  .passthrough()) }).passthrough();
const savedPageShape = z.object({ pageNumber: z.number(), status: z.string().optional(), attempts: z.array(z.object({
  attempt: z.number(), status: z.string(), error: z.string().optional(),
  candidate: z.object({ imageName: z.string(), imageSha: z.string() }).passthrough().nullable(),
  assessment: z.object({ findings: z.array(z.object({ category: z.string(), verdict: z.string(), impact: z.string(), requirement: z.string(),
    note: z.string() }).passthrough()) }).passthrough().nullable().optional(),
  identity: z.object({ status: z.string(), resemblanceScore: z.number().nullable().optional(), threshold: z.number().optional(),
    reasonCode: z.string().optional() }).passthrough().nullable().optional(),
}).passthrough()), chosen: z.object({ candidate: z.object({ imageName: z.string() }).passthrough() }).passthrough().nullable().optional() }).passthrough();

export type QaAttemptCheck = { category: string; verdict: string; observation: string; correction: string;
  issues: { impact: string; requirement: string; note: string }[] };
export type QaAttempt = {
  step: string; attempt: number; imageUrl: string | null;
  /** The review's own checks (every category; pass included), first answer and, when the engine re-asked, the recheck. */
  review: { step: string; checks: QaAttemptCheck[] }[];
  /** The engine's decision for a finished page: qa_supported, held, review_unusable, ... (null while the page is still being drawn). */
  status: string | null; error: string | null;
  findings: { category: string; verdict: string; impact: string; requirement: string; note: string }[] | null;
  identity: { status: string; score: number | null; threshold: number | null; reason: string | null } | null;
  chosen: boolean;
};
export type QaAttemptsPage = { pageNumber: number; complete: boolean; status: string | null; attempts: QaAttempt[] };
export type QaAttemptsPayload = { orderId: string; orderStatus: string; phase: string; pages: QaAttemptsPage[] };

async function readSavedPage(db: PrismaClient, storage: () => EnginePrivateStorage, orderId: string, cp: Checkpoint, pageNumber: number) {
  const id = cp.outputs[`native_page_${pageNumber}`];
  if (!id) return null;
  try {
    const asset = await loadEnginePrivateAsset(db, id);
    if (asset.orderId !== orderId || asset.ownerId !== cp.ownerId || asset.draftId !== cp.draftId || asset.kind !== 'receipt') return null;
    const parsed = savedPageShape.safeParse(JSON.parse((await readEnginePrivateBytes(storage(), asset)).toString('utf8')));
    return parsed.success && parsed.data.pageNumber === pageNumber ? parsed.data : null;
  } catch { return null; }
}
async function readReview(db: PrismaClient, storage: () => EnginePrivateStorage, orderId: string, cp: Checkpoint, step: string) {
  if (!cp.calls[step]?.settled) return null;
  const result = await readQaSettledResult(db, storage, orderId, cp, step);
  const parsed = reviewChecks.safeParse(result?.output);
  if (!parsed.success) return null;
  return { step, checks: parsed.data.checks.map(c => ({ category: c.category, verdict: c.verdict, observation: c.observation ?? '',
    correction: c.correction ?? '', issues: (c.issues ?? []).map(i => ({ impact: i.impact, requirement: i.requirement, note: i.note })) })) };
}
async function readIdentity(db: PrismaClient, storage: () => EnginePrivateStorage, orderId: string, cp: Checkpoint, step: string) {
  if (!cp.calls[step]?.settled) return null;
  const out = (await readQaSettledResult(db, storage, orderId, cp, step))?.output as Record<string, unknown> | undefined;
  if (!out || typeof out !== 'object' || typeof out.status !== 'string') return null;
  return { status: out.status, score: typeof out.resemblanceScore === 'number' ? out.resemblanceScore : null,
    threshold: typeof out.threshold === 'number' ? out.threshold : null, reason: typeof out.reasonCode === 'string' ? out.reasonCode : null };
}

/** The per-page attempts of a gated order: everything settled so far, in drawing order. */
export async function readQaAttempts(db: PrismaClient, storage: () => EnginePrivateStorage, orderId: string, cp: Checkpoint,
  orderStatus: string): Promise<QaAttemptsPayload> {
  const byPage = new Map<number, { step: string; attempt: number }[]>();
  for (const step of Object.keys(cp.calls)) {
    const m = PAGE_STEP.exec(step); if (!m) continue;
    const list = byPage.get(Number(m[1])) ?? []; list.push({ step, attempt: Number(m[2]) }); byPage.set(Number(m[1]), list);
  }
  const pages: QaAttemptsPage[] = [];
  for (const pageNumber of [...byPage.keys()].sort((a, b) => a - b)) {
    const saved = await readSavedPage(db, storage, orderId, cp, pageNumber);
    const chosenName = saved?.chosen?.candidate.imageName ?? null;
    const attempts: QaAttempt[] = [];
    for (const { step, attempt } of byPage.get(pageNumber)!.sort((a, b) => a.attempt - b.attempt)) {
      const record = saved?.attempts.find(a => a.candidate?.imageName === `${step}.png`);
      const review = (await Promise.all([`${step}_qa`, `${step}_qa2`].map(s => readReview(db, storage, orderId, cp, s))))
        .filter((r): r is NonNullable<typeof r> => r !== null);
      const identity = record?.identity ? { status: record.identity.status, score: record.identity.resemblanceScore ?? null,
        threshold: record.identity.threshold ?? null, reason: record.identity.reasonCode ?? null }
        : await readIdentity(db, storage, orderId, cp, `${step}_identity`);
      attempts.push({ step, attempt, imageUrl: cp.calls[step]?.settled ? `${QA_ATTEMPTS_API}/${encodeURIComponent(orderId)}/image/${step}` : null,
        review, status: record?.status ?? null, error: record?.error ?? null,
        findings: record?.assessment ? record.assessment.findings.map(f => ({ category: f.category, verdict: f.verdict, impact: f.impact,
          requirement: f.requirement, note: f.note })) : null,
        identity, chosen: chosenName === `${step}.png` });
    }
    pages.push({ pageNumber, complete: !!saved, status: saved?.status ?? null, attempts });
  }
  return { orderId, orderStatus, phase: String(cp.phase), pages };
}

/** One page drawing's exact bytes, re-verified from its bound receipt (and, for a finished page, its recorded candidate hash). */
export async function readQaAttemptImage(db: PrismaClient, storage: () => EnginePrivateStorage, orderId: string, cp: Checkpoint, step: string) {
  const m = PAGE_STEP.exec(step);
  if (!m || !cp.calls[step]?.settled) return null;
  const result = await readQaSettledResult(db, storage, orderId, cp, step);
  const raw = result?.raw as { data?: { b64_json?: unknown }[] } | undefined, output = result?.output as { b64?: unknown } | undefined;
  if (!result?.usable || typeof output?.b64 !== 'string' || raw?.data?.length !== 1 || raw.data[0].b64_json !== output.b64) return null;
  const bytes = Buffer.from(output.b64, 'base64');
  const saved = await readSavedPage(db, storage, orderId, cp, Number(m[1]));
  const record = saved?.attempts.find(a => a.candidate?.imageName === `${step}.png`);
  if (record?.candidate && assetBytesSha256(bytes) !== record.candidate.imageSha) return null;
  return bytes;
}

export async function handleQaAttempts(req: NextRequest, orderId: string, ports: QaAttemptsPorts) {
  const limited = enforceRateLimit(req, { namespace: 'engine-site-qa-attempts', limit: 60, windowMs: 60_000 });
  if (limited) return limited;
  const gate = await qaAttemptsGate(req, orderId, ports);
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status, headers });
  try {
    const payload = await readQaAttempts(ports.db, ports.storage, orderId, gate.checkpoint, gate.orderStatus);
    console.info(JSON.stringify({ event: 'engine_qa_attempts', outcome: 'ok', pages: payload.pages.length }));
    return NextResponse.json(payload, { headers });
  } catch {
    console.info(JSON.stringify({ event: 'engine_qa_attempts', outcome: 'failed' }));
    return NextResponse.json({ error: 'unavailable' }, { status: 503, headers });
  }
}

export async function handleQaAttemptImage(req: NextRequest, orderId: string, step: string, ports: QaAttemptsPorts) {
  const limited = enforceRateLimit(req, { namespace: 'engine-site-qa-attempts-image', limit: 200, windowMs: 60_000 });
  if (limited) return limited;
  const gate = await qaAttemptsGate(req, orderId, ports);
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status, headers });
  const bytes = PAGE_STEP.test(step) ? await readQaAttemptImage(ports.db, ports.storage, orderId, gate.checkpoint, step).catch(() => null) : null;
  if (!bytes) return NextResponse.json({ error: 'not_found' }, { status: 404, headers });
  return new NextResponse(new Uint8Array(bytes), { headers: { ...headers, 'Content-Type': 'image/png', 'X-Content-Type-Options': 'nosniff' } });
}
