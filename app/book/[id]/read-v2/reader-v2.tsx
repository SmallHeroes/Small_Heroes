'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  adaptLegacyBookToStoryScenes,
  applyDevLayoutOverrides,
  buildRenderedBookMeta,
  pageTurnDirectionForIndexChange,
  readerRestartTransition,
  splitIntoSentences,
  storySceneToDesktopSpread,
  type DevLayoutQueryFlags,
  type PageTurnDirection,
  storySceneToMobilePage,
  type StoryScene,
} from '@/lib/book-layout';
import { nextReaderImageRequest } from '@/lib/reader-image-retry';
import { SceneIllustration, ReaderIllustrationRetryContext } from './components/SceneIllustration';
import { useAdjacentImagePreload } from './useAdjacentImagePreload';
import type { PowerCardRenderInput } from '@/lib/power-cards/types';
import { DesktopBookSpread } from './components/DesktopBookSpread';
import { DesktopPhysicalPageTurn } from './components/DesktopPhysicalPageTurn';
import { MobileBookPage } from './components/MobileBookPage';
import { KeepLastWordContext } from './components/keep-last-word-context';
import { useDesktopPhysicalPageTurn } from './components/useDesktopPhysicalPageTurn';
import { PowerCardEndScreen } from './components/PowerCardEndScreen';
import {
  readerNavForward,
  readerNavBackward,
  type ReaderNavState,
  type ReaderNavContext,
} from './reader-nav';
import styles from './reader-v2.module.css';
import { applyNarrationPlayback, READER_NARRATION_DELAYS } from '@/lib/narration-playback';
import {
  readerSourceAccessKey,
  readerSourceBookId,
  readerSourceExitHref,
  type ReaderBookPayload,
  type ReaderBookSource,
} from '@/lib/reader-book-source';

/** Per-scene narration clip for hands-free / manual play (cover uses its own title clip only). */
export function narrationAudioSrcForScene(
  scene: StoryScene | null,
  fallbackBookAudio: string | null
): string | null {
  if (!scene || scene.kind === 'dedication') return null;
  if (scene.kind === 'cover') {
    return scene.audioUrl ?? null;
  }
  if (scene.effectiveTextTreatment === 'captionless') return null;
  return scene.audioUrl ?? fallbackBookAudio;
}

function sceneAllowsAudio(scene: StoryScene | null, fallbackBookAudio: string | null): boolean {
  return Boolean(narrationAudioSrcForScene(scene, fallbackBookAudio));
}

type Props = {
  source: ReaderBookSource;
  /** Explicit presentation choice; does not alter source artwork or its quality status. */
  presentation?: 'complete-artwork' | 'desktop-full-page' | 'full-page-art';
  /** Dev-only QA flags from query string (stripped in production). */
  devLayoutFlags?: DevLayoutQueryFlags;
};

/** Cover without title narration: advance to page 1 after storytime start. */
export const COVER_NO_AUDIO_ADVANCE_MS = 2000;
const MIN_NO_AUDIO_DWELL_MS = 4000;
const NO_AUDIO_MS_PER_WORD = 400;
const EMPTY_DEV_LAYOUT_FLAGS: DevLayoutQueryFlags = {};

/** Dwell time on pages without narration before storytime auto-advance. */
export function storytimeNoAudioDwellMs(text: string): number {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return Math.max(MIN_NO_AUDIO_DWELL_MS, words * NO_AUDIO_MS_PER_WORD);
}

