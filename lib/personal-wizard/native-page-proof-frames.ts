import 'server-only';
import { AUDITION_PAGE_CORRECTION_BUDGET_EXHAUSTED, COVER_CAMERA_RECOVERY, LANDMARK_REVIEW_CATALOGUE, PAGE_DELIVERY_LADDER, PAGE_REDRAW_RECOVERY, SAVED_PAGE_RECOVERY, type SavedPageHold } from './saved-page-recovery-policy';
import { BOOK_RECORD_CONTINUE_V1 } from './book-continue-policy';
import { bookContinuationStoryboardAcceptance } from './storyboard';
import { illustrateReviewedAudition, auditionSheetDesigns, reviewedAuditionPolicy, LANDMARK_COVERAGE_TOPOLOGY_VERSION, REFERENCE_QUALIFICATION_VERSION, BOUND_PAGE_RETRY_POLICY, UNUSABLE_REVIEW_CODES, type ScenePreservationRun, type SavedPage, type ExhaustedFrameEdit, type SavedFrameReviewTarget, type FrameSweepControl } from './simple-book-reviewed-audition';
import { SCENE_PRESERVATION_VERSION, SCENE_PRESERVATION_MODE } from './scene-preservation';
import { COMPANION_SCALE_SAMPLE_GATE, COMPANION_SCALE_VERSION } from './companion-scale';
import { INSTANCE_DISTINCTION_VERSION } from './storyboard-instance-distinction';
import { ENTITY_MATERIAL_FUNCTION_V2, type MaterialFunctionPolicy } from './engine-continuity-contracts';
import { ENTITY_MATERIAL_FUNCTION_VERSION } from './storyboard-material-function';
import { trialPageRenderEvidence } from './native-page-render-evidence';
import { PICTURE_BOOK_REVIEW, PICTURE_BOOK_SCALE_REVIEW, PICTURE_BOOK_SPARSE_LANDMARK_REVIEW, type PictureBookReview } from './picture-book-direction';
import { nativePageProofSteps, NATIVE_BOOK_FRAMES, NATIVE_BOOK_PAGE_ATTEMPTS, NATIVE_BOOK_REVIEW_REASKS } from './native-page-proof';
import { isFrameContinuityDrawPolicy, type FrameContinuityDrawPolicy } from './frame-continuity-draw-policy';
import { REVIEW_CALIBRATION } from './review-calibration-policy';
import { REVIEW_ERROR_RECOVERY } from './review-error-recovery-policy';
import { SINGLE_INSTANCE_REVIEW } from './single-instance-policy';
import { PAGE_EVIDENCE_RECOVERY } from './page-evidence-recovery-policy';
type Input=Pick<Parameters<typeof illustrateReviewedAudition>[0],
  'book'|'rawReview'|'texts'|'current'|'child'|'companion'|'companionDescription'|'render'|'judge'|'identity'|'check'|'save'|'progress'|'reuseSheets'|'typedCorrections'>&{pages:readonly number[]};
const fail=(code:string):never=>{throw Object.assign(new Error(code),{code});};
const keys=new Set(['book','rawReview','texts','current','child','companion','companionDescription','render','judge','identity','check','save','progress','reuseSheets','pages','typedCorrections']);
// `scaleUnconfigured` (hosted whole book only, from engineStoryboardContracts): the order's offered companion has no approved numeric range,
// so its book carries NO scale authority; otherwise the scale authority is required, exactly as before.
const nativeSource=(args:Input, policy?:MaterialFunctionPolicy, scaleUnconfigured?:true)=>args.book?.instanceDistinction?.version===INSTANCE_DISTINCTION_VERSION&&
  args.book?.materialFunction?.version===(policy ?? ENTITY_MATERIAL_FUNCTION_VERSION)&&
  (scaleUnconfigured ? args.book?.companionScale===undefined : args.book?.companionScale?.version===COMPANION_SCALE_VERSION)&&
  !!args.reuseSheets?.entities&&!!args.reuseSheets?.locations;
/** Every paid step is one of the allowlist, used once, of its own kind; the engine's own attempt loop decides which are reached.
 *  `terminalRender`: a rejected render ends the run with its original error (the engine's attempt step rechecks `check` in its catch), so a
 *  later attempt only ever corrects a reviewed image and never re-buys a failed call. */
