import { notFound } from 'next/navigation';
import { engineQaScope } from '@/lib/engine-site/qa-order-policy';
import { QaAttemptsView } from './attempts';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'ניסיונות האיור | גיבורים קטנים', robots: { index: false, follow: false }, referrer: 'no-referrer' };

/** QA Preview only. The data route enforces the QA parent / operator session itself; this page only renders it. */
export default async function QaAttemptsPage({ params }: { params: Promise<{ orderId: string }> }) {
  if (!engineQaScope() || process.env.VERCEL_ENV === 'production') notFound();
  return <QaAttemptsView orderId={(await params).orderId} />;
}
