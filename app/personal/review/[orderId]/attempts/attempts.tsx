'use client';
import { useEffect, useState } from 'react';
import type { QaAttempt, QaAttemptsPayload } from '@/lib/engine-site/qa-attempts';

const statusLabels: Record<string, string> = {
  qa_supported: 'עבר', held: 'נפסל', review_unusable: 'הביקורת לא שמישה', identity_unusable: 'בדיקת הזהות לא שמישה',
  ineligible_safety: 'נפסל (בטיחות)', review_invalid: 'ביקורת לא תקינה', unavailable: 'לא זמין',
};
const verdictLabels: Record<string, string> = { pass: 'תקין', defect: 'פגם', uncertain: 'לא ודאי' };
const identityReasons: Record<string, string> = {
  same_child: 'אותו ילד', below_threshold: 'דמיון מתחת לסף', different_child: 'ילד אחר', multiple_children: 'יותר מילד אחד',
  candidate_missing: 'אין ילד בציור', subject_not_assessable: 'הפנים לא ניתנות להערכה (קטנות או מוסתרות)', uncertain: 'הבודק לא בטוח',
};
const holdLabels: Record<string, string> = {
  unusable_evidence: 'אין ראיות שמישות (הביקורת או בדיקת הזהות לא הסתיימו)', unsafe_or_invalid: 'לא בטוח או לא תקין',
  identity: 'זהות הילד לא אומתה', protected_finding: 'ממצא מוגן (אנטומיה, דמות או קנה מידה)',
  no_confirmed_defect: 'לא אושר, גם בלי פגם מאומת', edit_exhausted: 'התיקון מוצה',
};

/** live: the run is still drawing this page (otherwise an attempt without a review will not get one on this run). */
function verdictOf(a: QaAttempt, live: boolean): { text: string; ok: boolean | null } {
  if (a.draw === 'unavailable') return { text: 'הציור נכשל (לא התקבלה תמונה)', ok: false };
  if (a.status) return { text: statusLabels[a.status] ?? a.status, ok: a.status === 'qa_supported' };
  const last = a.review[a.review.length - 1];
  if (!last) return { text: a.draw === 'drawing' ? (live ? 'בציור' : 'הציור לא הסתיים') : live ? 'ממתין לביקורת' : 'לא נבדק בריצה הזו', ok: null };
  const bad = last.checks.some(c => c.verdict !== 'pass');
  return { text: bad ? 'נמצאו ממצאים' : 'כל הבדיקות תקינות', ok: !bad };
}

function Attempt({ a, live, onOpen }: { a: QaAttempt; live: boolean; onOpen: (url: string) => void }) {
  const v = verdictOf(a, live);
  const border = a.chosen ? '#1a7f37' : a.heldCandidate ? '#b3261e' : '#ddd';
  return <figure style={{ margin: 0, width: 280, flex: '0 0 auto', border: `3px solid ${border}`, borderRadius: 8, padding: 8 }}>
    {a.imageUrl ? <button type="button" onClick={() => onOpen(a.imageUrl!)} style={{ padding: 0, border: 0, background: 'none', cursor: 'zoom-in' }}>
      <img src={a.imageUrl} alt={`ניסיון ${a.attempt + 1}`} loading="lazy" style={{ width: '100%', height: 'auto', display: 'block' }} />
    </button> : <p>{a.draw === 'unavailable' ? 'אין תמונה: הציור הסתיים בלי תמונה שמישה' : live ? 'אין תמונה עדיין' : 'אין תמונה'}</p>}
    <figcaption>
      <p style={{ fontWeight: 700, color: v.ok === null ? '#555' : v.ok ? '#1a7f37' : '#b3261e', margin: '6px 0' }}>
        ניסיון {a.attempt + 1} · {v.text}{a.chosen ? ' · נבחר לספר' : ''}{a.heldCandidate ? ' · הציור שעליו נעצר העמוד' : ''}
      </p>
      {a.identity && <p style={{ margin: '4px 0' }}>זהות: {a.identity.status}{a.identity.score !== null ? ` · ${a.identity.score.toFixed(2)}` : ''}
        {a.identity.threshold !== null ? ` (סף ${a.identity.threshold})` : ''}
        {a.identity.reason && <> · {identityReasons[a.identity.reason] ?? ''} <bdi dir="ltr">{a.identity.reason}</bdi></>}</p>}
      {a.error && <p dir="ltr" style={{ margin: '4px 0' }}><bdi>{a.error}</bdi></p>}
      {a.findings && a.findings.length > 0 && <details open={!a.chosen}>
        <summary>ממצאי המנוע ({a.findings.length})</summary>
        <ul style={{ paddingInlineStart: 18 }}>{a.findings.map((f, i) => <li key={i}>
          <strong>{f.impact}</strong> · {verdictLabels[f.verdict] ?? f.verdict} · <bdi>{f.category}</bdi><br />
          <bdi dir="auto">{f.requirement}</bdi><br /><bdi dir="auto">{f.note}</bdi>
        </li>)}</ul>
      </details>}
      {a.review.map(r => <details key={r.step}>
        <summary>{r.step.endsWith('_qa2') ? 'ביקורת חוזרת' : 'הביקורת'} · {r.checks.filter(c => c.verdict !== 'pass').length} מתוך {r.checks.length} לא תקינות</summary>
        <ul style={{ paddingInlineStart: 18 }}>{r.checks.map((c, i) => <li key={i} style={{ color: c.verdict === 'pass' ? '#555' : 'inherit' }}>
          <strong><bdi>{c.category}</bdi> · {verdictLabels[c.verdict] ?? c.verdict}</strong>
          {c.verdict !== 'pass' && <>
            {c.observation && <><br /><bdi dir="auto">{c.observation}</bdi></>}
            {c.issues.map((issue, j) => <div key={j} style={{ marginTop: 4 }}><em>{issue.impact}</em> · <bdi dir="auto">{issue.requirement}</bdi>: <bdi dir="auto">{issue.note}</bdi></div>)}
            {c.correction && <><br /><small>תיקון מוצע: <bdi dir="auto">{c.correction}</bdi></small></>}
          </>}
        </li>)}</ul>
      </details>)}
    </figcaption>
  </figure>;
}

