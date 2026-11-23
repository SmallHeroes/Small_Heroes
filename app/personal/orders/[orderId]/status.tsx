'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ROUTES } from '@/lib/routes';
import type { HostedLocationsHold } from '@/lib/engine-site/hosted-locations-policy';

type Status = { status: string; readerUrl: string | null; pdfUrl: string | null; bookSha256?: string; reviewUrl?: string;
  locationsSheetHold?: HostedLocationsHold; entitiesSheetHold?: HostedLocationsHold };
const entitiesHoldText: Record<HostedLocationsHold['reason'], string> = {
  material: 'הביקורת זיהתה בעיה מהותית בעיצוב של הדמויות או החפצים.',
  uncertain: 'הביקורת לא הצליחה לאמת פרט שנדרש בעיצוב הדמויות או החפצים.',
  safety: 'הביקורת זיהתה בעיית בטיחות בתמונה.',
  invalid_review: 'לא התקבלה ביקורת תקפה שמתאימה לאיור ולדרישות הסיפור.',
  budget: 'התקציב שנותר אינו מספיק לתיקון דף הדמויות והחפצים ולביקורת עליו.',
  unchanged_image: 'התיקון החזיר את אותה תמונה, והממצא המקורי עדיין דורש פתרון.',
};
function SheetHold({ id, title, hold, text }: { id: string; title: string; hold: HostedLocationsHold;
  text: Record<HostedLocationsHold['reason'], string> }) {
  return <section aria-labelledby={id}>
    <h2 id={id}>{title} {hold.attempt === 1 ? 'לאחר תיקון' : 'בבדיקה הראשונה'}</h2>
    <p>{text[hold.reason]}</p>
    {hold.findings.length > 0 && <ul>
      {hold.findings.map((finding, index) =>
        <li key={index}><bdi>{finding.requirement}</bdi> · <bdi>{finding.note}</bdi></li>)}
    </ul>}
  </section>;
}
const locationsHoldText: Record<HostedLocationsHold['reason'], string> = {
  material: 'הביקורת זיהתה בעיה מהותית בעיצוב או ברצף של המקומות.',
  uncertain: 'הביקורת לא הצליחה לאמת פרט שנדרש כדי להבין את הסצנה.',
  safety: 'הביקורת זיהתה בעיית בטיחות בתמונה.',
  invalid_review: 'לא התקבלה ביקורת תקפה שמתאימה לאיור ולדרישות הסיפור.',
  budget: 'התקציב שנותר אינו מספיק לתיקון דף המקומות ולביקורת עליו.',
  unchanged_image: 'התיקון החזיר את אותה תמונה, והממצא המקורי עדיין דורש פתרון.',
};
export function PersonalOrderStatus({ orderId, preview, simulatedPayment }: { orderId: string; preview: boolean; simulatedPayment: boolean }) {
  const [value, setValue] = useState<Status | null>(null), [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      try {
        const response = await fetch(`/api/engine-site/v1/orders/${encodeURIComponent(orderId)}${preview ? '?preview=1' : ''}`, { cache: 'no-store', signal: controller.signal });
        if (!response.ok) throw Error('unavailable');
        const data = await response.json() as Status; setValue(data); setError(false);
        if (['preparing', 'awaiting_review'].includes(data.status) && !controller.signal.aborted)
          timer = setTimeout(refresh, 10_000);
      } catch { if (!controller.signal.aborted) setError(true); }
    };
    void refresh(); return () => { controller.abort(); if (timer) clearTimeout(timer); };
  }, [orderId, preview]);
  return <main dir="rtl" style={{ maxWidth: 680, margin: '4rem auto', padding: 24 }}>
    <h1>{value?.status === 'ready' ? 'הספר שלכם מוכן' : 'הספר האישי שלכם'}</h1>
    {error ? <p>כדי לראות את ההזמנה, <a href={`${ROUTES.login}?returnTo=${encodeURIComponent(`/personal/orders/${orderId}`)}`}>היכנסו עם כתובת האימייל ששימשה להזמנה</a>. אם כבר נכנסתם, רעננו את העמוד.</p>
      : value?.status === 'ready' ? <p><Link href={value.readerUrl!}>לקריאה ולהאזנה</Link>{' · '}<a id="pdf" href={value.pdfUrl!}>להורדת הספר ב־PDF</a></p>
        : value?.status === 'awaiting_review' ? <p role="status">ההזמנה ממתינה לבדיקה. {value.reviewUrl &&
          <Link href={value.reviewUrl}>פתיחת מסך הבדיקה</Link>}</p>
        : ['refunded', 'cancelled', 'failed'].includes(value?.status ?? '') ? <p>{simulatedPayment
          ? 'הפקת ספר הבדיקה נעצרה. התשלום היה מדומה.'
          : 'לא הצלחנו להשלים את הספר. פרטי הטיפול וההחזר יישלחו באימייל.'}</p>
          : <p role="status">{simulatedPayment
            ? 'אנחנו מכינים את ספר הבדיקה. כשהספר יהיה מוכן, הקישור לקריאה ולהאזנה יופיע כאן.'
            : 'אנחנו מכינים את הסיפור והאיורים שלכם. כשהספר יהיה מוכן, נשלח לכם קישור באימייל. אפשר לחזור לכאן בהמשך.'}</p>}
    {value?.entitiesSheetHold && <SheetHold id="entities-hold" title="דף הדמויות והחפצים" hold={value.entitiesSheetHold} text={entitiesHoldText} />}
    {value?.locationsSheetHold && <SheetHold id="locations-hold" title="דף המקומות" hold={value.locationsSheetHold} text={locationsHoldText} />}
    {preview && value?.bookSha256 && <p>תצוגת מפעיל · גרסת הספר: <code>{value.bookSha256}</code></p>}
  </main>;
}
