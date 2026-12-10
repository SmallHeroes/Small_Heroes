'use client';
import { useEffect, useState } from 'react';
import type { QaStoryboardIssue, QaStoryboardReview } from '@/lib/engine-site/qa-storyboard-reviews';
import type { QaStoryReading } from '@/lib/engine-site/qa-story-readings';
import type { SavedPageHold } from '@/lib/personal-wizard/saved-page-recovery-policy';
import type { FrameSweepRow } from '@/lib/personal-wizard/frame-review-sweep';
import type { BookDeferredFindings, BookStoryboardDeferred } from '@/lib/engine-site/book-deferred-findings';
const storyReviewTitle = 'ביקורת הטקסט עצרה את הספר';
const qualityHoldCopy: Partial<Record<string, { title: string; reason: string; reviewsExpected?: true }>> = {
  engine_story_preparation_refused: {
    title: 'כתיבת הסיפור נעצרה',
    reason: 'תשובת הכותב או העורך לא עברה את בדיקות המנוע.',
  },
  engine_story_reading_held: {
    title: storyReviewTitle, reason: 'אחת מביקורות הטקסט סימנה ממצא חוסם.', reviewsExpected: true,
  },
  engine_story_reading_invalid: {
    title: storyReviewTitle, reason: 'תשובת הביקורת השמורה לא עברה את בדיקת המבנה והסימוכין.', reviewsExpected: true,
  },
  engine_story_content_repair_refused: {
    title: storyReviewTitle, reason: 'התיקון הממוקד לא עמד בתנאים לעריכת התוכן. הפירוט הטכני מתאר את הסיבה.', reviewsExpected: true,
  },
  engine_story_comparison_retry_held: {
    title: 'ביקורת ההשוואה נעצרה', reason: 'תשובת ההשוואה נקטעה. הפירוט הטכני מציג אם הניסיון הנוסף נכשל, כבר נוצל או חרג מהתקציב הזמין.',
  },
  engine_storyboard_held: {
    title: 'לוח האיורים דורש תיקון', reason: 'הביקורת על לוח האיורים עצרה את ההזמנה.', reviewsExpected: true,
  },
  engine_storyboard_preparation_refused: {
    title: 'לוח האיורים נעצר בשלב ההכנה',
    reason: 'תכנון לוח האיורים או הכנת הביקורת לא עברו את בדיקות המנוע.',
  },
  engine_storyboard_packet_limit: {
    title: 'בקשת לוח האיורים גדולה מדי',
    reason: 'בקשת התכנון או הביקורת חרגה ממגבלת הגודל.',
  },
};
const readingLabels: Record<QaStoryReading['step'], string> = {
  story_final_review: 'ביקורת הסיפור הסופי', story_comparison: 'השוואה בין הטיוטה לעריכה',
  story_repair_final_review: 'ביקורת הסיפור אחרי התיקון', story_repair_comparison: 'השוואה לפני ואחרי תיקון התוכן',
  story_continuation_final_review: 'ביקורת הסיפור אחרי עריכת הרצף', story_continuation_comparison: 'השוואה לפני ואחרי עריכת הרצף',
};
const severityLabels: Record<string, string> = { blocking: 'חוסם', meaningful: 'משמעותי', polish: 'ליטוש' };
const kindLabels: Record<string, string> = { issue: 'בעיה', preference: 'העדפה', improvement: 'שיפור', remaining_problem: 'בעיה שנשארה', new_regression: 'נסיגה בעריכה' };
const finishedLabels: Record<string, string> = { breaks_requirement: 'הסיפור הסופי לא עומד בדרישה', requirement_still_met: 'הסיפור הסופי עדיין עומד בדרישה', not_applicable: 'לא רלוונטי' };
const impactLabels: Record<QaStoryboardIssue['impact'], string> = {
  safety: 'בטיחות', story: 'עלילה', identity: 'זהות', continuity: 'רצף', evidence: 'ביסוס בטקסט', detail: 'פרט משני',
};
const basisLabels: Record<NonNullable<QaStoryboardIssue['basis']>, string> = {
  contradiction: 'סתירה', unsupported: 'טענה לא מבוססת', inference: 'הסקה', setting: 'בחירת בימוי',
};
type PaymentCase={caseId:string;noticeSha256:string;code:string;createdAt:string};
export function PaymentNoticeList({cases,dismiss,disabled}:{cases:PaymentCase[];dismiss:(item:PaymentCase)=>void;disabled:boolean}){
 return cases.length?<section aria-label="התראות אימות תשלום"><h2>התראות אימות תשלום</h2><p>סגירת התראה מתעדת טיפול בלבד; היא אינה מאשרת תשלום או מסירת ספר.</p>
  <ul>{cases.map(item=><li key={item.caseId}>{item.createdAt} · {item.code} <button disabled={disabled} onClick={()=>dismiss(item)}>סגירת ההתראה עם הסיבה שנכתבה</button></li>)}</ul></section>:null;
}
type BookReview = { kind?: 'book'; paymentCases?:PaymentCase[]; bookSha256: string; previousDecisionSha256: string | null; policySha256: string;
  policy: { mode: 'required' | 'off' }; readiness: string; holdReason: string | null; previewUrl: string; pdfUrl: string;
  history: { actorId: string; decidedAt: string; decision: string; bookSha256: string; reason: string }[];
  deferredFindings?: BookDeferredFindings; storyboardDeferred?: BookStoryboardDeferred };
