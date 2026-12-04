# MiniMax video implementation plan

**Goal:** Add `/video` to the existing workspace with MiniMax H3 text/image prompts, background jobs, progress, playable results and recoverable local history.

**Architecture:** Use native asynchronous H3 creation at `POST /v2/video_generation`. Persist the upstream task ID, then query `GET /v2/query/video_generation/:task_id` through our local task resource. The pricing page generates generic chat examples which incorrectly route H3 to the text adapter. Never automatically resubmit a generation.

**Scope:** `minimax-video.js` owns provider adaptation, persistence and task routes; `frontend/src/MiniMaxVideo.tsx` and CSS own the page. Integrate navigation, SPA routing, scripts and README without overwriting existing image changes. Model selection comes from the authenticated catalog. Duration, ratio and supported resolution are actual native request fields. References are compressed and supplied as first-frame content; first-frame requests use adaptive ratio and follow the reference image.

- [x] Add and run contract tests for catalog filtering, single native submission, asynchronous task lifecycle, reference compression, adaptive first-frame ratio, timeout ambiguity and disk recovery.
- [x] Implement the independent `/api/video` router and persist task metadata under `.cache/video-tasks/`; never persist credentials or reference image data.
- [x] Build the responsive page with task restoration, explicit submit, status recovery and result links.
- [x] Verify focused tests, existing tests, TypeScript, production build and browser navigation. Validate the reported failure with exactly one real generation; never automatically repeat paid submissions.

**Validation:** 25 native video contract tests passed, including durable task IDs, concurrent idempotency, GET-only recovery, query failure recovery, error sanitization, parameter forwarding and adaptive first-frame ratio. Full existing suite, strict video TypeScript check, production build, JavaScript syntax and whitespace checks passed. Browser verified the generation button stays locked throughout an active job and unlocks on completion; image mode disables the ratio selector with “跟随参考图”, while text mode restores the previously selected fixed ratio.

**Real generation evidence (2026-12-04):** Exactly one MiniMax-H3 job was created using the user's existing prompt and reference (632×801), with requested 15 seconds / 768P / 9:16. Native task `task_0fN5MfbFUh8MZVRfZSsU8dxnCS3fjYeg` succeeded after approximately 248 seconds. Browser video metadata measured 15.083333 seconds / 768×960, readyState 4, no media error. The query's `ratio: 9:16` echoed the request rather than the encoded dimensions. Based on this result and the first-frame API contract, new image requests explicitly use `ratio: adaptive`; the completed historical record retains its original requested ratio. The page was rebuilt and reloaded, its draft/reference restored, and successful playback reverified without another generation.

**Protocol correction:** Live empty-content probes reached both deployed video plugins (`byaiden_minimax`, `hailuo`) at `/v2/video_generation`, confirming native route dispatch without generating a video. Replaced chat/SSE contract tests with native task lifecycle, durable ID recovery, query-only retries and structured parameter checks.
