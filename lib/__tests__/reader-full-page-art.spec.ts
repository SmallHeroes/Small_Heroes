import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { keepLastWordTogether } from '../book-layout';

const root = path.join(process.cwd(), 'app/book/[id]/read-v2');
const css = () => fs.readFileSync(path.join(root, 'reader-v2.module.css'), 'utf8');
const NBSP = ' ';
/** The stylesheet without comments and without any @media block (brace-balanced). */
function outsideMedia(source: string) {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, '');
  let out = '', i = 0;
  while (i < text.length) {
    const at = text.indexOf('@media', i);
    if (at < 0) { out += text.slice(i); break; }
    out += text.slice(i, at);
    let j = text.indexOf('{', at), depth = 0;
    for (; j < text.length; j++) { if (text[j] === '{') depth++; else if (text[j] === '}' && --depth === 0) break; }
    i = j + 1;
  }
  return out;
}

describe('full-page-art: customer engine books fill the desktop page, a phone keeps the complete illustration', () => {
  it('the engine order reader opts in; the legacy and local readers keep their presentation', () => {
    const personal = fs.readFileSync(path.join(process.cwd(), 'app/personal/book/[orderId]/page.tsx'), 'utf8');
    expect(personal).toContain('presentation="full-page-art"');
    expect(fs.readFileSync(path.join(root, 'page.tsx'), 'utf8')).not.toContain('full-page-art');
    expect(fs.readFileSync(path.join(root, 'reader-v2.tsx'), 'utf8')).toContain("immersive={presentation === 'desktop-full-page'}");
  });
  it('desktop pages cover with a top-weighted crop; cover rules for full-page-art exist only at desktop width', () => {
    const c = css();
    expect(c).toMatch(/full-page-art'\]\)\[data-artwork-fit='contain'\] \.openPageIllustration \.illustrationImg \{\s*object-fit: cover;\s*object-position: center 30%;/);
    const desktopCover = c.split("/* full-page-art (customer engine books")[1]?.split('@media (min-width: 1024px) {')[1] ?? '';
    expect(desktopCover).toContain("[data-reader-presentation='full-page-art'][data-artwork-fit='contain'] .coverBleedImg");
    // Outside a desktop media query no full-page-art rule may crop artwork.
    expect(outsideMedia(c)).not.toContain('full-page-art');
    expect(c).toMatch(/\[data-reader-presentation='full-page-art'\]\[data-artwork-fit='contain'\] \.mobileScenePaperPanel \{\s*grid-template-rows: minmax\(0, min\(62dvh, calc\(\(100vw - 24px\) \* 1\.5\)\)\)/);
  });
  it('prose avoids a lone short last word, per line, without touching single-word beats or long words', () => {
    expect(keepLastWordTogether('הכדור נפל אל תוך האלון.')).toBe(`הכדור נפל אל תוך${NBSP}האלון.`);
    expect(keepLastWordTogether('באר הביט ושתק.\nגול!')).toBe(`באר הביט${NBSP}ושתק.\nגול!`);
    expect(keepLastWordTogether('גול!')).toBe('גול!');
    expect(keepLastWordTogether('שתי מילים')).toBe('שתי מילים');
    expect(keepLastWordTogether('המילה האחרונה ארוכהמאודמאוד.')).toBe('המילה האחרונה ארוכהמאודמאוד.');
    const surface = fs.readFileSync(path.join(root, 'components/DesktopBookPageSurface.tsx'), 'utf8');
    expect(surface).toContain('keepLastWordTogether(sentence)');
  });
});