/** book-storyboard-deferred/v2: the held storyboard the finished book was drawn from (operator-only reviewer notes). */
export function StoryboardDeferredSection({ deferred }: { deferred?: BookStoryboardDeferred }) {
  if (!deferred || deferred.version === 'none') return null;
  if (deferred.version === 'unavailable') return <section aria-label="לוח האיורים"><h2>לוח האיורים</h2>
    <p>רשומת לוח האיורים של הספר לא נקראה או אינה של הלוח שהספר צויר ממנו. אין לראות בכך אישור שלוח האיורים עבר ביקורת.</p></section>;
  const legacy = deferred.version === 'book-storyboard-deferred/legacy';
  return <section aria-label="לוח האיורים"><h2>לוח האיורים</h2>
    {legacy
      ? <p>הספר נשמר לפני שנוספה רשומת לוח האיורים, ולכן מצב הלוח לא מאומת. {deferred.findingCount
        ? 'אלה הבדיקות שלא עברו בביקורת לוח האיורים השמורה של הספר; ייתכן שחלקן הערות שלא עצרו את הלוח.'
        : 'בביקורת השמורה לא נמצאו בדיקות שלא עברו, אבל אין לראות בכך אישור.'}</p>
      : <p>הספר צויר מלוח איורים שלא עבר את הביקורת שלו, לפי כלל ההמשך. הממצאים נשמרו בצד לטיפול אחרי שהספר קיים.</p>}
    {!legacy && deferred.boundRepairRefused && <p>התיקון האוטומטי של לוח האיורים נדחה, ולכן נשמר הלוח כפי שנבדק.</p>}
    <ul>{deferred.findings.map((finding, i) => <li key={i}>
      {finding.scope === 'book' ? 'כל הספר' : finding.pageNumber === 0 ? 'כריכה' : 'עמוד ' + finding.pageNumber}
      {' · '}{finding.verdict === 'contradiction' ? 'סתירה' : 'אי־ודאות'}{' · '}<bdi>{finding.observation}</bdi>
      {' '}<small>({finding.category})</small></li>)}</ul>
    {deferred.findingCount > deferred.findings.length && <p>מוצגים {deferred.findings.length} מתוך {deferred.findingCount} ממצאים.</p>}
  </section>;
}
const deliveryReasonLabels: Record<string, string> = {
  edit_exhausted: 'נמסר אחרי שניסיונות התיקון נוצלו', protected_finding: 'נמסר עם ממצא שהביקורת סימנה',
  identity: 'נמסר עם ממצא בדמיון לילד', no_confirmed_defect: 'נמסר בלי פגם מאומת', unusable_evidence: 'נמסר כשראיות הביקורת לא היו שמישות',
  unsafe_or_invalid: 'נמסר אחרי תשובת ביקורת לא תקינה',
};
/**
 * single-instance-review/v1 findings by their OWN certainty: a certain copy (single_instance, verdict defect), a suspicion
 * (possible_instance, or any uncertain one), and a duplicate finding saved without its certainty, which is never shown as certain.
 */
