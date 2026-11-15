import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import type { PrismaClient } from '@prisma/client';
import { handleEngineBookStatus } from '../reader-http';
import { ENGINE_QA_FAKE_PROVIDER, ENGINE_QA_SESSION_ID, engineQaFakePaymentId } from '../qa-order-policy';
import { syntheticEngineQaEnv, syntheticQaOrigin } from './synthetic-order';

const saved = vi.hoisted(() => ({ order: vi.fn(), book: vi.fn() }));
vi.mock('../personal-jobs', () => ({ loadEngineOrderSnapshot: saved.order }));
vi.mock('../reader', async load => {
  const reader = await load<typeof import('../reader')>();
  return { ...reader, loadEngineReaderBook: saved.book };
});

const orderId = 'synthetic_order';
const parentId = 'synthetic_parent';

function setup(patch: Record<string, unknown> = {}) {
  for (const [key, value] of Object.entries({ ...syntheticEngineQaEnv(), ENGINE_SITE_QA_PAYMENT: 'fake' }))
    vi.stubEnv(key, value);
  saved.order.mockResolvedValue({ snapshot: { ownerId: parentId }, order: {
    id: orderId, userId: parentId, selectedVoice: 'dad_v2', wizardSession: { sessionId: ENGINE_QA_SESSION_ID },
    status: 'needs_human_qa', deliveryHoldReason: 'engine_site_hold:operator_review', paymentProvider: ENGINE_QA_FAKE_PROVIDER,
    paymentId: engineQaFakePaymentId(orderId), paymeTransactionId: null, ...patch,
  } });
  saved.book.mockResolvedValue({ book: { pdf: { assetId: 'synthetic_pdf' } }, bookSha256: 'synthetic_digest' });
  const request = new NextRequest(syntheticQaOrigin + '/api/engine-site/v1/orders/' + orderId);
  return (operatorIds: readonly string[], actor = parentId, ready = false) => handleEngineBookStatus(request, orderId, {
    db: {} as PrismaClient, enabled: true, parent: async () => ({ id: actor }),
    operatorIds, storage: () => ({} as never), familyReady: async () => ready,
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

describe('QA Wizard order status', () => {
  it('links the QA parent to review only when they are also an allowlisted operator', async () => {
    const status = setup();
    expect(await (await status([parentId])).json()).toMatchObject({
      status: 'awaiting_review', reviewUrl: '/personal/review/synthetic_order', readerUrl: null, pdfUrl: null,
    });
    expect(await (await status([])).json()).toEqual({ id: orderId, status: 'awaiting_review', readerUrl: null, pdfUrl: null });
    expect((await status(['other_parent'], 'other_parent')).status).toBe(404);
  });

  it('keeps the normal Reader link after acceptance and never offers it for an infrastructure hold', async () => {
    const status = setup();
    expect(await (await status([parentId], parentId, true)).json()).toMatchObject({
      status: 'ready', readerUrl: '/personal/book/synthetic_order',
    });
    const held = setup({ deliveryHoldReason: 'engine_site_hold:infrastructure' });
    saved.book.mockRejectedValue(Error('no_materialized_book'));
    expect(await (await held([parentId])).json()).toMatchObject({
      status: 'awaiting_review', reviewUrl: '/personal/review/synthetic_order', readerUrl: null,
    });
  });

  it('reports a terminal frame failure without a Reader or operator release link', async () => {
    const status = setup({ status: 'failed', deliveryHoldReason: 'engine_site_hold:failed' });
    saved.book.mockRejectedValue(Error('no_materialized_book'));
    expect(await (await status([parentId])).json()).toEqual({ id: orderId, status: 'failed', readerUrl: null, pdfUrl: null });
  });

  it.each([{ paymentProvider: 'payme' }, { paymentId: 'qa_fake:different_order' }, { deliveryHoldReason: 'unrelated_hold' }])(
    'does not disclose a review link for a different payment or hold (%o)', async patch => {
      const status = setup(patch);
      expect(await (await status([parentId])).json()).toEqual({ id: orderId, status: 'preparing', readerUrl: null, pdfUrl: null });
    },
  );
});
