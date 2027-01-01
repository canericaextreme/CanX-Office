/**
 * Deterministic Office builder selection and direct-build gate.
 * John's current words choose the builder; a model tool call never does.
 * Codex stays the default when John has not named Claude.
 */
import { classifyManagerRisk } from "./manager-work.functions";
import { officeBuildProtectedMatch, CHANGE_WORDS } from "./codex-task-handoff";
import { DIAGNOSE_WORDS, REPAIR_WORDS, namesEngineeringTarget, withoutSideLimits } from "./build-request-language";
import { isClaudeStatusCommand, isCodexStatusCommand } from "./codex-status-command";

export type OfficeBuilder = "codex" | "claude";
export const BUILDER_LABEL: Record<OfficeBuilder, string> = { codex: "Codex", claude: "Claude" };

export type BuilderChoice = { builder: OfficeBuilder; named: boolean } | { conflict: true };

/** "Codex only" / "only Claude" marks the one builder; the other name may then appear as a reviewer. */
const exclusive = (name: string) => new RegExp(String.raw`\b${name}[ -]only\b|\bonly (?:use )?${name}\b`, "i");

/** Builder John named in his own request. Both named = ask, never guess,
 * unless exactly one is marked "only" (e.g. "Codex only … Claude may review").
 */
export function builderChoiceFor(request: string): BuilderChoice {
  // "the Claude button", "ChatGPT and the Claude tabs" name a thing on the screen, not the builder.
  const builderWords = request
    .replace(/\b(?:ChatGPT and (?:the )?Claude|Claude and (?:the )?ChatGPT)\b/gi, "colleague")
    .replace(/\b(?:the |a |that |this )?claude (?:buttons?|tabs?|links?|access|cards?|reviews?|panels?|icons?|chat|connection)\b/gi, "colleague control");
  const claude = /\bclaude\b/i.test(builderWords);
  const codex = /\bcodex\b/i.test(request);
  if (claude && codex) {
    const claudeOnly = exclusive("claude").test(request);
    const codexOnly = exclusive("codex").test(request);
    if (claudeOnly !== codexOnly) return { builder: claudeOnly ? "claude" : "codex", named: true };
    return { conflict: true };
  }
  if (claude) return { builder: "claude", named: true };
  if (codex) return { builder: "codex", named: true };
  return { builder: "codex", named: false };
}