function DuplicateFindings({ residuals }: { residuals: { requirement: string; verdict: 'defect' | 'uncertain' | null }[] }) {
  const id = (r: { requirement: string }) => r.requirement.slice(r.requirement.indexOf(':') + 1);
  const duplicates = residuals.filter(r => /^(?:single|possible)_instance:/.test(r.requirement));
  // Exhaustive (Codex HOLD 396D8EC1 P2): certain only when the requirement AND the verdict say so; no saved verdict is "unknown";
  // every other duplicate citation (possible_instance, or a certain requirement with an uncertain verdict) is a suspicion.
  const isCertain = (r: typeof duplicates[number]) => r.requirement.startsWith('single_instance:') && r.verdict === 'defect';
  const certain = duplicates.filter(isCertain);
  const unknown = duplicates.filter(r => r.verdict === null);
  const suspected = duplicates.filter(r => r.verdict !== null && !isCertain(r));
  const names = (list: typeof duplicates) => [...new Set(list.map(id))].join(', ');
  return <>
    {certain.length > 0 && <p><strong>כפילות לא נפתרה:</strong> {names(certain)} מופיע/ה יותר מפעם אחת באיור שנמסר.</p>}
    {suspected.length > 0 && <p><strong>חשד לכפילות (לא ודאי):</strong> {names(suspected)} אולי מופיע/ה פעמיים. כדאי להסתכל.</p>}
    {unknown.length > 0 && <p><strong>ממצא כפילות בלי רמת ודאות שמורה:</strong> {names(unknown)}. כדאי להסתכל.</p>}
  </>;
}
/** book-deferred-findings/v1: what the finished book carried past its own gates, per page (operator-only reviewer notes). */
export function DeferredFindingsList({ findings }: { findings?: BookDeferredFindings }) {
  if (!findings) return null;
  if (findings.version === 'none') return <section aria-label="ממצאים שנשמרו בצד"><h2>ממצאים שנשמרו בצד</h2>
    <p>לא נשמר דוח ממצאים לאיורים בספר הזה.</p></section>;
  if (findings.version === 'unavailable') return <section aria-label="ממצאים שנשמרו בצד"><h2>ממצאים שנשמרו בצד</h2>
    <p>דוח הממצאים קיים אך לא נקרא. אין לראות בכך אישור שהאיורים נקיים.</p></section>;
  return <section aria-label="ממצאים שנשמרו בצד"><h2>ממצאים שנשמרו בצד</h2>
    {findings.pages.length === 0 ? <p>כל האיורים עברו ביקורת בלי ממצא שנשמר בצד.</p> : findings.pages.map(page =>
      <section key={page.pageNumber} style={{ paddingBlock: 12, borderBlockStart: '1px solid #ddd' }}>
        <h3>{page.pageNumber ? `עמוד ${page.pageNumber}` : 'כריכה'}</h3>
        <p>{page.status === 'qa_supported' ? 'עבר ביקורת' : 'נמסר עם ממצאים'}
          {page.deliveryReason && ` · ${deliveryReasonLabels[page.deliveryReason] ?? page.deliveryReason}`}
          {page.floor && ' · נמסר כרצפה: לא היה ניסיון עובר, נבחר הטוב מבין הניסיונות הבטוחים'}
          {page.attempt !== null && ` · ניסיון ${page.attempt + 1}`}
          {page.identityScore !== null && ` · דמיון לילד ${page.identityScore.toFixed(2)}`}
          {page.landmarkUnverified && ' · ציון דרך לא אומת'}{page.scaleTolerated && ' · גודל הדמות הנלווית נסבל'}</p>
        <DuplicateFindings residuals={page.residuals} />
        {page.residuals.length > 0 && <ul>{page.residuals.map((r, n) => <li key={n}>
          <bdi>{r.note}</bdi> <small>({r.impact ? impactLabels[r.impact as QaStoryboardIssue['impact']] ?? r.impact : ''}{r.category ? ` · ${r.category}` : ''})</small>
        </li>)}</ul>}
        {page.residualCount > page.residuals.length && <p>מוצגים {page.residuals.length} מתוך {page.residualCount} ממצאים.</p>}
      </section>)}
  </section>;
}
type StopDiagnosis={chain:{name:string;code?:string}[];at?:string};
/** The saved stop diagnosis (error classes, trusted constant codes, one source location): technical evidence for the operator, never a decision. */
function StopDiagnosisDetails({diagnosis}:{diagnosis?:StopDiagnosis|null}){
  if(!diagnosis?.chain?.length)return <p>לא נשמר פירוט טכני לעצירה הזאת.</p>;
  return <details><summary>פירוט טכני של העצירה</summary><ol dir="ltr">{diagnosis.chain.map((link,n)=><li key={n}>
    <bdi>{link.name}{link.code?` · ${link.code}`:''}</bdi></li>)}</ol>
    {diagnosis.at&&<p dir="ltr"><small><bdi>{diagnosis.at}</bdi></small></p>}</details>;
}
type InfrastructureReview={kind:'infrastructure';paymentCases?:PaymentCase[];holdSha256:string;canResume:boolean;resumeBlockedReason?:string|null;holdReason:string;code:string|null;caseId:string|null;
  qualityHoldDomain:'story'|'storyboard'|'illustration'|null;
  pageHold?: SavedPageHold;
  storyContinuationScope?: { firstPage: number; lastPage: number };
  coverContinuationAvailable?: boolean;
  appearanceContinuationAvailable?: boolean;
  storyReviewContinuationAvailable?: boolean;
  storyboardContinuationAvailable?: boolean;
  storyboardRepairContinuationAvailable?: boolean;
  sameOrderContinuationAvailable?: boolean;
  landmarkReviewContinuationAvailable?: boolean;
  frameReviewContinuationAvailable?: boolean;
  frameSweepAvailable?: boolean;
  diagnosis?:StopDiagnosis|null;
  storyboardReviews?: QaStoryboardReview[]; storyReadings?: QaStoryReading[]; actions:{result:{value:{actorId:string;decidedAt:string;action:string;reason:string}}}[]};
type PaymentProofReview={kind:'payment_proof';orderId:string;cases:PaymentCase[]};
type FrameDiagnosticReview = { kind: 'frame_diagnostic'; title: string; previewUrl: string; pdfUrl: string;
  paymentCases?: PaymentCase[]; pages: (FrameSweepRow & { imageUrl: string | null })[];
  repairAvailable?: true; repairReviews?: FrameSweepRow[] };