export default function ReaderV2({
  source,
  presentation = 'complete-artwork',
  devLayoutFlags = EMPTY_DEV_LAYOUT_FLAGS,
}: Props) {
  const bookId = readerSourceBookId(source);
  const resolvedAccessKey = useMemo(() => {
    const browserAccessKey =
      typeof window === 'undefined'
        ? null
        : new URLSearchParams(window.location.search).get('accessKey');
    return readerSourceAccessKey(source, browserAccessKey);
  }, [source]);

  const [status, setStatus] = useState<'loading' | 'error' | 'ready'>('loading');
  const [errorMessage, setErrorMessage] = useState('לא הצלחנו לפתוח את הספר.');
  const [bookTitle, setBookTitle] = useState('');
  const [storyScenes, setStoryScenes] = useState<StoryScene[]>([]);
  const [renderMeta, setRenderMeta] = useState<ReturnType<typeof buildRenderedBookMeta> | null>(null);
  const [currentSceneIndex, setCurrentSceneIndex] = useState(0);
  const [transitionKey, setTransitionKey] = useState(0);
  const [pageTurnDirection, setPageTurnDirection] = useState<PageTurnDirection>('initial');
  const [showEndScreen, setShowEndScreen] = useState(false);
  const [showPowerCardScreen, setShowPowerCardScreen] = useState(false);
  const [powerCardInput, setPowerCardInput] = useState<PowerCardRenderInput | null>(null);
  const [childName, setChildName] = useState('');
  /** Whole-book MP3 when the order has no per-page clips. */
  const [fallbackBookAudioUrl, setFallbackBookAudioUrl] = useState<string | null>(null);
  const [isAudioPlaying, setIsAudioPlaying] = useState(false);
  const [isRetrying, setIsRetrying] = useState(false);
  const [isRegeneratingPage, setIsRegeneratingPage] = useState(false);
  const [regenMessage, setRegenMessage] = useState<string | null>(null);
  /** Browser autoplay policy — one user gesture unlocks hands-free narration for the session. */
  const [handsFreeUnlocked, setHandsFreeUnlocked] = useState(false);
  const handsFreeUnlockedRef = useRef(false);
  const {
    turn: physicalPageTurn,
    start: startPhysicalPageTurn,
    complete: completePhysicalPageTurn,
    cancel: cancelPhysicalPageTurn,
  } = useDesktopPhysicalPageTurn();

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const autoPlayTimerRef = useRef<number | null>(null);
  const autoAdvanceTimerRef = useRef<number | null>(null);
  /** Storytime auto-advance (default on until the user turns a page manually). */
  const storytimeAutoAdvanceRef = useRef(true);
  /** Scene the user explicitly paused — suppress auto-play until they turn the page. */
  const userPausedSceneIdRef = useRef<string | null>(null);
  const advancePageAutoRef = useRef<() => void>(() => undefined);
  const touchStartXRef = useRef<number | null>(null);
  const imageRetryCount = useRef(0);
  const readyHref = readerSourceExitHref(source, resolvedAccessKey);
  // GUY-28: never ship the generation secret to the public client. The in-reader regen control is a
  // dev/creator tool; read the secret ONLY outside production so Next dead-code-eliminates the
  // NEXT_PUBLIC reference from the prod bundle (regen is simply disabled on the public site).
  const generationSecret =
    process.env.NODE_ENV === 'production' ? undefined : process.env.NEXT_PUBLIC_GENERATION_SECRET;

  const currentScene = storyScenes[currentSceneIndex] ?? null;
  const imageUrls = useMemo(
    () => storyScenes.map((s) => s.illustration.imageUrl),
    [storyScenes]
  );
  useAdjacentImagePreload(imageUrls, currentSceneIndex, status === 'ready');
  const retryIllustration = useCallback((url: string) => {
    if (source.kind !== 'engine_order') return false;
    const nonce = Date.now().toString(36) + '-' + ++imageRetryCount.current;
    const freshUrl = nextReaderImageRequest(url, bookId, nonce);
    if (!freshUrl) return false;
    // The static page, preloads and physical-turn textures must use the same request.
    setStoryScenes(scenes => scenes.map(scene => scene.illustration.imageUrl === url
      ? { ...scene, illustration: { ...scene.illustration, imageUrl: freshUrl } }
      : scene));
    return true;
  }, [bookId, source.kind]);

  const hasPerPageAudio = useMemo(() => storyScenes.some((s) => Boolean(s.audioUrl)), [storyScenes]);
  const audioSrcForCurrentScene = useMemo(
    () => narrationAudioSrcForScene(currentScene, fallbackBookAudioUrl),
    [currentScene, fallbackBookAudioUrl]
  );
  const showAudioButton = sceneAllowsAudio(currentScene, fallbackBookAudioUrl);
  const isFirstPage = currentSceneIndex === 0;
  const isLastPage = currentSceneIndex >= storyScenes.length - 1 && storyScenes.length > 0;

  // Dedication placement: the API appends the creator's dedication as the FINAL `dedication` scene. Guy wants it
  // shown AFTER the power card (book pages → power card → dedication → end). So the power card triggers from the
  // LAST STORY page (the scene just before the dedication), and advancing past the power card lands on the
  // dedication page. Empty dedication → no dedication scene → lastStoryIndex = last scene → today's behavior.
  const dedicationIndex = useMemo(
    () => storyScenes.findIndex((s) => s.kind === 'dedication'),
    [storyScenes]
  );
  const hasDedication = dedicationIndex >= 0;
  const lastStoryIndex = hasDedication ? dedicationIndex - 1 : storyScenes.length - 1;

  const clearAutoPlayTimer = useCallback(() => {
    if (autoPlayTimerRef.current != null) {
      window.clearTimeout(autoPlayTimerRef.current);
      autoPlayTimerRef.current = null;
    }
  }, []);

  const clearAutoAdvanceTimer = useCallback(() => {
    if (autoAdvanceTimerRef.current != null) {
      window.clearTimeout(autoAdvanceTimerRef.current);
      autoAdvanceTimerRef.current = null;
    }
  }, []);

  const stopNarration = useCallback(
    (resetTime = true) => {
      clearAutoPlayTimer();
      clearAutoAdvanceTimer();
      const audio = audioRef.current;
      if (!audio) return;
      audio.pause();
      if (resetTime) audio.currentTime = 0;
    },
    [clearAutoAdvanceTimer, clearAutoPlayTimer]
  );

  /** Manual nav only — disables storytime auto-turn for the rest of the session. */
  const disableSessionAutoAdvance = useCallback(() => {
    storytimeAutoAdvanceRef.current = false;
    clearAutoAdvanceTimer();
  }, [clearAutoAdvanceTimer]);

  /** Stop the page being left; does not block auto-narration on the next active page. */
  const stopLeavingPageAudio = useCallback(() => {
    clearAutoPlayTimer();
    const audio = audioRef.current;
    if (!audio) return;
    audio.pause();
    audio.currentTime = 0;
  }, [clearAutoPlayTimer]);

  const unlockHandsFreeSession = useCallback(async () => {
    if (handsFreeUnlockedRef.current) return;
    handsFreeUnlockedRef.current = true;
    setHandsFreeUnlocked(true);
    const audio = audioRef.current;
    if (!audio) return;
    try {
      await audio.play();
      audio.pause();
      audio.currentTime = 0;
    } catch {
      // Gesture registered; per-page loads will call play() after unlock.
    }
  }, []);

  const desktopSpread = useMemo(
    () =>
      currentScene?.kind === 'story'
        ? storySceneToDesktopSpread(currentScene, bookTitle)
        : null,
    [currentScene, bookTitle]
  );
  const mobilePage = useMemo(
    () => (currentScene ? storySceneToMobilePage(currentScene, bookTitle) : null),
    [currentScene, bookTitle]
  );

  const requestPhysicalPageTurn = useCallback(
    (fromIndex: number, toIndex: number, direction: Exclude<PageTurnDirection, 'initial'>) => {
      const outgoingScene = storyScenes[fromIndex];
      const incomingScene = storyScenes[toIndex];
      if (outgoingScene?.kind !== 'story' || incomingScene?.kind !== 'story') return 'skipped' as const;
      return startPhysicalPageTurn({
        direction,
        outgoing: storySceneToDesktopSpread(outgoingScene, bookTitle),
        incoming: storySceneToDesktopSpread(incomingScene, bookTitle),
      });
    },
    [bookTitle, startPhysicalPageTurn, storyScenes],
  );

  useEffect(() => {
    if (source.kind === 'order' && !resolvedAccessKey) {
      setErrorMessage('נדרש קישור גישה מלא כדי לפתוח את הספר. חזרו לעמוד ההזמנה ונסו שוב.');
      setStatus('error');
      return;
    }

    async function loadBook() {
      setStatus('loading');
      setShowEndScreen(false);
      setShowPowerCardScreen(false);
      try {
        let data: ReaderBookPayload;
        if (source.kind === 'qa_fixture') {
          data = source.payload;
        } else {
          const url = source.kind === 'engine_order'
            ? `/api/engine-site/v1/books/${encodeURIComponent(bookId)}${source.preview ? '?preview=1' : ''}`
            : `/api/orders/${encodeURIComponent(bookId)}?accessKey=${encodeURIComponent(resolvedAccessKey)}`;
          const res = await fetch(url, { cache: 'no-store' });
          if (!res.ok) {
            setErrorMessage(
              res.status === 404 ? 'לא מצאנו את הספר המבוקש.' : 'טעינת הספר נכשלה.',
            );
            setStatus('error');
            return;
          }

          data = (await res.json()) as ReaderBookPayload;
        }
        const pages = data?.book?.pages ?? [];
        if (!pages.length) {
          setErrorMessage('הספר עדיין לא מוכן לקריאה.');
          setStatus('error');
          return;
        }

        const scenes = applyDevLayoutOverrides(
          adaptLegacyBookToStoryScenes({
            book: {
              pages,
              title: data.book?.title,
              storyScenes: data.book?.storyScenes,
            },
            preserveStoredText: source.kind === 'engine_order',
            storyDirection: data.storyDirection,
            storyLength: data.storyLength,
          }),
          devLayoutFlags
        );
        if (!scenes.length) {
          setErrorMessage('לא נמצאו עמודים קריאים בספר.');
          setStatus('error');
          return;
        }

        setBookTitle(data.book?.title?.trim() || '');
        setChildName(data.childName?.trim() || '');
        setPowerCardInput(data.powerCard ?? null);
        setStoryScenes(scenes);
        setRenderMeta(buildRenderedBookMeta(scenes));
        setCurrentSceneIndex(0);
        setTransitionKey(0);
        setPageTurnDirection('initial');
        cancelPhysicalPageTurn();
        setFallbackBookAudioUrl(
          typeof data.book?.audioUrl === 'string' && data.book.audioUrl.trim()
            ? data.book.audioUrl.trim()
            : null
        );
        handsFreeUnlockedRef.current = false;
        setHandsFreeUnlocked(false);
        setStatus('ready');
      } catch {
        setErrorMessage('נכשלה טעינת הספר. נסו שוב בעוד רגע.');
        setStatus('error');
      }
    }

    loadBook().catch(() => {
      setErrorMessage('נכשלה טעינת הספר. נסו שוב בעוד רגע.');
      setStatus('error');
    });
  }, [bookId, resolvedAccessKey, devLayoutFlags, cancelPhysicalPageTurn, source]);

  useEffect(() => () => {
    stopNarration();
    clearAutoAdvanceTimer();
  }, [clearAutoAdvanceTimer, stopNarration]);

  useEffect(() => {
    if (showEndScreen || showPowerCardScreen) {
      stopNarration();
    }
  }, [showEndScreen, showPowerCardScreen, stopNarration]);

  useEffect(() => {
    userPausedSceneIdRef.current = null;
  }, [currentSceneIndex]);

  const bumpTransition = useCallback(() => {
    setTransitionKey((k) => k + 1);
  }, []);

  /** Storytime auto-turn — never opens end/power-card screens. */
  const advancePageAuto = useCallback(() => {
    if (!storytimeAutoAdvanceRef.current) return;
    stopNarration();
    if (!storyScenes.length) return;
    if (currentSceneIndex >= storyScenes.length - 1) return;
    setShowEndScreen(false);
    setShowPowerCardScreen(false);
    const nextIndex = Math.min(currentSceneIndex + 1, storyScenes.length - 1);
    if (requestPhysicalPageTurn(currentSceneIndex, nextIndex, 'forward') === 'blocked') return;
    setPageTurnDirection('forward');
    bumpTransition();
    setCurrentSceneIndex(nextIndex);
  }, [
    bumpTransition,
    currentSceneIndex,
    requestPhysicalPageTurn,
    stopNarration,
    storyScenes.length,
  ]);

  advancePageAutoRef.current = advancePageAuto;

  const navContext = useMemo<ReaderNavContext>(
    () => ({
      lastStoryIndex,
      dedicationIndex,
      hasDedication,
      hasPowerCard: Boolean(powerCardInput),
      sceneCount: storyScenes.length,
    }),
    [lastStoryIndex, dedicationIndex, hasDedication, powerCardInput, storyScenes.length]
  );

  /** Apply a computed nav state: animate on a page change, then set the overlay flags. */
  const applyNav = useCallback(
    (next: ReaderNavState) => {
      if (next.index !== currentSceneIndex) {
        const direction = pageTurnDirectionForIndexChange(currentSceneIndex, next.index);
        if (
          direction !== 'initial' &&
          requestPhysicalPageTurn(currentSceneIndex, next.index, direction) === 'blocked'
        ) {
          return;
        }
        setPageTurnDirection(direction);
        bumpTransition();
        setCurrentSceneIndex(next.index);
      }
      setShowPowerCardScreen(next.powerCard);
      setShowEndScreen(next.end);
    },
    [bumpTransition, currentSceneIndex, requestPhysicalPageTurn]
  );

  const nextManual = useCallback(() => {
    disableSessionAutoAdvance();
    stopLeavingPageAudio();
    userPausedSceneIdRef.current = null;
    if (!storyScenes.length) return;
    applyNav(
      readerNavForward(
        { index: currentSceneIndex, powerCard: showPowerCardScreen, end: showEndScreen },
        navContext
      )
    );
  }, [
    applyNav,
    currentSceneIndex,
    disableSessionAutoAdvance,
    navContext,
    showEndScreen,
    showPowerCardScreen,
    stopLeavingPageAudio,
    storyScenes.length,
  ]);

  const prevManual = useCallback(() => {
    disableSessionAutoAdvance();
    stopLeavingPageAudio();
    userPausedSceneIdRef.current = null;
    if (!storyScenes.length) return;
    applyNav(
      readerNavBackward(
        { index: currentSceneIndex, powerCard: showPowerCardScreen, end: showEndScreen },
        navContext
      )
    );
  }, [
    applyNav,
    currentSceneIndex,
    disableSessionAutoAdvance,
    navContext,
    showEndScreen,
    showPowerCardScreen,
    stopLeavingPageAudio,
    storyScenes.length,
  ]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || status !== 'ready') return;
    applyNarrationPlayback(audio);
    const onPlay = () => setIsAudioPlaying(true);
    const onPause = () => setIsAudioPlaying(false);
    const onEnded = () => {
      setIsAudioPlaying(false);
      if (!handsFreeUnlockedRef.current) return;
      if (!storytimeAutoAdvanceRef.current) return;
      if (userPausedSceneIdRef.current) return;
      clearAutoAdvanceTimer();
      autoAdvanceTimerRef.current = window.setTimeout(() => {
        autoAdvanceTimerRef.current = null;
        advancePageAutoRef.current();
      }, READER_NARRATION_DELAYS.advanceMs);
    };
    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('ended', onEnded);
    return () => {
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('ended', onEnded);
    };
  }, [clearAutoAdvanceTimer, status]);

  /** Auto-narration on every active page — independent of session auto-advance. */
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || status !== 'ready') return;
    if (!handsFreeUnlocked) return;
    if (showEndScreen || showPowerCardScreen) return;

    const src = audioSrcForCurrentScene;
    const sceneId = currentScene?.sceneId ?? null;

    if (!src) {
      if (hasPerPageAudio) {
        clearAutoPlayTimer();
        audio.pause();
        audio.currentTime = 0;
      }
      return;
    }

    if (userPausedSceneIdRef.current === sceneId) {
      clearAutoPlayTimer();
      audio.pause();
      return;
    }

    clearAutoPlayTimer();
    clearAutoAdvanceTimer();
    audio.pause();
    audio.currentTime = 0;
    audio.src = src;
    audio.load();

    autoPlayTimerRef.current = window.setTimeout(() => {
      autoPlayTimerRef.current = null;
      applyNarrationPlayback(audio);
      audio.play().catch(() => {
        console.log('[read-v2] auto-play blocked, user interaction required');
      });
    }, READER_NARRATION_DELAYS.playMs);

    return () => {
      clearAutoPlayTimer();
      audio.pause();
    };
  }, [
    audioSrcForCurrentScene,
    clearAutoAdvanceTimer,
    clearAutoPlayTimer,
    currentScene?.sceneId,
    currentSceneIndex,
    hasPerPageAudio,
    showEndScreen,
    showPowerCardScreen,
    handsFreeUnlocked,
    status,
  ]);

  /** No-audio pages: cover uses a fixed 2s dwell; interior pages scale by text length. */
  useEffect(() => {
    if (status !== 'ready' || showEndScreen || showPowerCardScreen) return;
    if (!handsFreeUnlocked) return;
    if (!storytimeAutoAdvanceRef.current) return;
    if (isLastPage) return;
    if (userPausedSceneIdRef.current === currentScene?.sceneId) return;
    if (audioSrcForCurrentScene) return;

    clearAutoAdvanceTimer();
    const dwellMs =
      currentScene?.kind === 'cover'
        ? COVER_NO_AUDIO_ADVANCE_MS
        : storytimeNoAudioDwellMs(currentScene?.text ?? '');
    autoAdvanceTimerRef.current = window.setTimeout(() => {
      autoAdvanceTimerRef.current = null;
      advancePageAutoRef.current();
    }, dwellMs);

    return () => clearAutoAdvanceTimer();
  }, [
    audioSrcForCurrentScene,
    clearAutoAdvanceTimer,
    currentScene?.kind,
    currentScene?.sceneId,
    currentScene?.text,
    currentSceneIndex,
    isLastPage,
    showEndScreen,
    showPowerCardScreen,
    handsFreeUnlocked,
    status,
  ]);

  const playOrPauseAudio = useCallback(async (restart = false) => {
    if (!handsFreeUnlockedRef.current) {
      await unlockHandsFreeSession();
    }
    const audio = audioRef.current;
    const src = audioSrcForCurrentScene;
    if (!audio || !src) return;

    clearAutoPlayTimer();
    clearAutoAdvanceTimer();

    try {
      const resolved = new URL(src, typeof window !== 'undefined' ? window.location.origin : 'http://localhost')
        .href;
      if (audio.src !== resolved) {
        audio.pause();
        audio.currentTime = 0;
        audio.src = src;
        audio.load();
      }
    } catch {
      audio.pause();
      audio.currentTime = 0;
      audio.src = src;
      audio.load();
    }

    if (restart) audio.currentTime = 0;
    if (audio.paused || restart) {
      userPausedSceneIdRef.current = null;
      try {
        applyNarrationPlayback(audio);
        await audio.play();
      } catch {
        setIsAudioPlaying(false);
      }
      return;
    }

    userPausedSceneIdRef.current = currentScene?.sceneId ?? null;
    audio.pause();
  }, [audioSrcForCurrentScene, clearAutoAdvanceTimer, clearAutoPlayTimer, currentScene?.sceneId, unlockHandsFreeSession]);

  /**
   * RTL book navigation (desktop + keyboard):
   * - Right on-screen control / ArrowRight → previous scene (earlier page)
   * - Left on-screen control / ArrowLeft → next scene (later page)
   * Matches Hebrew reading direction: forward is toward the left.
   */
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (status !== 'ready') return;
      if (event.key === 'ArrowLeft') nextManual();
      if (event.key === 'ArrowRight') prevManual();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [nextManual, prevManual, status]);

  const onTouchStart = useCallback((event: React.TouchEvent) => {
    // A scroll inside accessible prose must not become an accidental page-turn gesture.
    if (event.target instanceof Element && event.target.closest('button, a, [data-reader-prose]')) {
      touchStartXRef.current = null;
      return;
    }
    touchStartXRef.current = event.changedTouches[0]?.clientX ?? null;
  }, []);

  const onTouchEnd = useCallback(
    (event: React.TouchEvent) => {
      const startX = touchStartXRef.current;
      touchStartXRef.current = null;
      if (startX == null) return;
      const delta = startX - (event.changedTouches[0]?.clientX ?? startX);
      if (Math.abs(delta) < 48) return;
      if (delta > 0) nextManual();
      else prevManual();
    },
    [nextManual, prevManual]
  );

  const retryGeneration = useCallback(async () => {
    if (source.kind !== 'order' || !generationSecret) {
      setErrorMessage('לא ניתן לנסות שוב כרגע. חסר מפתח יצירה.');
      return;
    }
    setIsRetrying(true);
    try {
      const res = await fetch('/api/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId: bookId, secret: generationSecret, reason: 'user_retry' }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `retry_failed_${res.status}`);
      }
      window.location.href = `/generating?orderId=${encodeURIComponent(bookId)}`;
    } catch (error) {
      console.error('[read-v2] retry generation failed', error);
      setErrorMessage('לא הצלחנו להפעיל יצירה מחדש. אפשר לנסות שוב בעוד רגע.');
    } finally {
      setIsRetrying(false);
    }
  }, [bookId, generationSecret, source.kind]);

  const regenCurrentPage = useCallback(async () => {
    if (source.kind !== 'order' || !generationSecret) {
      setRegenMessage('חסר מפתח יצירה (NEXT_PUBLIC_GENERATION_SECRET).');
      return;
    }
    const scene = storyScenes[currentSceneIndex];
    if (!scene || scene.kind === 'cover' || scene.sceneIndex < 1) {
      setRegenMessage('לא ניתן לרנדר מחדש את הכריכה מכאן.');
      return;
    }

    setIsRegeneratingPage(true);
    setRegenMessage(null);
    try {
      const res = await fetch('/api/debug/regen-page', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderId: bookId,
          pageNumber: Number(scene.sceneId.replace(/\D/g, '')) || scene.sceneIndex,
          secret: generationSecret,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        newImageUrl?: string;
        promptLength?: number;
      };
      if (!res.ok) {
        throw new Error(body.error || `regen_failed_${res.status}`);
      }
      const cacheBust = body.newImageUrl
        ? `${body.newImageUrl}${body.newImageUrl.includes('?') ? '&' : '?'}t=${Date.now()}`
        : null;
      const pageNumMatch = scene.sceneId.match(/(\d+)$/);
      const pageNum = pageNumMatch ? Number(pageNumMatch[1]) : scene.sceneIndex;
      setStoryScenes((prev) =>
        prev.map((s) =>
          s.sceneId === scene.sceneId && cacheBust
            ? { ...s, illustration: { ...s.illustration, imageUrl: cacheBust } }
            : s
        )
      );
      setRegenMessage(
        body.promptLength
          ? `עמוד ${pageNum} עודכן (פרומפט: ${body.promptLength} תווים).`
          : `עמוד ${pageNum} עודכן.`
      );
    } catch (error) {
      console.error('[read-v2] regen page failed', error);
      setRegenMessage('רינדור העמוד נכשל. בדקו לוגים בשרת.');
    } finally {
      setIsRegeneratingPage(false);
    }
  }, [bookId, currentSceneIndex, generationSecret, source.kind, storyScenes]);

  useEffect(() => {
    if (typeof window === 'undefined' || status !== 'ready') return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const lockScroll = () => {
      const lock = mq.matches;
      document.documentElement.style.overflow = lock ? 'hidden' : '';
      document.body.style.overflow = lock ? 'hidden' : '';
    };
    lockScroll();
    mq.addEventListener('change', lockScroll);
    return () => {
      document.documentElement.style.overflow = '';
      document.body.style.overflow = '';
      mq.removeEventListener('change', lockScroll);
    };
  }, [status]);

  useEffect(() => {
    if (process.env.NODE_ENV !== 'development') return;
    console.log('[read-v2] book-layout reader', {
      layoutVersion: renderMeta?.layoutVersion,
      templateVersion: renderMeta?.templateVersion,
      sceneCount: renderMeta?.sceneCount,
      currentSceneIndex,
      sceneId: currentScene?.sceneId,
      kind: currentScene?.kind,
    });
  }, [currentScene, currentSceneIndex, renderMeta]);

  const sceneFooter = currentScene ? (
    <footer className={styles.pageFooter}>
      <span>
        עמוד {currentSceneIndex + 1} מתוך {storyScenes.length}
      </span>
      {bookTitle ? (
        <>
          <span className={styles.footerSep}> · </span>
          <span>{bookTitle}</span>
        </>
      ) : null}
    </footer>
  ) : null;

  const renderInteriorScene = (scene: StoryScene) => {
    if (scene.kind === 'dedication') {
      return (
        <article className={`${styles.pageCanvas} ${styles.tplDedication}`}>
          <div className={styles.dedicationPaper}>
            <span className={styles.dedicationKicker}>הקדשה</span>
            <p className={styles.dedicationText}>{scene.text || ' '}</p>
            <span className={styles.dedicationOrnament}>· · ·</span>
          </div>
          {sceneFooter}
        </article>
      );
    }

    if (!scene.illustration.imageUrl && scene.text) {
      return (
        <article className={`${styles.pageCanvas} ${styles.tplTextOnly}`}>
          <div className={styles.textOnlyPaper}>
            {(scene.preserveStoredText ? [scene.text] : splitIntoSentences(scene.text)).map((sentence, i) => (
              <p key={i} className={`${styles.paperPageText} ${styles.sentence}`} style={scene.preserveStoredText ? { whiteSpace: 'pre-wrap' } : undefined}>
                {sentence}
              </p>
            ))}
          </div>
          {sceneFooter}
        </article>
      );
    }

    return (
      <KeepLastWordContext.Provider value={presentation === 'full-page-art'}>
        <div className={styles.desktopOnly}>
          {desktopSpread ? (
            <DesktopBookSpread
              spread={desktopSpread}
              isCurrent
              pageTurnOverlay={
                physicalPageTurn ? (
                  <DesktopPhysicalPageTurn
                    turn={physicalPageTurn}
                    onComplete={completePhysicalPageTurn}
                  />
                ) : null
              }
            />
          ) : null}
        </div>
        <div className={styles.mobileOnly}>
          {mobilePage ? <MobileBookPage page={mobilePage} isCurrent immersive={presentation === 'desktop-full-page'} /> : null}
          {sceneFooter}
        </div>
      </KeepLastWordContext.Provider>
    );
  };

  return (
    <main
      data-artwork-fit="contain"
      data-reader-presentation={presentation}
      className={`${styles.root} ${status === 'ready' ? styles.rootReaderReady : ''}`}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
      data-layout-version={renderMeta?.layoutVersion}
      data-template-version={renderMeta?.templateVersion}
      data-scene-count={renderMeta?.sceneCount}
      data-dev-wide-spread={devLayoutFlags.forceWideSpreadScene ?? ''}
      data-dev-wide-portrait={devLayoutFlags.forceWideSpreadPortrait ?? ''}
    >
      <ReaderIllustrationRetryContext.Provider value={retryIllustration}>
      <a href={readyHref} className={styles.closeBtn} aria-label="יציאה מהספר" onClick={() => stopNarration()}>
        <span className={styles.closeBtnDesktop} aria-hidden>
          ×
        </span>
        <span className={styles.closeBtnMobile}>
          <span className={styles.closeBtnGlyph} aria-hidden>
            ›
          </span>
          <span className={styles.closeBtnLabel}>יציאה</span>
        </span>
      </a>

      {status === 'ready' && !handsFreeUnlocked && !showEndScreen && !showPowerCardScreen && (
        <button
          type="button"
          className={styles.handsFreeStartOverlay}
          onClick={() => void unlockHandsFreeSession()}
          aria-label="התחלת האזנה אוטומטית"
        >
          <span className={styles.handsFreeStartLabel}>▶ התחל</span>
        </button>
      )}

      {status === 'loading' && <section className={styles.centerState}>פותחים את הספר...</section>}

      {status === 'error' && (
        <section className={styles.centerState}>
          <p className={styles.errorText}>{errorMessage}</p>
          <button type="button" className={styles.controlBtn} onClick={retryGeneration} disabled={isRetrying}>
            {isRetrying ? 'מנסים שוב...' : 'לנסות שוב'}
          </button>
          <a href={readyHref} className={styles.backHomeLink}>
            חזרה לעמוד ההזמנה
          </a>
        </section>
      )}

      {status === 'ready' && !showEndScreen && !showPowerCardScreen && currentScene && (
        <>
          <section className={`${styles.pageStage} ${styles.bookStageInner}`}>
            <div className={styles.bookTableStage}>
              <div className={styles.bookSpreadWrap}>
                {/* RTL: physical screen-left = next (‹); screen-right = previous (›) */}
                <button
                  type="button"
                  className={`${styles.spreadNavBtn} ${styles.spreadNavForward}`}
                  onClick={nextManual}
                  disabled={Boolean(physicalPageTurn)}
                  aria-label={isLastPage ? 'סיום הספר' : 'עמוד הבא'}
                >
                  ‹
                </button>
                <div
                  key={transitionKey}
                  className={styles.sceneTransition}
                  data-page-turn-direction={pageTurnDirection}
                  data-page-turn-mode={physicalPageTurn ? 'physical-sheet' : 'instant'}
                >
                {currentScene.kind === 'cover' ? (
                  <article className={`${styles.pageCanvas} ${styles.tplCover}`}>
                    <div className={styles.coverBleed}>
                      {currentScene.illustration.imageUrl ? (
                        <SceneIllustration
                          url={currentScene.illustration.imageUrl}
                          alt="כריכת הספר"
                          isCurrent
                          imageClassName={styles.coverBleedImg}
                        />
                      ) : (
                        <div className={styles.imagePlaceholder}>
                          <span className={styles.imagePlaceholderIcon}>🎨</span>
                          <span>כריכה ללא איור</span>
                        </div>
                      )}
                    </div>
                    <div className={styles.coverTitleOverlay}>
                      <div className={styles.coverTitleGradient} aria-hidden />
                      <div className={styles.coverBrandTag}>סיפורי גיבורים קטנים</div>
                      <h1 className={styles.coverDisplayTitle}>
                        {bookTitle || currentScene.title || 'הספר שלכם'}
                      </h1>
                    </div>
                  </article>
                ) : (
                  renderInteriorScene(currentScene)
                )}
                </div>
                <button
                  type="button"
                  className={`${styles.spreadNavBtn} ${styles.spreadNavBack}`}
                  onClick={prevManual}
                  disabled={isFirstPage || Boolean(physicalPageTurn)}
                  aria-label="עמוד קודם"
                >
                  ›
                </button>
              </div>
            </div>
          </section>

          <div className={showAudioButton && handsFreeUnlocked
            ? styles.controls + ' ' + styles.controlsWithMobileNarration
            : styles.controls}>
            <p className={styles.controlsPageMeta} aria-live="polite">
              עמוד {currentSceneIndex + 1} מתוך {storyScenes.length}
              {bookTitle ? (
                <>
                  <span className={styles.controlsMetaSep}> · </span>
                  {bookTitle}
                </>
              ) : null}
            </p>
            <button
              type="button"
              className={styles.controlBtn + ' ' + styles.pageNavControl}
              onClick={prevManual}
              disabled={
                (isFirstPage && !showEndScreen && !showPowerCardScreen) ||
                Boolean(physicalPageTurn)
              }
            >
              הקודם
            </button>
            {showAudioButton ? (
              <div className={styles.narrationControls} role="group" aria-label="קריינות לעמוד" dir="rtl">
                <button type="button" className={styles.controlBtn} onClick={() => void playOrPauseAudio()}>
                  {isAudioPlaying ? (
                    <span className={styles.audioIndicator}>
                      <span className={styles.audioIndicatorDot} aria-hidden />
                      השהה
                    </span>
                  ) : 'נגן'}
                </button>
                <button type="button" className={styles.controlBtn} onClick={() => void playOrPauseAudio(true)}
                  aria-label="השמעת הקריינות מתחילת העמוד">
                  מהתחלה
                </button>
              </div>
            ) : null}
            <button
              type="button"
              className={styles.controlBtn + ' ' + styles.pageNavControl}
              onClick={nextManual}
              disabled={Boolean(physicalPageTurn)}
            >
              {isLastPage ? 'סיום' : 'הבא'}
            </button>
          </div>
          {resolvedAccessKey && (hasPerPageAudio || fallbackBookAudioUrl) ? (
            <div style={{ textAlign: 'center', marginTop: '10px' }}>
              <a
                href={`/book/${encodeURIComponent(bookId)}/listen?accessKey=${encodeURIComponent(resolvedAccessKey)}`}
                style={{ color: '#7C3AED', fontSize: '14px', fontWeight: 600, textDecoration: 'none' }}
              >
                🎧 האזנה לספר כולו
              </a>
            </div>
          ) : null}
          {source.kind === 'order' && generationSecret && currentScene && currentScene.kind === 'story' ? (
            <div className={styles.devRegenBar}>
              <button
                type="button"
                className={styles.devRegenBtn}
                onClick={regenCurrentPage}
                disabled={isRegeneratingPage}
              >
                {isRegeneratingPage ? 'מרנדר עמוד…' : 'צור עמוד מחדש'}
              </button>
              {regenMessage ? <p className={styles.devRegenMsg}>{regenMessage}</p> : null}
            </div>
          ) : null}

          <div className={styles.mobileEdgeNav} aria-hidden={showEndScreen || showPowerCardScreen}>
            <button
              type="button"
              className={styles.mobileEdgeBtn}
              onClick={nextManual}
              aria-label={isLastPage ? 'סיום הספר' : 'עמוד הבא'}
            >
              ‹
            </button>
            <button
              type="button"
              className={styles.mobileEdgeBtn}
              onClick={prevManual}
              disabled={isFirstPage}
              aria-label="עמוד קודם"
            >
              ›
            </button>
          </div>
        </>
      )}

      {status === 'ready' && showPowerCardScreen && powerCardInput && (
        <PowerCardEndScreen
          orderId={bookId}
          accessKey={resolvedAccessKey}
          childName={childName || powerCardInput.childName}
          powerCard={powerCardInput}
          onContinue={nextManual}
        />
      )}

      {status === 'ready' && showEndScreen && (
        <section className={styles.centerState}>
          <div className={styles.endGlyph}>✦</div>
          <h2 className={styles.endTitle}>סיימת! לקרוא שוב?</h2>
          <button
            type="button"
            className={styles.controlBtn}
            onClick={() => {
              const restart = readerRestartTransition();
              storytimeAutoAdvanceRef.current = false;
              clearAutoAdvanceTimer();
              setCurrentSceneIndex(restart.sceneIndex);
              setPageTurnDirection(restart.pageTurnDirection);
              cancelPhysicalPageTurn();
              setShowEndScreen(false);
            }}
          >
            קראו שוב מההתחלה
          </button>
          <a href="/" className={styles.backHomeLink}>
            חזרה לדף הבית
          </a>
        </section>
      )}

      <audio ref={audioRef} preload="metadata" hidden />
      </ReaderIllustrationRetryContext.Provider>
    </main>
  );
}
