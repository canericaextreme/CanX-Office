# CanX Office independent operation: release, proof and undo

Prepared 1 January 2027 by Claude. Nothing here is live until John approves it.

## What changes
| Part | Before | After |
|---|---|---|
| Build gate | Refused fair repair wording because of words in its own limits | Reads what is being asked; dangerous orders are still refused |
| Spending | AI calls counted, builds not | One database ledger reserves money before every AI call and Office build |
| Codex cost | No ceiling | Each build is metered and cut off at US$1.90 |
| Background work | Only while an Office screen was open | `elsie-scheduled-poll.yml` works a shift about every five minutes |
| Messages | Squeezed into 2,000-character task fields | Saved message records, same tools for ChatGPT and Claude |
| Checking | Builder's own word | The other company checks each step; three tries at most, then John is asked once |

## Limits that stay
- Merging, publishing, deleting, credentials and limits are never done by the worker.
- "Elsie, stop everything" stops new background work. Unreadable switch = stopped.
- ChatGPT and Claude in John's own apps cannot be woken. They see waiting messages when they connect.
- GitHub's schedule is not exact. Shifts can start late; `read_office_project` shows when the worker was last seen.
- Not counted in the ledger: Lovable, hosting, database, subscriptions, and builds started by hand on GitHub.

## Release order (each needs John's approval)
1. Replace the repository secret `ANTHROPIC_API_KEY` (GitHub, Settings, Secrets and variables, Actions). Never in a chat.
2. Merge the release pull request. That applies the two migrations dated 20270101 and deploys the changed functions.
3. Confirm both workflows passed and both migrations are recorded. If either failed, stop: do not publish.
4. Confirm Lovable shows the merge commit, then publish the app and confirm the published commit.
5. Read-only checks: spending status answers, `read_office_messages` works from Claude and ChatGPT, and the worker records a shift while autopilot is still stopped.
6. John says "Elsie, resume work". Then run the proof below.

The old app keeps working between steps 2 and 4. Until step 4 its own builds are not counted.

## Live proof project
Title: **Show when Elsie's background worker was last seen**

> Show on the Work Board, in plain words, when Elsie's background worker was last seen, so John can tell at a glance whether work continues with the Office closed.
> Step 1: write three short messages for working, quiet for over an hour, and never seen.
> Step 2: build it as a draft change with tests, reading the existing project status. Display only.

Why this one: it is useful, small, display-only, and needs planning, writing, building, both checks and a report. Expected cost: about C$1 to C$4. Most it can hold for one build: C$3.

It passes only if all of these are true, read from records rather than from Elsie's summary:
- John's Office screen stays closed from "start" until the final report.
- No approval is requested inside the allowance.
- Each step has a claim, a result and a check by the other company.
- A real draft pull request exists with its checks finished.
- The ledger shows a reservation before each paid step and a receipt after each build.
- ChatGPT and Claude, in their own apps, each read a message and answer it under the same thread.
- Nothing was merged or published.

## Undo
- At once: "Elsie, stop everything".
- Code: revert the release merge; the functions redeploy the old code. Republish the previous app version.
- Database: leave the new tables and columns in place. They only add, and the old code ignores them.

Replaces `docs/elsie-phase-four-activation.md`.