type Review=BookReview|InfrastructureReview|PaymentProofReview|FrameDiagnosticReview;
const pageHoldReasons: Record<SavedPageHold['reason'], string> = {
  unusable_evidence: 'ביקורת האיור לא סיפקה ראיות שאפשר להשתמש בהן.',
  unsafe_or_invalid: 'בדיקת הבטיחות או התאמת הראיות לדרישות לא עברה.',
  identity: 'זהות הדמות לא אומתה ברמת הביטחון הנדרשת.',
  protected_finding: 'נשאר ממצא מהותי שטיפול האיור האוטומטי אינו מוסמך לתקן.',
  no_confirmed_defect: 'נשאר ממצא שלא ניתן להכריע מהאיור השמור.',
  edit_exhausted: 'האיור לאחר התיקון לא עבר את הביקורת החוזרת.',
};
export function PersonalBookReview({ orderId }: { orderId: string }) {
  const [data, setData] = useState<Review | null>(null), [reason, setReason] = useState(''), [message, setMessage] = useState(''), [busy, setBusy] = useState(false);
  async function dismiss(item:PaymentCase){if(!reason.trim()||busy)return;setBusy(true);setMessage('');try{
   const res=await fetch(`/api/engine-site/v1/review/${encodeURIComponent(orderId)}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'dismiss_payment_notice',caseId:item.caseId,expectedNoticeSha256:item.noticeSha256,idempotencyKey:crypto.randomUUID(),reason})});
   if(!res.ok)throw Error('changed');setMessage('סגירת ההתראה תועדה. מצב התשלום והספר לא השתנה.');
   const fresh=await fetch(`/api/engine-site/v1/review/${encodeURIComponent(orderId)}`,{cache:'no-store'});setData(fresh.ok?await fresh.json():null);
  }catch{setMessage('אי אפשר לאשר את תוצאת סגירת ההתראה. יש לרענן ולקרוא את המצב השמור.');}finally{setBusy(false);}}
  const notices=<PaymentNoticeList cases={data?.kind==='payment_proof'?data.cases:data?.paymentCases??[]} dismiss={dismiss} disabled={busy||!reason.trim()}/>;
  useEffect(() => {
    const abort = new AbortController();
    fetch(`/api/engine-site/v1/review/${encodeURIComponent(orderId)}`, { cache: 'no-store', signal: abort.signal })
      .then(async r => { if (!r.ok) throw Error('denied'); setData(await r.json()); }).catch(() => { if (!abort.signal.aborted) setMessage('אין גישה לבדיקה, או שהספר טרם מוכן.'); });
    return () => abort.abort();
  }, [orderId]);
  async function continueQualityHold(action: 'continue_story' | 'continue_cover' | 'continue_appearance' | 'continue_story_review' | 'continue_storyboard' | 'continue_storyboard_repair' | 'continue_same_order' | 'continue_landmark_review' | 'continue_frame_review' | 'collect_illustration_diagnostics' | 'repair_illustration_targets') {
    const available = data?.kind === 'infrastructure' ? { continue_cover: data.coverContinuationAvailable, continue_story: data.storyContinuationScope,
      continue_appearance: data.appearanceContinuationAvailable, continue_story_review: data.storyReviewContinuationAvailable,
      continue_storyboard: data.storyboardContinuationAvailable, continue_storyboard_repair: data.storyboardRepairContinuationAvailable,
      continue_same_order: data.sameOrderContinuationAvailable, continue_landmark_review: data.landmarkReviewContinuationAvailable,
      continue_frame_review: data.frameReviewContinuationAvailable, collect_illustration_diagnostics: data.frameSweepAvailable,
      repair_illustration_targets: false } : undefined;
    if (busy || !(action === 'repair_illustration_targets' ? data?.kind === 'frame_diagnostic' && data.repairAvailable : available?.[action])) return;
    setBusy(true);
    const messages = { continue_cover: 'בודקים את הכריכה ואת הקבלות מההרצה הקודמת…',
      continue_story: 'בודקים את הטקסט ואת הקבלות מההרצה הקודמת…',
      continue_appearance: 'בודקים את התיאור ואת הקבלות לפני המשך האיורים…',
      continue_story_review: 'בודקים את הסיפור השמור ואת הקבלות לפני המשך הספר…',
      continue_storyboard: 'בודקים את הסיפור השמור ואת הקבלות לפני תכנון האיורים…',
      continue_storyboard_repair: 'בודקים את לוח האיורים השמור ואת הקבלות לפני תיקון הלוח…',
      continue_same_order: 'בודקים את כל הקבלות השמורות של ההזמנה לפני ההמשך…',
      continue_landmark_review: 'בודקים את האיור השמור ואת הקבלות לפני ביקורת חדשה…',
      continue_frame_review: 'בודקים את האיור המתוקן ואת הקבלות לפני ביקורת חדשה…',
      collect_illustration_diagnostics: 'בודקים את האיורים והקבלות ומכינים את העמודים החסרים…',
      repair_illustration_targets: 'בודקים את האיורים המקוריים ומעבירים לתיקון את העמודים שנבחרו…' };
    setMessage(messages[action]);
    try {
      const result = await fetch(`/api/engine-site/v1/review/${encodeURIComponent(orderId)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }),
      });
      if (!result.ok) throw Error('continuation_unavailable');
      window.location.assign(`/personal/orders/${encodeURIComponent(orderId)}`);
    } catch {
      setMessage('לא התקבל אישור שהתור התחיל. אפשר לבדוק את מצב ההזמנה ולנסות שוב את אותה פעולת המשך.');
    } finally { setBusy(false); }
  }
  async function act(decision: 'approve' | 'reject' | 'off' | 'required' | 'resume' | 'fail') {
    if (!data || data.kind==='payment_proof' || data.kind==='frame_diagnostic' || !reason.trim() || busy) return;
    // A terminal stop cannot be undone: it is sent only after an explicit `true` from the confirmation dialog; no dialog → no stop
    // (12/02 an order was failed by text pasted into the reason box; Codex F1 on db341c51: fail closed when confirm is unavailable).
    if (decision === 'fail') {
      const confirm = typeof window === 'undefined' ? undefined : window.confirm;
      if (typeof confirm !== 'function' || confirm.call(window, 'עצירה סופית: ההזמנה תועבר למסלול החזר ולא ניתן יהיה להמשיך אותה. לעצור?') !== true) return;
    }
    setBusy(true); setMessage('');
    const policy = decision === 'off' || decision === 'required';
    try {
      const res = await fetch(policy ? '/api/engine-site/v1/review-policy' : `/api/engine-site/v1/review/${encodeURIComponent(orderId)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idempotencyKey: crypto.randomUUID(), reason,
          ...(data.kind==='infrastructure'?{action:decision,expectedHoldSha256:data.holdSha256}:
            {expectedPolicySha256:data.policySha256,...(policy ? { mode: decision } : { decision, expectedBookSha256: data.bookSha256,
            expectedPreviousDecisionSha256: data.previousDecisionSha256 })}) }) });
      if (!res.ok) { setMessage('הפעולה נעצרה. יש לרענן ולבדוק את מצב הספר וההחלטות לפני ניסיון נוסף.'); return; }
      setMessage(decision==='resume'?'המשך העבודה תועד. ההזמנה חזרה לתור הרגיל ללא שינוי במונה או באישורי ההוצאה.':decision==='fail'?
        'העצירה תועדה וההזמנה הועברה למסלול ההחזר.':policy ? 'מדיניות בדיקת המפעיל עודכנה ותועדה. ההזמנות יעובדו במסלול האוטומטי הרגיל.' : decision === 'approve' ? 'האישור תועד. הספר יעבור שוב את שער הקבלה והמסירה.' : 'הדחייה תועדה והספר הועבר למסלול עצירה והחזר.');
      const fresh = await fetch(`/api/engine-site/v1/review/${encodeURIComponent(orderId)}`, { cache: 'no-store' });
      if (fresh.ok) setData(await fresh.json()); else if(decision==='resume'||decision==='fail')setData(null);
    } catch { setMessage('תוצאת הפעולה אינה ידועה. רעננו כדי לקרוא את הרשומה השמורה לפני פעולה נוספת.'); }
    finally { setBusy(false); }
  }
  if (data?.kind === 'frame_diagnostic') return <main dir="rtl" style={{ maxWidth: 920, margin: '3rem auto', padding: 24 }}>
    <h1>{data.title}</h1>
    <p>תצוגת בדיקה פרטית עם תוצאות הביקורת לכל העמודים.</p>
    <p><a href={data.previewUrl}>לרידר עם קריינות אבא</a>{' · '}<a href={data.pdfUrl}>להורדת PDF הבדיקה</a></p>
    {data.repairAvailable && <p><button disabled={busy} onClick={() => void continueQualityHold('repair_illustration_targets')}>לתקן רק את האיורים שסומנו</button></p>}
    <p role="status">{message}</p>
    {data.pages.map(row => <section key={row.pageNumber} style={{ paddingBlock: 20, borderBlockStart: '1px solid #ddd' }}>
      <h2>{row.pageNumber ? `עמוד ${row.pageNumber}` : 'כריכה'}</h2>
      <p>{row.status === 'qa_supported' ? 'עבר ביקורת' : 'נשמר עם ממצאים'}</p>
      {row.imageUrl ? <img src={row.imageUrl} alt={row.pageNumber ? `האיור של עמוד ${row.pageNumber}` : 'איור הכריכה'}
        loading="lazy" style={{ width: 'min(100%, 300px)', height: 'auto' }} /> :
        <p>התמונה ממתינה לראיית בטיחות שמאפשרת להציג אותה.</p>}
      {row.attempts.map(attempt => <details key={attempt.attempt} open={row.status !== 'qa_supported'}>
        <summary>ניסיון {attempt.attempt + 1}{attempt.identityScore !== null && ` · דמיון ${attempt.identityScore.toFixed(2)}`}</summary>
        {attempt.error && <p dir="ltr"><bdi>{attempt.error}</bdi></p>}
        {attempt.findings.length ? <ul>{attempt.findings.map((finding, index) => <li key={index}>
          <strong>{impactLabels[finding.impact as keyof typeof impactLabels] ?? finding.impact}</strong>{' · '}
          <bdi>{finding.requirement}</bdi>{' · '}<bdi>{finding.note}</bdi>
        </li>)}</ul> : <p>אין ממצאים מתועדים לניסיון.</p>}
      </details>)}
      {data.repairReviews?.filter(repair => repair.pageNumber === row.pageNumber).map(repair => <details key={repair.pageNumber}>
        <summary>תוצאת התיקון האחרון</summary>
        {repair.attempts.map(attempt => <div key={attempt.attempt}>
          {attempt.identityVerified === false && attempt.identityScore !== null && <p>בדיקת זהות הדמות לא עברה.</p>}
          {attempt.error && <p dir="ltr"><bdi>{attempt.error}</bdi></p>}
          {attempt.findings.map((finding, index) => <p key={index}><bdi>{finding.note}</bdi></p>)}
        </div>)}
      </details>)}
    </section>)}
  </main>;
  if(data?.kind==='payment_proof')return <main dir="rtl" style={{maxWidth:850,margin:'3rem auto',padding:24}}>
    <h1>אימות התשלום דורש בדיקה</h1><p>הספק או ההודעה החתומה לא עברו את בדיקת ההתאמה להזמנה. אין כאן אישור תשלום או הרשאה ליצירת ספר.</p>
    <p>יש לבדוק את הגדרות ערוץ התשלום ואת הרשומה המאומתת של הספק. הוכחה תקינה במסלול הרגיל תסגור התראות על ניסיון התשלום; התראה על חיוב נוסף דורשת טיפול מתועד נפרד.</p>
    <label>סיבה מתועדת לסגירת ההתראה <input value={reason} onChange={event=>setReason(event.target.value)}/></label>{notices}<p role="status">{message}</p><a href="/personal/review">חזרה לתור המפעיל</a>
  </main>;

  const holdCopy = data?.kind==='infrastructure' && data.code ? qualityHoldCopy[data.code] : undefined;
  if(data?.kind==='infrastructure' && data.qualityHoldDomain==='storyboard')return <main dir="rtl" style={{maxWidth:850,margin:'3rem auto',padding:24}}>
    <h1>{holdCopy?.title ?? 'לוח האיורים דורש בדיקה'}</h1>{notices}<p role="status">{message}</p>
    <p>{holdCopy?.reason ?? 'המנוע עצר בשלב לוח האיורים.'} חזרה על התוצאות השמורות תחזיר את אותה החלטה.</p>
    {data.appearanceContinuationAvailable && <p><button disabled={busy} onClick={() => void continueQualityHold('continue_appearance')}>
      להתאים את הדמות לתיאור ולהמשיך את הספר
    </button></p>}
    {data.storyboardContinuationAvailable && <p><button disabled={busy} onClick={() => void continueQualityHold('continue_storyboard')}>
      להמשיך את אותה הזמנה לתכנון האיורים
    </button></p>}
    {data.storyboardRepairContinuationAvailable && <p><button disabled={busy} onClick={() => void continueQualityHold('continue_storyboard_repair')}>
      להמשיך את אותה הזמנה לתיקון לוח האיורים
    </button></p>}
    {data.sameOrderContinuationAvailable && <p><button disabled={busy} onClick={() => void continueQualityHold('continue_same_order')}>
      להמשיך את אותה הזמנה מהקבלות השמורות
    </button></p>}
    {data.storyboardReviews?.length ? data.storyboardReviews.map(({step, findings}, index, reviews) =>
      <details key={step} open={index===reviews.length-1}>
        <summary>{'ביקורת ' + (index+1) + ' מתוך ' + reviews.length}</summary>
        {findings===null ? <p>ממצאי הביקורת השמורה אינם זמינים כרגע.</p>
          : findings.length ? <ul>{findings.map((finding, i) => <li key={i}>
            {finding.scope==='book' ? 'כל הספר' : finding.pageNumber===0 ? 'כריכה' : 'עמוד ' + finding.pageNumber}
            {' · '}{finding.verdict==='contradiction' ? 'סתירה' : 'אי־ודאות'}{' · '}{finding.observation}
            {finding.issues?.length ? <ul>{finding.issues.map((issue, issueIndex) => <li key={issueIndex}>
              <strong>סיווג הבודק</strong>{' · '}{impactLabels[issue.impact]}
              {issue.basis && <> · {basisLabels[issue.basis]}</>}
              {' · '}{issue.note}
              {issue.whyNotMaterial && <div>הנימוק של הבודק · {issue.whyNotMaterial}</div>}
              <small>מזהה הממצא · <bdi>{issue.ref}</bdi>
                {issue.citation && <> · סימוכין · <bdi>{issue.citation}</bdi></>}
              </small>
            </li>)}</ul> : <div>לא נשמר סיווג לממצא הזה.</div>}
          </li>)}</ul> : <p>בביקורת הזאת לא נרשמו סתירות או אי־ודאות.</p>}
      </details>) : holdCopy?.reviewsExpected && <p>ממצאי הביקורות השמורות אינם זמינים כרגע.</p>}
    <StopDiagnosisDetails diagnosis={data.diagnosis}/>
    <label>סיבת הפעולה <textarea value={reason} onChange={e=>setReason(e.target.value)} maxLength={500} rows={3}/></label>
    <p><button disabled={busy||!reason.trim()} onClick={()=>void act('fail')}>עצירה והעברה להחזר</button></p>
    <h2>פעולות מתועדות</h2><ol>{data.actions.map((r,n)=><li key={n}>{r.result.value.action} · {r.result.value.decidedAt} · {r.result.value.reason}</li>)}</ol>
  </main>;
  if(data?.kind==='infrastructure' && data.qualityHoldDomain==='story')return <main dir="rtl" style={{maxWidth:850,margin:'3rem auto',padding:24}}>
    <h1>{holdCopy?.title ?? 'הסיפור דורש בדיקה'}</h1>{notices}<p role="status">{message}</p>
    <p>{holdCopy?.reason ?? 'המנוע עצר בשלב הכנת הסיפור.'} העצירה קרתה לפני לוח האיורים. חזרה על התוצאות השמורות תחזיר את אותה החלטה.</p>
    {data.storyContinuationScope && <p><button disabled={busy} onClick={() => void continueQualityHold('continue_story')}>
      המשך מאושר לכפולות {data.storyContinuationScope.firstPage}–{data.storyContinuationScope.lastPage}
    </button></p>}
    {data.storyReadings?.length ? data.storyReadings.map(reading =>
      <details key={reading.step} open>
        <summary>{readingLabels[reading.step]}</summary>
        {reading.status==='unavailable' ? <p>הביקורת השמורה אינה זמינה כרגע.</p> :
         reading.status==='refused' ? <>
          <p><strong>המנוע פסל את התשובה הזאת</strong> ({reading.refusal}). אין בה החלטה: הממצאים שבה לא אומתו, ולכן לא מוצג אם הם חוסמים.</p>
          <details><summary>התשובה הגולמית שנפסלה (לעיון בלבד)</summary><pre dir="ltr" style={{whiteSpace:'pre-wrap'}}>{JSON.stringify(reading.raw,null,2)}</pre></details>
         </> : <>
          <p>{reading.summary}</p>
          {reading.citationCorrected && <p>הסימוכין בתשובה תוקנו פעם אחת לפני ההחלטה. מוצגים הסימוכין המתוקנים שעליהם התקבלה ההחלטה.</p>}
          {reading.findings.length ? <ul>{reading.findings.map((finding, i) => <li key={i}>
            <strong>{finding.blocks ? 'חוסם' : 'לא חוסם'}</strong>{' · '}{severityLabels[finding.severity] ?? finding.severity}
            {' · '}{kindLabels[finding.kind] ?? finding.kind}
            {finding.finishedStoryImpact && <> · {finishedLabels[finding.finishedStoryImpact]}</>}
            <div>{finding.criterion}</div><div>{finding.explanation}</div>
            <small>{[...finding.original.map(ref => ({ side: 'טיוטה', ref })), ...finding.revised.map(ref => ({ side: 'עריכה', ref }))].map(({ side, ref }, n) =>
              <span key={n}>{n ? ' · ' : ''}{side} עמוד {ref.pageNumber} „<bdi>{ref.quote}</bdi>“</span>)}</small>
          </li>)}</ul> : <p>בביקורת הזאת לא נרשמו ממצאים.</p>}
        </>}
      </details>) : holdCopy?.reviewsExpected && <p>ביקורות הטקסט השמורות אינן זמינות כרגע.</p>}
    <StopDiagnosisDetails diagnosis={data.diagnosis}/>
    <label>סיבת הפעולה <textarea value={reason} onChange={e=>setReason(e.target.value)} maxLength={500} rows={3}/></label>
    <p><button disabled={busy||!reason.trim()} onClick={()=>void act('fail')}>עצירה והעברה להחזר</button></p>
    <h2>פעולות מתועדות</h2><ol>{data.actions.map((r,n)=><li key={n}>{r.result.value.action} · {r.result.value.decidedAt} · {r.result.value.reason}</li>)}</ol>
  </main>;
  if(data?.kind==='infrastructure')return <main dir="rtl" style={{maxWidth:850,margin:'3rem auto',padding:24}}>
    <h1>{data.qualityHoldDomain === 'illustration' ? 'ביקורת האיור עצרה את הספר' : 'הזמנה שממתינה לטיפול בתקלת תשתית'}</h1>
    {notices}<p role="status">{message}</p>
    {data.storyReviewContinuationAvailable && <p><button disabled={busy} onClick={() => void continueQualityHold('continue_story_review')}>
      להמשיך את אותה הזמנה מהסיפור השמור
    </button></p>}
    {data.coverContinuationAvailable && <p><button disabled={busy} onClick={() => void continueQualityHold('continue_cover')}>
      ניסיון כריכה אחד מזווית חדשה
    </button></p>}
    {data.landmarkReviewContinuationAvailable && <p><button disabled={busy} onClick={() => void continueQualityHold('continue_landmark_review')}>
      בדיקה חדשה של האיור השמור והמשך הספר
    </button></p>}
    {data.frameReviewContinuationAvailable && <p><button disabled={busy} onClick={() => void continueQualityHold('continue_frame_review')}>
      ביקורת אחת על האיור המתוקן והמשך הספר
    </button></p>}
    {data.frameSweepAvailable && <p><button disabled={busy} onClick={() => void continueQualityHold('collect_illustration_diagnostics')}>
      השלמת האיורים והצגת הממצאים לכל הספר
    </button></p>}
    {/* The generic same-order chain parents on non-storyboard holds too (engine_worker_saved_result_unusable); the server decides. */}
    {data.sameOrderContinuationAvailable && <p><button disabled={busy} onClick={() => void continueQualityHold('continue_same_order')}>
      להמשיך את אותה הזמנה מהקבלות השמורות
    </button></p>}
    {data.pageHold && <section aria-label="פרטי האיור">
      <h2>{data.pageHold.pageNumber === 0 ? 'כריכה' : 'עמוד ' + data.pageHold.pageNumber}</h2>
      <p>{pageHoldReasons[data.pageHold.reason]}</p>
      {data.pageHold.reviewEndedAtOutputLimit && <p>ביקורת האיור הגיעה למגבלת אורך התשובה.</p>}
      {data.pageHold.reviewBudgetExhausted && <p>יתרת התקציב לא הספיקה לביקורת נוספת על האיור השמור.</p>}
      {data.pageHold.correctionBudgetExhausted && <p>יתרת התקציב לא הספיקה לציור התיקון. האיור הראשון נשמר.</p>}
      <p>מספר ניסיונות איור {data.pageHold.attempts}{data.pageHold.rechecked && ' · נערכה ביקורת חוזרת'}</p>
      {data.pageHold.requirements.length > 0 && <ul>{data.pageHold.requirements.map(requirement =>
        <li key={requirement}><bdi>{requirement}</bdi></li>)}</ul>}
    </section>}
    <p>הספר נשמר ללא מסירה. סיבת העצירה: <bdi>{data.code}</bdi></p>
    <p>{data.canResume?'אפשר להמשיך לאחר שהתשתית חזרה לפעול.':data.resumeBlockedReason==='engine_operator_absolute_deadline'?
      'עבר גבול 24 השעות מתחילת העבודה. אי אפשר לחדש את ההרצה; ניתן לבחור עצירה במסלול המתועד.':
      data.code && data.resumeBlockedReason===data.code?'זו החלטה שנגזרת מהתוצאות השמורות: חזרה עליהן תחזיר את אותה עצירה, ולכן אין המשך במסלול הרגיל.':
      'המשך חסום: יש קריאה שלא הוסדרה, סמכות שאינה תואמת או פעולה שאינה בטוחה לחידוש.'}</p>
    <StopDiagnosisDetails diagnosis={data.diagnosis}/>
    <label>סיבת הפעולה <textarea value={reason} onChange={e=>setReason(e.target.value)} maxLength={500} rows={3}/></label>
    <p>{data.qualityHoldDomain !== 'illustration' &&
      <button disabled={busy||!reason.trim()||!data.canResume} onClick={()=>void act('resume')}>המשך במסלול הרגיל</button>}{' '}
      <button disabled={busy||!reason.trim()} onClick={()=>void act('fail')}>עצירה והעברה להחזר</button></p>
    <h2>פעולות מתועדות</h2><ol>{data.actions.map((r,n)=><li key={n}>{r.result.value.action} · {r.result.value.actorId} · {r.result.value.decidedAt} · {r.result.value.reason}</li>)}</ol>
  </main>;
  return <main dir="rtl" style={{ maxWidth: 850, margin: '3rem auto', padding: 24 }}><h1>בדיקת ספר לפני מסירה</h1>
    <p role="status">{message}</p>{notices}{data && <>
      <p>מצב קבלה: {data.readiness}. מצב אישור המפעיל: {data.policy.mode === 'required' ? 'נדרש' : 'כבוי'}. {data.holdReason}</p>
      <p><a href={data.previewUrl} target="_blank" rel="noreferrer">לקריאה ולהאזנה בתצוגת מפעיל</a>{' · '}<a href={data.pdfUrl} target="_blank" rel="noreferrer">לבדיקת ה־PDF</a></p>
      <p>האישור נקשר לבתים של גרסת הספר: <code>{data.bookSha256}</code></p>
      <StoryboardDeferredSection deferred={data.storyboardDeferred} />
      <DeferredFindingsList findings={data.deferredFindings} />
      <label>סיבת ההחלטה <textarea value={reason} onChange={e => setReason(e.target.value)} maxLength={500} rows={3} /></label>
      <p><button disabled={busy || !reason.trim()} onClick={() => void act('approve')}>אישור למסירה בכפוף לקבלה האוטומטית</button>{' '}
        <button disabled={busy || !reason.trim()} onClick={() => void act('reject')}>דחייה והעברה להחזר</button></p>
      <h2>מדיניות ההשקה לכל ההזמנות</h2><p>השינוי הבא מתועד ומשפיע על כל הספרים. שערי הקבלה האוטומטיים נשארים בתוקף.</p>
      <button disabled={busy || !reason.trim()} onClick={() => void act(data.policy.mode === 'required' ? 'off' : 'required')}>
        {data.policy.mode === 'required' ? 'מעבר למסירה אוטומטית ללא בדיקת מפעיל' : 'החזרת בדיקת מפעיל לפני מסירה'}</button>
      <h2>החלטות שמורות</h2><ol>{data.history.map((d, n) => <li key={n}>{d.decision} · {d.actorId} · {d.decidedAt} · {d.reason} · <code>{d.bookSha256}</code></li>)}</ol>
    </>}</main>;
}