function fencedFrames(args:Input,attempts:number,options:{sample?:readonly number[];sampleScaleGate?:typeof COMPANION_SCALE_SAMPLE_GATE;reviewReask?:true;scenePreservation?:ScenePreservationRun;
  pictureBookReview?:PictureBookReview;replayAttempts?:Readonly<Partial<Record<number,number>>>;
  exhaustedFrameEdit?:ExhaustedFrameEdit;usedCurrentCorrection?:(page:number,attempt:number)=>boolean;pageRetryPolicy?:typeof BOUND_PAGE_RETRY_POLICY;
  savedPageRecovery?: typeof SAVED_PAGE_RECOVERY; pageRedraw?: typeof PAGE_REDRAW_RECOVERY;
  landmarkReviewCatalogue?: typeof LANDMARK_REVIEW_CATALOGUE; landmarkReviewContinuation?: SavedFrameReviewTarget;
  frameReviewContinuation?: SavedFrameReviewTarget;
  frameSweep?: FrameSweepControl;
  frameContinuityDraw?: FrameContinuityDrawPolicy; reviewCalibration?: typeof REVIEW_CALIBRATION; reviewErrorRecovery?: typeof REVIEW_ERROR_RECOVERY;
  singleInstance?: typeof SINGLE_INSTANCE_REVIEW;
  pageDelivery?: typeof PAGE_DELIVERY_LADDER; pageEvidence?: typeof PAGE_EVIDENCE_RECOVERY; companionScaleUnconfigured?: true;
  coverCameraRecovery?: typeof COVER_CAMERA_RECOVERY; coverContinuation?: SavedPageHold; ownerAcceptance?: unknown},
  terminalRender=false,resumePages?:Partial<Record<number,SavedPage>>,spentReviewReasks=0,
  verifiedReadmissionPrefix?:Readonly<Partial<Record<number,SavedPage>>>){
  const pages=[...args.pages],allowed=new Set(nativePageProofSteps(pages,attempts,options.reviewReask===true)),used=new Set<string>();
  if(options.exhaustedFrameEdit)for(const suffix of ['','_qa','_identity'])allowed.add('page_'+options.exhaustedFrameEdit.page+'_'+(attempts+(options.exhaustedFrameEdit.redraw?1:0))+suffix);
  if (options.coverContinuation) for (const suffix of ['', '_qa', '_identity']) allowed.add('page_0_2' + suffix);
  // page-delivery-ladder/v1: one safe redraw per page, in the third slot at most (its review keeps the one book-wide re-ask allowance).
  if (options.pageDelivery) for (const page of pages) for (const suffix of ['', '_qa', '_qa2', '_identity']) allowed.add(`page_${page}_${attempts}${suffix}`);
  let failed=false,failure:unknown,reasks=Object.values(verifiedReadmissionPrefix ?? resumePages ?? {}).reduce(
    (n,p)=>n+(p?.attempts.filter(a=>a.reviewReask!==undefined).length??0),
    spentReviewReasks + Number(!!options.landmarkReviewContinuation) + Number(!!options.frameReviewContinuation));
  if(reasks>NATIVE_BOOK_REVIEW_REASKS)fail('audition_call_limit');
  const check=()=>{if(failed)throw failure;args.check();};
  const stop=(error:unknown)=>{if(!failed){failed=true;failure=error;}};
  const checkedReview = async <T>(work:()=>Promise<T>, allowUnusableReview:boolean) => {
    try { const value=await work();check();return value; }
    catch(error) {
      const knownReview=allowUnusableReview && error instanceof Error && 'code' in error && typeof error.code==='string' &&
        UNUSABLE_REVIEW_CODES.has(error.code);
      if(options.pageRetryPolicy && !knownReview)stop(error);
      throw error;
    }
  };
  const begin=(step:string,kind:'render'|'review'|'identity')=>{
    if(!allowed.has(step)||used.has(step)||kind==='render'&&!/^page_[0-8]_[0-4]$/.test(step)||kind==='review'&&!/_qa2?$/.test(step)||kind==='identity'&&!step.endsWith('_identity'))fail('page_proof_step');
    check();
    // The owner's re-ask allowance is its own book-wide count, independent of the call and USD limits; past it the run ends (fatal code).
    if(kind==='review'&&step.endsWith('_qa2')){if(reasks>=NATIVE_BOOK_REVIEW_REASKS)fail('audition_call_limit');reasks++;}
    used.add(step);
  };
  const observed=trialPageRenderEvidence(args.render,args.save);
  const { savedPageRecovery, pageRedraw, ...auditionOptions } = options;
  if (pageRedraw !== undefined && (pageRedraw !== PAGE_REDRAW_RECOVERY || !savedPageRecovery)) fail('page_proof_scope');
  return illustrateReviewedAudition({...args,check,pages,...auditionOptions,pageAttempts:attempts,
    ...(verifiedReadmissionPrefix ? { verifiedReadmissionPrefix } : {}),
    ...(savedPageRecovery ? { savedPageRecovery: { version: savedPageRecovery, canReask: () => reasks < NATIVE_BOOK_REVIEW_REASKS,
      ...(pageRedraw ? { redraw: pageRedraw } : {}) } } : {}),
    ...(resumePages?{resume:{designs:{policy:reviewedAuditionPolicy(undefined,true,LANDMARK_COVERAGE_TOPOLOGY_VERSION,true),designs:auditionSheetDesigns(args.book,args.texts)},
      sheets:{},pages:resumePages,stepPrefix:'',durable:{version:'native-order-checkpoint/v1' as const,requestId:args.book.requestId,storyboardDigest:args.book.storyboardDigest}}}:{}),
    structuralAnatomy:true,landmarkTopology:LANDMARK_COVERAGE_TOPOLOGY_VERSION,referenceQualification:REFERENCE_QUALIFICATION_VERSION,
    // Saved-page recovery: a correction drawing the meter refused before dispatch is a named saved-frame hold, never a run stop.
    render:async(...a)=>{begin(a[0],'render');let v;try{v=await observed(...a);}catch(error){
      const refusedCorrection=!!savedPageRecovery&&(options.pageDelivery?/^page_[0-8]_[12]$/:/^page_[0-8]_1$/).test(a[0])&&error instanceof Error&&'code' in error&&
        error.code===AUDITION_PAGE_CORRECTION_BUDGET_EXHAUSTED;
      if(terminalRender&&!refusedCorrection)stop(error);throw error;}check();return v;},
    judge:async(...a)=>{if(a[6]!=='page')fail('page_proof_step');begin(a[0],'review');return checkedReview(()=>args.judge(...a),true);},
    identity:async(...a)=>{begin(a[0],'identity');return checkedReview(()=>args.identity(...a),false);}});
}
/** Explicit page-only boundary. No full-native guard/default changes and no authority granted by this composable engine primitive. */
export async function runNativePageProofFrames(args:Input){
  if(!args||Object.keys(args).some(k=>!keys.has(k))||!Array.isArray(args.pages)||args.pages.length<1||args.pages.length>2||
    args.pages.some((n,i)=>!Number.isInteger(n)||n<1||n>8||i>0&&n<=args.pages[i-1])||!nativeSource(args))fail('page_proof_scope');
  return fencedFrames(args,1,{sample:[...args.pages],sampleScaleGate:COMPANION_SCALE_SAMPLE_GATE});
}
/** The whole native book: the fixed cover + 8 frames, no sample stop, the engine's bounded correction ceiling per frame, and one
 *  identical re-ask of an unusable review answer per image (a structural slip in one answer is not a reason to end a whole book). */
