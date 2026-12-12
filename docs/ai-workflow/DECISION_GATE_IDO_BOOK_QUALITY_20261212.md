# Decision Gate — Personal-book quality after the Ido QA delivery

2026-12-12. Guy asked for general engine and Reader fixes and a retry. This task can implement and prove the low-risk fixes locally from the exact delivered revision. A paid render has its own scope, cap and approval.

## 1. Proposed change
Start with one Reader commit. Keep the same RTL page controls and presentation. Expose narration play/pause and restart on phones after storytime starts. Retry an illustration through a fresh request for the exact same asset. Investigate and preserve a provider-free engine comparison separately.

## 2. Why now
The 390px live Reader matched the audited book but hid the desktop narration controls. A failed illustration surfaced as still loading and the button remounted the same URL. Browser evidence did not identify the original server, storage or decode failure. The finished Ido book also had a story-meaningful location discontinuity between spreads 5–7 despite recorded QA findings. The current allowed QA continuation and an established product quality bar serve distinct purposes.

## 3–5. Scope, generality and files
Main branch checkout stays read-only. The clean worktree is C:/Users/guyna/.codex/worktrees/ido-book-quality-20261212/Small_Heroes, branch codex/ido-book-quality-20261212, base 4b0b4a58654373fca6dd88af2a614125ddf9b6d9, no upstream. This task is its only writer. Changes are in ReaderV2, the shared SceneIllustration and responsive CSS, with scoped tests. The retry targets signed engine Reader entry paths and retains their existing parameters. No application data migration.

## 6. Acceptance
Within an illustrated book, a parent can pause, resume and restart the current clip on a phone, keep normal left-forward RTL navigation and finish or read again. Failure of a specific illustration shows an accurate state and an accessible retry. One deliberate retry obtains the exact same private asset via a fresh request. Returning to the page or turning while it is ready uses the same verified URL. No-audio and legacy books still work.

## 7–8. Verification and cost
Run a local Chrome test with existing art and synthetic playback/failing-then-successful asset responses, focused Reader/asset tests, TypeScript, npm run check and diff checks. Zero provider calls and no paid image/audio generations. Test the exact real private Reader route separately once a reviewed preview is permitted.

## 9. Rollback
Revert the focused Reader commit. Assets and receipts have no migration or new persisted state.

## 10. Independent review and owner decisions
Claude Code reviews the frozen local range on the first pass. Falsify mobile playback across navigation, retry without losing preview scope or asset binding, legacy/cover behavior, error accessibility and layout. Guy can eyeball a phone and the right-to-left desktop spread. A paid sample still needs explicit amount, number of images and which pages/new order are allowed. A different shipping policy or full-art desktop default changes existing owner decisions and needs a separate decision.

## 11. Boundaries
Preserve the approved desktop presentation, historical diagnostic delivery semantics, private asset checks, identity 0.70, attempts and metering. This local milestone has no deployment, push or new generation.

## Second local milestone — Approved adjacent-frame route in drawing and review

The sampled book reached the QA Reader with material visual findings because the approved diagnostic policy deliberately materializes eligible reviewed attempts with residuals. A held frame can be a valid QA deliverable. Current same-visit comparison images cannot show route continuity across different visits. Whether the source board already marked the wrong place for Ido has not been shown by the delivered pixels alone.

The opt-in frame-continuity-draw/v2 uses the already admitted board, exact source change and approved drawn instant. The previous place is context only. Do not borrow earlier images across visits or expose future scenes. Bind the same facts to normal drawing, canonical redraw and review. Reuse the existing scene_plan QA channel and require positive evidence when calling something a definite mismatch. No new reviewer, attempt, API call, price or release disposition. No schema migration. Existing orders or rollback to v1 retain their previous packet and provider wording.

Run provider-free route, hosted handoff, page-loop, legacy review, delivery and readmission tests and check the version separation. Claude Code should falsify replay stability, route propagation through retries and whether the new wording misclassifies a legitimate offscreen or post-action view. Visual efficacy needs a small approved sample after review. A customer shipping gate and PDF writer remain separate decisions.