const DISCUSSION = /\b(for example|e\.g\.|example|hypothetical(?:ly)?|what if|suppose|imagine|how (?:would|could|to)|would (?:it|you|claude|codex)|could (?:claude|codex)|should (?:i|we)|read[ -]?only|no changes|no builds|don['’]?t (?:prepare|draft|put together|work on|broaden|pass|assign|queue|hand off|build|start|send|submit|execute|run|act|create|save|make changes)|do not (?:prepare|draft|put together|work on|broaden|pass|assign|queue|hand off|build|start|send|submit|execute|run|act|create|save|make changes)|not yet|just (?:asking|checking|discussing|planning)|explain)\b/i;
// A noun such as "build" or "fix" in a status report is never permission.
// Accept commands (including polite "Can you fix …?"), not arbitrary mentions.
// 21 Oct: spoken requests ("Claude has to fix …", "You need to pass the task …",
// "I want you to add …", "Go ahead and fix …") count like the bare command.
const COMMAND_PREFIX = String.raw`^(?:please\s+)?(?:(?:only\s+)?(?:claude|codex|elsie)(?:[ -]only)?[,:]?\s+)?(?:(?:can|could|would) you\s+)?(?:(?:you|we)\s+)?(?:(?:(?:need|needs|have|has|got) to|gotta|must)\s+)?(?:i (?:want|need|would like|['’]d like) (?:you|claude|codex|elsie) to\s+)?(?:go ahead and\s+|let['’]?s\s+)?(?:please\s+)?`;
const CHANGE = String.raw`(?:prepare|draft|put together|work on|broaden|${CHANGE_WORDS})`;
const BUILD_INTENT = new RegExp(`${COMMAND_PREFIX}${CHANGE}\\b|^(?:please\\s+)?(?:have|ask) (?:claude|codex|elsie) (?:to )?${CHANGE}\\b`, "i");
// Explicit builder dispatch wording: "Start a new Codex build to repair ...".
const BUILD_KIND = String.raw`(?:(?:codex|claude|diagnostic|repair|maintenance|back-?end|infrastructure|regression|test)\s+){0,2}`;
const DIRECT_START = new RegExp(`${COMMAND_PREFIX}(?:start|launch|submit|run|kick off)\\s+(?:a |the )?(?:new |fresh )?${BUILD_KIND}build\\s+to\\s+(?:build|implement|fix|repair|change|update|add|remove|${REPAIR_WORDS}|${DIAGNOSE_WORDS})\\b`, 'i');
// 1 Jan 2027: engineering work John authorises by name ("Claude, diagnose …", "harden the relay").
// The sentence must name a technical target. Finding a cause alone also needs a named builder, so
// "Elsie, investigate the error" stays a question for her and never becomes paid work.
const REPAIR_INTENT = new RegExp(`${COMMAND_PREFIX}(?:${REPAIR_WORDS})\\b`, "i");
const DIAGNOSE_INTENT = new RegExp(`${COMMAND_PREFIX}(?:${DIAGNOSE_WORDS})\\b`, "i");
const hasEngineeringIntent = (text: string): boolean => sentences(text).some(part => namesEngineeringTarget(part)
  && (REPAIR_INTENT.test(part) || (DIAGNOSE_INTENT.test(part) && /\b(?:claude|codex)\b/i.test(text))));
export const isDirectBuildCommand = (request: string): boolean =>
  sentences(request).some(part => DIRECT_START.test(part));
const TASK_INTENT = new RegExp(`${COMMAND_PREFIX}(?:prepare|draft|put together|work on|broaden|execute|carry out|run|start|do|begin|pass|kick off) (?:the |this |my |that |whatever )?(?:saved |existing |waiting )?(?:task|job|work|assignment)\\b|${COMMAND_PREFIX}(?:send|submit) (?:the |this |my )?(?:saved |existing )?(?:task|job) to (?:elsie|claude|codex|the builder)\\b`, "i");
// Resume wording is permission to address an exact saved task, not permission
// to invent its scope or start another attempt. The executor still reads its
// status, existing receipt, owner, risk and protected scope before dispatch.
const FOLLOWUP_TASK_INTENT = new RegExp(`${COMMAND_PREFIX}(?:(?:finish|complete|continue|resume)(?: working on| work on)?|carry on(?: with)?|keep (?:working|going)(?: on| with)?)\\s+(?:the |this |that |my |our )?(?:saved |existing |current |waiting |unfinished )?(?:task|job|assignment|fix|repair|loop(?: test)?)\\b|${COMMAND_PREFIX}get\\s+(?:the |this |that )?(?:task|job|fix|repair|loop test)\\s+(?:done|finished|completed)\\b`, 'i');
// Spoken "do it" after a task was just saved: "Put that into work", "Go ahead", "Proceed with it".
const FOLLOW_UP = new RegExp(String.raw`${COMMAND_PREFIX}(?:(?:do|start|finish|build|implement|fix) (?:it|that|this|them)(?: now)?|go ahead|proceed|carry on|get (?:it|that|this) done|get (?:on|started on|going on) (?:it|that|this)|make (?:it|that) happen|put (?:it|that|this|them) (?:into|in|to) (?:work|action|motion|the build(?:er)?)|send (?:it|that|this) (?:through|off|over|to (?:the )?build(?:er)?)|implement the change)\b`, "i");
// "Proceed with moving the Claude tab", "go ahead with the fix".
// Continuing a saved task/job ("carry on with that job") stays a task command, never a new build.
const PROCEED_WITH = /^(?:please\s+)?(?:proceed|go ahead|get started)\s+(?:with|on)\s+(?:the |this |that )?(?:\w+ing|change)\b/i;

// What John wants the screen to do, said as a wish: "I want the button to say …",
// "It should only say Work with Claude". Wishes to know or see status are not changes.
const DESIRE = new RegExp(String.raw`^(?:i (?:want|need|would like|['’]d like)|we need) (?:the|it|this|that|them|my|our|its|every|each|all|elsie['’]s)\b(?!.*\b(?:status|summary|report|news|overview|progress|update on)\b)|^(?:it|the [\w'’ -]{1,40}?) (?:should|needs to|has to|must) (?:only |just )?(?:say|read|show|open|look|match|display|sit|go|be)\b|^(?:they|it|these|those|both(?: of them)?|the [\w'’ -]{1,40}?) (?:need|needs|has|have) to be (?:\w+ed|\w+en|apart|separate|side by side|bigger|smaller|wider|narrower|higher|lower|shorter|taller|closer|further apart)\b|^(?:they|it|these|those|both(?: of them)?|the [\w'’ -]{1,40}?) (?:should|must) be (?:\w+ed|apart|separate|side by side|bigger|smaller|wider|narrower|higher|lower|closer|further apart)\b`, "i");
// Spoken openers before the real instruction: "Okay,", "Yeah,", "No, it's not done."
const OPENER = /^(?:(?:ok(?:ay)?|yeah|yes|yep|no|nope|so|alright|all right|right|well|um+|uh+|hey|and|but|now|then|also|just)\b[,.!]?\s+)+/i;
const sentences = (text: string): string[] =>
  text.trim().split(/(?<=[.!?;])\s+/).map(part => part.replace(OPENER, "").trim()).filter(Boolean);
// Spoken requests often put the order after a comma: "the buttons are overlapped, just separate them".
const clauses = (text: string): string[] =>
  sentences(text).flatMap(part => [part, ...part.split(/,\s+/).slice(1).map(c => c.replace(OPENER, "").trim())]).filter(Boolean);
/** Any sentence of John's request is a direct change instruction or a clear wish for one. */
const hasBuildIntent = (text: string): boolean => hasEngineeringIntent(text) || clauses(text).some(part => BUILD_INTENT.test(part) || DESIRE.test(part) || PROCEED_WITH.test(part));
/** Carrying out a saved task: a run/pass/resume command, a spoken "do it", or John saying the change itself again. */
const hasTaskIntent = (text: string): boolean => hasBuildIntent(text) || clauses(text).some(part => TASK_INTENT.test(part) || FOLLOWUP_TASK_INTENT.test(part) || FOLLOW_UP.test(part));

const EXPLICIT_HANDOFF = /^(?:please\s+)?(?:elsie[,:]?\s+)?(?:pass|send|hand off|hand over|assign|queue)\s+(?:this |the |my )?(?:task|job|assignment|request)?\s*(?:to\s+(?:elsie|claude|codex)\b|for\s+(?:elsie|claude|codex)\b)/i;
const HANDOFF_PREFIX = /^(?:please\s+)?(?:elsie[,:]?\s+)?(?:pass|send|hand off|hand over|assign|queue)\s+(?:it |this |the |my )?(?:task |job |assignment |request )?(?:to|for)\s+(?:the\s+)?(?:builder|elsie|claude|codex)(?:\s+(?:next|after (?:the|its) current (?:build|job|task)))?\s*[:,\-–—]\s*/i;

/** The owner's scope after an explicit "pass this task to Claude:" routing prefix.
 * The prefix only names our internal builder; every other word is still checked.
 */
export const stripBuilderHandoffPrefix = (request: string): string => request.trim().replace(HANDOFF_PREFIX, "");

/** John asked to queue the work behind the builder's current job rather than start now. */
export const requestAsksToQueue = (request: string): boolean =>
  /^(?:please\s+)?(?:elsie[,:]?\s+)?queue\b/i.test(request.trim()) || /\b(?:after (?:the|its|his|her) current (?:build|job|task)|when (?:claude|codex) (?:is )?(?:free|finishe?s|done)|next in (?:line|the queue))\b/i.test(request);

/** Treat clear handoffs as actions, without overriding explicit stop conditions. */
export const requestIsDiscussionOnly = (request: string): boolean => {
  // "Do not create duplicate tasks" limits the work; it does not stop it.
  const text = withoutSideLimits(request.trim());
  const explicitStop = /\b(?:do not|don't|don’t|never|must not|no)\s+(?:prepare|draft|put together|work on|broaden|pass|assign|queue|hand off|build|start|send|submit|execute|run|act|create|save|make changes)\b|\b(?:not yet|read[ -]?only|hypothetical(?:ly)?|for example|just (?:asking|checking|discussing|planning))\b|\bput (?:it |that |this |them |everything |the [\w'’ -]{1,30}?)?on (?:pause|hold)\b|\b(?:hold off|pause (?:it|that|this))\b|^(?:okay,?\s+)?stop\b|(?:^|[,;.:]\s*|\bbut\s+|\band\s+)(?:okay,?\s+)?(?:wait|pause)\b(?!\s+(?:button|time|timer|screen|icon|label))/i;
  if (explicitStop.test(text) || /^no[,:]\s*(?:please\s+)?(?:prepare|draft|put together|work on|broaden|pass|send|assign|queue)\b/i.test(text)) return true;
  if (EXPLICIT_HANDOFF.test(text) && !/\b(?:what if|suppose|imagine|how (?:would|could|to)|should (?:we|I)|just discuss(?:ing)?|discuss whether)\b/i.test(text)) return false;
  // "Fix the relay and explain the cause" is an order; "Explain how to fix it" is not.
  const ordered = BUILD_INTENT.test(sentences(text)[0] ?? "") || DIRECT_START.test(sentences(text)[0] ?? "");
  return DISCUSSION.test(ordered ? text.replace(/\bexplain\b|\bhow to\b/gi, " ") : text);
};

/** Intake advice only. Never grants permission or replaces action-specific guards.
 * Estimates describe a draft; coordinated transaction/plan-change verbs still
 * require John's decision. Keep the original wording and task IDs untouched.
 */
export function taskIntakeKind(request: string): "discussion" | "owner-decision" | "preparation" | "handoff" | "other" {
  if (requestIsDiscussionOnly(request)) return "discussion";
  const scope = stripBuilderHandoffPrefix(request);
  // Examine imperative clauses, not a protected noun inside a proposal title.
  const clauses = sentences(scope).flatMap(part => part.split(/\s+(?:and(?: then)?|then|but|also)\s+|,\s*/i));
  const decision = clauses.some(part => {
    const command = part.trim().replace(OPENER, "").replace(new RegExp(COMMAND_PREFIX, "i"), "");
    return /^(?:buy|purchase|subscribe|pay|spend|charge|upgrade|downgrade|cancel|switch)\b|^change\b.*\b(?:subscription|billing|paid|service plan)\b/i.test(command);
  });
  if (decision) return "owner-decision";
  if (hasBuildIntent(scope) && /\b(?:proposal|draft|campaign|cost estimates?|options|recommendations?)\b/i.test(scope)
    && new RegExp(`${COMMAND_PREFIX}(?:prepare|draft|put together|work on|broaden)\\b`, "i").test(scope)) return "preparation";
  if (EXPLICIT_HANDOFF.test(request.trim())) return "handoff";
  return "other";
}

/** Current owner intent is checked on every build entry point, not model scope. */
export function taskExecutionRefusal(request: string): string | null {
  if (requestIsDiscussionOnly(request)) return "That reads as discussion or a read-only request, so no task was executed.";
  return (hasTaskIntent(request) || (EXPLICIT_HANDOFF.test(request.trim()) && /\b(?:task|job|assignment)\b|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i.test(request))) ? null : "I didn't hear a change to make in that, so I didn't send anything to the builder. Tell me the change, like \"move the Claude button down a bit\", or say \"do it\" for the job I just saved.";
}

/**
 * Server-side check of the ACTUAL current owner request before a direct
 * start_<builder>_build call dispatches. Returns a refusal reason or null.
 */
export function directBuildRefusal(request: string, builder: OfficeBuilder): string | null {
  // A quoted owner instruction after this explicit handoff prefix is still
  // the owner's scope. Keep the original request for builder/risk selection.
  const text = stripBuilderHandoffPrefix(request.trim().replace(/^(?:please\s+)?pass this to (?:the )?(?:builder|codex|claude):\s*/i, ""));
  const choice = builderChoiceFor(request);
  if ("conflict" in choice) return "Your request names both Claude and Codex. Say which one builder should do it; nothing was sent.";
  if (choice.builder !== builder) return `Your request chose ${BUILDER_LABEL[choice.builder]}, so nothing was sent to ${BUILDER_LABEL[builder]}.`;
  if (isCodexStatusCommand(text) || isClaudeStatusCommand(text) || (/\?\s*$/.test(text) && !hasBuildIntent(text) && !isDirectBuildCommand(text))) return "That was a status question, so no build was started.";
  if (requestIsDiscussionOnly(request)) return "That reads as discussion or an example, so no build was started.";
  if (taskIntakeKind(request) === "owner-decision") return "This request requires the existing owner decision check; no build was started.";
  if (taskIntakeKind(request) === "preparation") return "This is preparation for Elsie, not an Office code build; use the existing task intake.";
  if (!hasBuildIntent(text) && !isDirectBuildCommand(text)) return "I couldn't find a change or repair to make in that, so I didn't start a build. Tell me the change, like \"move the Claude button down a bit\", or the repair, like \"Claude, fix the relay error handling\".";
  if (classifyManagerRisk(`start_${builder}_build`, request) !== "green") return "This request is not green-light work, so no build was started.";
  const held = officeBuildProtectedMatch(stripBuilderHandoffPrefix(request));
  if (held) return `This request includes a protected action (${held.category}), so no build was started.${held.word ? ` The word that caused it: "${held.word}".` : ""}`;
  return null;
}