export async function runNativeBookFrames(args:Input&{resumePages?:Partial<Record<number,SavedPage>>;
  verifiedReadmissionPrefix?:Readonly<Partial<Record<number,SavedPage>>>;
  materialFunctionPolicy?:MaterialFunctionPolicy;
  pictureBookReview?:PictureBookReview;spentReviewReasks?:number;replayAttempts?:Readonly<Partial<Record<number,number>>>;
  exhaustedFrameEdit?:ExhaustedFrameEdit;usedCurrentCorrection?:(page:number,attempt:number)=>boolean;
  pageRetryPolicy?: typeof BOUND_PAGE_RETRY_POLICY; savedPageRecovery?: typeof SAVED_PAGE_RECOVERY; pageRedraw?: typeof PAGE_REDRAW_RECOVERY;
  landmarkReviewCatalogue?: typeof LANDMARK_REVIEW_CATALOGUE; landmarkReviewContinuation?: SavedFrameReviewTarget;
  frameReviewContinuation?: SavedFrameReviewTarget;
  frameSweep?: FrameSweepControl;
  frameContinuityDraw?: FrameContinuityDrawPolicy; reviewCalibration?: typeof REVIEW_CALIBRATION; reviewErrorRecovery?: typeof REVIEW_ERROR_RECOVERY;
  pageDelivery?: typeof PAGE_DELIVERY_LADDER;
  /** book-record-continue/v1: on the ladder only (the floor ships the best safety-clean attempt, recorded). */
  bookContinuation?: typeof BOOK_RECORD_CONTINUE_V1;
  /** page-evidence-recovery/v1: on the ladder only (doubt is rechecked or reported; identity corrections name the measured cause). */
  pageEvidence?: typeof PAGE_EVIDENCE_RECOVERY;
  /** single-instance-review/v1: each page drawn and reviewed as one instant (saved-page recovery, no frame sweep). */
  singleInstance?: typeof SINGLE_INSTANCE_REVIEW;
  /** The order's offered companion has no approved numeric range (engineStoryboardContracts): its book carries no scale authority. */
  companionScaleUnconfigured?: true;
  replayLandmarkFrames?: true;
  coverCameraRecovery?: typeof COVER_CAMERA_RECOVERY; coverContinuation?: SavedPageHold }){
  if(!args)fail('page_proof_scope');
  const {resumePages,verifiedReadmissionPrefix,materialFunctionPolicy,pictureBookReview,spentReviewReasks,replayAttempts,exhaustedFrameEdit,usedCurrentCorrection,pageRetryPolicy,savedPageRecovery,pageRedraw,coverCameraRecovery,coverContinuation,landmarkReviewCatalogue,landmarkReviewContinuation,frameReviewContinuation,frameSweep,frameContinuityDraw,reviewCalibration,reviewErrorRecovery,singleInstance,pageDelivery,pageEvidence,companionScaleUnconfigured,replayLandmarkFrames,bookContinuation,...base}=args;
  if (singleInstance !== undefined && (singleInstance !== SINGLE_INSTANCE_REVIEW || savedPageRecovery !== SAVED_PAGE_RECOVERY || frameSweep))
    fail('page_proof_scope');
  if (bookContinuation !== undefined && (bookContinuation !== BOOK_RECORD_CONTINUE_V1 || pageDelivery !== PAGE_DELIVERY_LADDER)) fail('page_proof_scope');
  if (companionScaleUnconfigured !== undefined && companionScaleUnconfigured !== true) fail('page_proof_scope');
  if (pageEvidence !== undefined && (pageEvidence !== PAGE_EVIDENCE_RECOVERY || pageDelivery !== PAGE_DELIVERY_LADDER)) fail('page_proof_scope');
  if (pageDelivery !== undefined && (pageDelivery !== PAGE_DELIVERY_LADDER || pageRedraw !== PAGE_REDRAW_RECOVERY || frameSweep || coverContinuation ||
      landmarkReviewContinuation || frameReviewContinuation || replayLandmarkFrames || resumePages))
    fail('page_proof_scope');
  if (verifiedReadmissionPrefix && (!pageDelivery || resumePages || replayAttempts || exhaustedFrameEdit || coverContinuation ||
      landmarkReviewContinuation || frameReviewContinuation || frameSweep)) fail('page_proof_scope');
  if (frameContinuityDraw !== undefined && (!isFrameContinuityDrawPolicy(frameContinuityDraw) || savedPageRecovery !== SAVED_PAGE_RECOVERY || frameSweep))
    fail('page_proof_scope');
  if (reviewCalibration !== undefined && (reviewCalibration !== REVIEW_CALIBRATION || savedPageRecovery !== SAVED_PAGE_RECOVERY || frameSweep))
    fail('page_proof_scope');
  if (reviewErrorRecovery !== undefined && (reviewErrorRecovery !== REVIEW_ERROR_RECOVERY || savedPageRecovery !== SAVED_PAGE_RECOVERY || frameSweep))
    fail('page_proof_scope');
  if (savedPageRecovery !== undefined && (savedPageRecovery !== SAVED_PAGE_RECOVERY || pageRetryPolicy !== BOUND_PAGE_RETRY_POLICY))
    fail('page_proof_scope');
  if (pageRedraw !== undefined && (pageRedraw !== PAGE_REDRAW_RECOVERY || savedPageRecovery !== SAVED_PAGE_RECOVERY)) fail('page_proof_scope');
  if (landmarkReviewCatalogue !== undefined && (landmarkReviewCatalogue !== LANDMARK_REVIEW_CATALOGUE || !savedPageRecovery)) fail('page_proof_scope');
  if (replayLandmarkFrames !== undefined && (replayLandmarkFrames !== true || !landmarkReviewContinuation || resumePages))
    fail('page_proof_scope');
  if (landmarkReviewContinuation && (!landmarkReviewCatalogue || coverContinuation ||
      !Number.isInteger(landmarkReviewContinuation.pageNumber) || landmarkReviewContinuation.pageNumber < 1 || landmarkReviewContinuation.pageNumber > 8 ||
      !/^[a-f0-9]{64}$/.test(landmarkReviewContinuation.candidateSha) ||
      (!replayLandmarkFrames && Object.keys(resumePages ?? {}).length < landmarkReviewContinuation.pageNumber))) fail('page_proof_scope');
  if (frameReviewContinuation && (landmarkReviewContinuation?.pageNumber !== frameReviewContinuation.pageNumber ||
      landmarkReviewContinuation.candidateSha === frameReviewContinuation.candidateSha || !/^[a-f0-9]{64}$/.test(frameReviewContinuation.candidateSha)))
    fail('page_proof_scope');
  if (frameSweep && (!frameReviewContinuation || !savedPageRecovery || !pageRetryPolicy ||
      Object.keys(resumePages ?? {}).length !== frameSweep.held.pageNumber)) fail('page_proof_scope');
  if ((coverCameraRecovery !== undefined || coverContinuation) &&
      (coverCameraRecovery !== COVER_CAMERA_RECOVERY || savedPageRecovery !== SAVED_PAGE_RECOVERY))
    fail('page_proof_scope');
  if(materialFunctionPolicy!==undefined&&materialFunctionPolicy!==ENTITY_MATERIAL_FUNCTION_V2)fail('page_proof_scope');
  if(pageRetryPolicy!==undefined&&(pageRetryPolicy!==BOUND_PAGE_RETRY_POLICY||replayAttempts||exhaustedFrameEdit||spentReviewReasks!==undefined))
    fail('page_proof_scope');
  if((exhaustedFrameEdit===undefined)!==(usedCurrentCorrection===undefined)||exhaustedFrameEdit&&(
    !replayAttempts||resumePages||pictureBookReview!==PICTURE_BOOK_SPARSE_LANDMARK_REVIEW||
    !Number.isInteger(exhaustedFrameEdit.page)||!Number.isInteger(exhaustedFrameEdit.afterPage)||exhaustedFrameEdit.page<1||
    exhaustedFrameEdit.afterPage>8||exhaustedFrameEdit.afterPage<=exhaustedFrameEdit.page||
    replayAttempts[exhaustedFrameEdit.page]!==NATIVE_BOOK_PAGE_ATTEMPTS||!replayAttempts[exhaustedFrameEdit.afterPage]||
    !/^[a-f0-9]{64}$/.test(exhaustedFrameEdit.parentImageSha256)))fail('page_proof_scope');
  if(pictureBookReview!==undefined&&pictureBookReview!==PICTURE_BOOK_REVIEW&&pictureBookReview!==PICTURE_BOOK_SCALE_REVIEW&&
    pictureBookReview!==PICTURE_BOOK_SPARSE_LANDMARK_REVIEW)fail('page_proof_scope');
  if(spentReviewReasks!==undefined&&((pictureBookReview!==PICTURE_BOOK_SCALE_REVIEW&&pictureBookReview!==PICTURE_BOOK_SPARSE_LANDMARK_REVIEW)||
    !Number.isInteger(spentReviewReasks)||spentReviewReasks<1||spentReviewReasks>NATIVE_BOOK_REVIEW_REASKS))fail('page_proof_scope');
  if(replayAttempts&&(pictureBookReview!==PICTURE_BOOK_SPARSE_LANDMARK_REVIEW||resumePages||
    Object.entries(replayAttempts).some(([n,count])=>!/^[0-8]$/.test(n)||!Number.isInteger(count)||count!<1||count!>NATIVE_BOOK_PAGE_ATTEMPTS)))
    fail('page_proof_scope');
  if(!args||Object.keys(base).some(k=>!keys.has(k))||!Array.isArray(args.pages)||JSON.stringify(args.pages)!==JSON.stringify(NATIVE_BOOK_FRAMES)||!nativeSource(args,materialFunctionPolicy,companionScaleUnconfigured))fail('page_proof_scope');
  if(resumePages&&(Object.keys(resumePages).map(Number).sort((a,b)=>a-b).some((n,i)=>n!==i)||Object.values(resumePages).some(p=>!p||p.status!=='qa_supported')))fail('page_proof_scope');
  return fencedFrames(base,pageRetryPolicy ? 2 : NATIVE_BOOK_PAGE_ATTEMPTS,{reviewReask:true,pictureBookReview,replayAttempts,exhaustedFrameEdit,usedCurrentCorrection,pageRetryPolicy,savedPageRecovery,
    ...(pageRedraw?{pageRedraw}:{}), coverCameraRecovery, coverContinuation, landmarkReviewCatalogue, landmarkReviewContinuation, frameReviewContinuation, frameSweep,
    ...(frameContinuityDraw?{frameContinuityDraw}:{}), ...(reviewCalibration?{reviewCalibration}:{}), ...(reviewErrorRecovery?{reviewErrorRecovery}:{}),
    ...(singleInstance?{singleInstance}:{}), ...(pageDelivery?{pageDelivery}:{}), ...(pageEvidence?{pageEvidence}:{}), ...(companionScaleUnconfigured?{companionScaleUnconfigured}:{}),
    ...(bookContinuation?{bookContinuation}:{}),
    // book-record-continue/v1: a held storyboard is framed under the owner's standing acceptance, derived from this book and its review.
    ...(bookContinuation?(a=>a?{ownerAcceptance:a}:{})(bookContinuationStoryboardAcceptance(base.book,base.rawReview)):{})},true,
    resumePages,spentReviewReasks,verifiedReadmissionPrefix);
}
/**
 * native-cde-book/v2: the whole book with scene-preservation/v1 (same frames, attempts, latch, re-ask fence and allowlist as v1). Its input
 * mode is the offline proof only; the real runner refuses v2 before any claim until a qualified mapping/content source exists.
 */
