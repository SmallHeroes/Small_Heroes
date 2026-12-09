import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import * as React from 'react';
import { createElement } from 'react';
import { keepLastWordTogether } from '../book-layout';
import { KeepLastWordContext, useReaderSentence } from '@/app/book/[id]/read-v2/components/keep-last-word-context';

const { renderToStaticMarkup } = createRequire(import.meta.url)('react-dom/server') as { renderToStaticMarkup(node: React.ReactNode): string };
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
/** Every rule (selector -> body) of the stylesheet, comments removed; nested @media blocks are walked into. */
function rules(source: string) {
  const out: { selector: string; body: string }[] = [];
  for (const m of source.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}@]+)\{([^{}]*)\}/g)) out.push({ selector: m[1].trim(), body: m[2] });
  return out;
}

describe('full-page-art: customer engine books fill the desktop page, a phone keeps the complete illustration', () => {
  beforeEach(() => { vi.stubGlobal('React', React); });
  it('the engine order reader opts in; the legacy and local readers keep their presentation', () => {
    const personal = fs.readFileSync(path.join(process.cwd(), 'app/personal/book/[orderId]/page.tsx'), 'utf8');
    expect(personal).toContain('presentation="full-page-art"');
    expect(fs.readFileSync(path.join(root, 'page.tsx'), 'utf8')).not.toContain('full-page-art');
    expect(fs.readFileSync(path.join(root, 'reader-v2.tsx'), 'utf8')).toContain("immersive={presentation === 'desktop-full-page'}");
  });
  it('desktop pages cover with a top-weighted crop; cover rules for full-page-art exist only at desktop width', () => {
    const c = css();
    expect(c).toMatch(/\[data-reader-presentation='full-page-art'\]\[data-artwork-fit='contain'\] \.openPageIllustration \.illustrationImg \{\s*object-fit: cover;\s*object-position: center 30%;/);
    const desktopCover = c.split("/* full-page-art (customer engine books")[1]?.split('@media (min-width: 1024px) {')[1] ?? '';
    expect(desktopCover).toContain("[data-reader-presentation='full-page-art'][data-artwork-fit='contain'] .coverBleedImg");
    // Outside a desktop media query no full-page-art rule may crop artwork.
    expect(outsideMedia(c)).not.toContain('full-page-art');
    expect(c).toMatch(/\[data-reader-presentation='full-page-art'\]\[data-artwork-fit='contain'\] \.mobileScenePaperPanel \{\s*grid-template-rows: minmax\(0, min\(62dvh, calc\(\(100vw - 24px\) \* 1\.5\)\)\)/);
  });
  it('Codex HOLD 6F43607C: desktop-full-page keeps its own rules and values; no rule is shared with full-page-art', () => {
    const all = rules(css());
    expect(all.some(r => r.selector.includes('desktop-full-page') && r.selector.includes('full-page-art'))).toBe(false);
    expect(all.some(r => r.selector.includes(':is('))).toBe(false);
    const dfp = (needle: string) => all.filter(r => r.selector.includes("[data-reader-presentation='desktop-full-page'][data-artwork-fit='contain']" + needle));
    expect(dfp(' .openPageIllustration .illustrationImg')[0].body).toMatch(/object-position: center center;/);
    expect(all.find(r => /desktop-full-page'\]\[data-artwork-fit='contain'\] \.openTextSafe$/.test(r.selector))!.body).toMatch(/padding: 0;/);
    expect(all.filter(r => r.selector.includes('desktop-full-page')).some(r => /text-wrap: pretty/.test(r.body))).toBe(false);
  });
  it('prose avoids a lone short last word, per line, without touching single-word beats or long words', () => {
    expect(keepLastWordTogether('הכדור נפל אל תוך האלון.')).toBe(`הכדור נפל אל תוך${NBSP}האלון.`);
    expect(keepLastWordTogether('באר הביט ושתק.\nגול!')).toBe(`באר הביט${NBSP}ושתק.\nגול!`);
    expect(keepLastWordTogether('גול!')).toBe('גול!');
    expect(keepLastWordTogether('שתי מילים')).toBe('שתי מילים');
    expect(keepLastWordTogether('המילה האחרונה ארוכהמאודמאוד.')).toBe('המילה האחרונה ארוכהמאודמאוד.');
  });
  it('Codex HOLD 6F43607C: the last-word binding renders only under full-page-art; the shared page components are unchanged elsewhere', () => {
    const Sentence = ({ text }: { text: string }) => createElement('p', null, useReaderSentence()(text));
    const sentence = 'הכדור נפל אל תוך האלון.';
    expect(renderToStaticMarkup(createElement(Sentence, { text: sentence }))).toBe(`<p>${sentence}</p>`);
    expect(renderToStaticMarkup(createElement(KeepLastWordContext.Provider, { value: false }, createElement(Sentence, { text: sentence })))).toBe(`<p>${sentence}</p>`);
    expect(renderToStaticMarkup(createElement(KeepLastWordContext.Provider, { value: true }, createElement(Sentence, { text: sentence }))))
      .toBe(`<p>הכדור נפל אל תוך${NBSP}האלון.</p>`);
    const reader = fs.readFileSync(path.join(root, 'reader-v2.tsx'), 'utf8');
    expect(reader).toContain("<KeepLastWordContext.Provider value={presentation === 'full-page-art'}>");
    for (const file of ['components/DesktopBookPageSurface.tsx', 'components/MobileBookPage.tsx']) {
      const source = fs.readFileSync(path.join(root, file), 'utf8');
      expect(source).not.toContain('keepLastWordTogether');
      expect(source).toContain('sentenceText(sentence)');
    }
  });
});