export function QaAttemptsView({ orderId }: { orderId: string }) {
  const [data, setData] = useState<QaAttemptsPayload | null>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void fetch(`/api/engine-site/v1/qa/attempts/${encodeURIComponent(orderId)}`, { cache: 'no-store' }).then(async res => {
      if (!live) return;
      if (res.ok) setData(await res.json());
      else setError(res.status === 401 ? 'יש להתחבר בחשבון ההורה של הבדיקה.' : res.status === 403 ? 'החשבון הזה אינו חשבון הבדיקה.' : 'אין ניסיונות להצגה עבור ההזמנה הזו.');
    }).catch(() => live && setError('הטעינה נכשלה. אפשר לרענן.'));
    return () => { live = false; };
  }, [orderId]);
  return <main dir="rtl" style={{ maxWidth: 1400, margin: '2rem auto', padding: 16, fontFamily: 'system-ui, sans-serif' }}>
    <h1>ניסיונות האיור</h1>
    <p>תצוגת בדיקה פרטית: כל ניסיון ציור לכל עמוד, כולל אלה שנפסלו, עם מה שהביקורת כתבה. מסגרת ירוקה = האיור שנבחר לספר. מסגרת אדומה = הציור שעליו נעצר העמוד.</p>
    {error && <p role="alert">{error}</p>}
    {!data && !error && <p>טוען…</p>}
    {data && <QaAttemptsPages data={data} onOpen={setOpen} />}
    {open && <div role="dialog" onClick={() => setOpen(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.8)', display: 'grid',
      placeItems: 'center', cursor: 'zoom-out', zIndex: 10 }}>
      <img src={open} alt="" style={{ maxWidth: '95vw', maxHeight: '95vh' }} />
    </div>}
  </main>;
}

/** The loaded payload's pages (pure; rendered by the view and by its display test). */
export function QaAttemptsPages({ data, onOpen }: { data: QaAttemptsPayload; onOpen: (url: string) => void }) {
  return <>
    <p>מצב ההזמנה: {data.orderStatus} · שלב: {data.phase} · {data.pages.length} עמודים עם ניסיונות</p>
    {data.pages.map(page => {
      const live = page.state === 'in_progress' && data.drawing;
      return <section key={page.pageNumber} style={{ paddingBlock: 16, borderBlockStart: '1px solid #ddd' }}>
        <h2>{page.pageNumber ? `עמוד ${page.pageNumber}` : 'כריכה'}
          {page.state === 'stopped' ? ' · נעצר' : page.state === 'in_progress' ? (live ? ' · בתהליך' : ' · לא הושלם בריצה הזו') : ''}</h2>
        {page.hold && <div role="note" style={{ border: '2px solid #b3261e', borderRadius: 8, padding: '8px 12px', marginBlockEnd: 12 }}>
          <p style={{ margin: '0 0 4px', fontWeight: 700 }}>הספר נעצר בעמוד הזה: {holdLabels[page.hold.reason] ?? <bdi>{page.hold.reason}</bdi>}</p>
          <p style={{ margin: '0 0 4px' }}>{page.hold.attempts} ציורים
            {page.hold.rechecked ? ' · הביקורת נשאלה שוב' : ''}
            {page.hold.reviewEndedAtOutputLimit ? ' · הביקורת נחתכה במגבלת האורך' : ''}
            {page.hold.reviewBudgetExhausted ? ' · תקציב הביקורת נגמר' : ''}
            {page.hold.correctionBudgetExhausted ? ' · תקציב התיקון נגמר' : ''}
            {page.hold.candidateSha ? '' : ' · אין ציור מועמד'}</p>
          {page.hold.requirements.length > 0 && <p dir="ltr" style={{ margin: 0 }}>{page.hold.requirements.map(r => <bdi key={r} style={{ marginInlineEnd: 8 }}>{r}</bdi>)}</p>}
        </div>}
        <div style={{ display: 'flex', gap: 12, overflowX: 'auto', alignItems: 'flex-start' }}>
          {page.attempts.map(a => <Attempt key={a.step} a={a} live={live} onOpen={onOpen} />)}
        </div>
      </section>;
    })}
  </>;
}