export async function runNativeSceneBookFrames(args:Input&{scenePreservation:ScenePreservationRun}){
  const {scenePreservation,...rest}=args;
  if(!scenePreservation||scenePreservation.version!==SCENE_PRESERVATION_VERSION||scenePreservation.mode!==SCENE_PRESERVATION_MODE)fail('page_proof_scope');
  if(!rest||Object.keys(rest).some(k=>!keys.has(k))||!Array.isArray(rest.pages)||JSON.stringify(rest.pages)!==JSON.stringify(NATIVE_BOOK_FRAMES)||!nativeSource(rest))fail('page_proof_scope');
  return fencedFrames(rest,NATIVE_BOOK_PAGE_ATTEMPTS,{reviewReask:true,scenePreservation},true);
}
/** Real source/reference preflight: virtual saves only; every provider-shaped callback denied, sentinel at the first admitted page. */
export async function preflightNativePageProofFrames(args:Omit<Input,'render'|'judge'|'identity'|'save'|'progress'>){
  const sentinel=Object.assign(new Error('page_proof_preflight_boundary'),{code:'audition_cancelled'});let boundary=false;
  try{await runNativePageProofFrames({...args,save:()=>{},render:async step=>{if(step!=='page_'+args.pages[0]+'_0')fail('page_proof_preflight_scope');boundary=true;throw sentinel;},
    judge:async()=>fail('page_proof_preflight_provider'),identity:async()=>fail('page_proof_preflight_provider')});}
  catch(error){if(error!==sentinel)throw error;if(boundary){args.check();return;}}
  fail('page_proof_preflight_scope');
}
/** Book preflight: the whole-book admission up to the cover's first render, then every story page's own context through the page preflight. */
export async function preflightNativeBookFrames(args:Omit<Input,'render'|'judge'|'identity'|'save'|'progress'>){
  const sentinel=Object.assign(new Error('page_proof_preflight_boundary'),{code:'audition_cancelled'});let boundary=false;
  try{await runNativeBookFrames({...args,save:()=>{},render:async step=>{if(step!=='page_0_0')fail('page_proof_preflight_scope');boundary=true;throw sentinel;},
    judge:async()=>fail('page_proof_preflight_provider'),identity:async()=>fail('page_proof_preflight_provider')});}
  catch(error){if(error!==sentinel)throw error;}
  if(!boundary)fail('page_proof_preflight_scope');args.check();
  for(const page of NATIVE_BOOK_FRAMES.filter(n=>n>0))await preflightNativePageProofFrames({...args,pages:[page]});
}
