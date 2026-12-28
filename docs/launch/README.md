# Launch documents

Index of the files in `docs/launch/`. These pages record the v0.1 launch work (tracker #17).
Each track page names its branch, its tests and what stays open. The model policy is in
decision D13 in `docs/decisions.md`.

| File | What it is |
|---|---|
| `V0.1-ULTRACODE-PROMPT.md` | The launch prompt for the orchestrating session. |
| `PLAN.md` | The working plan: tracks, owned paths, contracts, gates, status and the spend ledger. |
| `RELEASE-NOTES-v0.1.0.md` | The release notes of v0.1.0, with the measured quality. |
| `RELEASE-NOTES-v0.2.0.md`, `RELEASE-NOTES-v0.3.0.md`, `RELEASE-NOTES-v0.4.0.md` | The release notes of the later releases. |
| `MODEL-AB.md` | The model A/B tests and the decision for each goal (D13). |
| `CI.md` | What `ci.yml` runs, and how to start, limit, download and judge a live run. |
| `EVAL.md` | The quality judge harness: export, draw, judge panel, aggregate, baseline. |
| `T0-model.md` | Track T0: `MiniMax-M3.1-Flash-Preview` registered and selectable per goal. |
| `T1-continuity.md` | Track T1: character state per page, claims fully shown, craft grammar audit. |
| `T2-renderer.md` | Track T2: renderer 0.4.0, props, scale, places, captions, story-state looks. |
| `T3-scope.md` | Track T3: size limits (D19), preflight, honest latency (D20). |
| `T5-product.md` | Track T5: the frontend surface (estimate, progress, failure wording). |
| `W2-renderer.md` | Track W2: renderer 0.5.0, legibility of heroes, key props, tails and settings. |
| `F1-dense-page.md` | Track F1: the dense-page failure loop and the repair hints. |
| `F2-integration.md` | Track F2: the integration of the backend and frontend tracks. |
| `F3-understanding.md` | Track F3: the statue guard that turned living people to stone, and its fix. |
| `F4-provider-errors.md` | Track F4: a provider refusal shows as itself and stops the job; Resume continues. |
| `F4-ui-check.md` | The provider-stop screens, checked in a real browser. |
| `W2-writer.md` | Track W2-writer: the repair-once checks and the writer skill rules. |
| `README.md` | This index. |

The v0.2 documents are indexed in `docs/v0.2/README.md`.

Other pages: `README.md` in the repository root, `docs/RUNNING.md` (run it), `docs/DEVELOPMENT.md` (verify it),
`docs/rebuild/STATE.md` (state of the system), `docs/rebuild/ACCEPTANCE.md` (the eight live runs of the rebuild and the v0.1 launch runs).
