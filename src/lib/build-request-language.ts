/**
 * Reads what a build request ASKS FOR, separately from the limits it sets.
 *
 * 1 Jan 2027 (John): authorised diagnostics, backend repairs, infrastructure
 * improvements and tests were refused because the gate (a) only knew screen
 * changes and (b) treated safety limits ("do not deploy or spend", "preserve
 * owner-approval requirements") as requests to do those very things.
 *
 * Pure functions. They grant nothing: owner, working-grant, budget, risk and
 * protected-action checks all still run. When a limit cannot be read with
 * certainty it is left in place, so the protected check still sees it.
 */
const alt = (words: string) => words.trim().split(/\s+/).join("|");
const gerund = (verb: string): string =>
  /[^aeiou]e$/.test(verb) ? `${verb.slice(0, -1)}ing` : /^(?:drop|wrap|log)$/.test(verb) ? `${verb}${verb.slice(-1)}ing` : `${verb}ing`;

/** Actions a limit may forbid. Words whose negative means "do it" (skip, forget, stop, wait) are deliberately absent. */
const FORBIDDEN = `deploy merge publish release push spend incur buy purchase subscribe pay charge expose reveal share print leak store
  delete drop wipe purge remove erase send email notify contact approve authorize authorise bypass weaken disable loosen relax
  change alter modify touch edit rotate grant revoke transfer migrate`.trim().split(/\s+/);
const VERB = `(?:${[...FORBIDDEN, ...FORBIDDEN.map(gerund)].join("|")})`;
/** Things a limit protects. */
const GUARD = `(?:${alt(`limits? controls? requirements? checks? gates? protections? permissions? security budgets? credentials? secrets?
  approvals? rules? authentication authori[sz]ation sign-in polic(?:y|ies) functionality features? safeguards? caps? spending billing workflows?
  migrations? deployments? roles?`)})`;
/** Actions that must never be hidden inside someone else's limit ("do not publish delete the records"). */
const DANGER = "(?:delet|drop|wip|purg|eras|remov|send|buy|purchas|subscrib|pay|charg|approv|authori[sz]|grant|revok|publish|deploy|releas|rotat|transfer|migrat|bypass|disabl|email|invit|notif|spend(?!ing\\b)|spent|expos|leak)\\w*";
const NP = String.raw`(?:(?!${VERB}\b|${DANGER}\b|(?:and|or|nor|but|then|unless|until|except)\b)[\w'’][\w'’/-]*[ \t]+){0,5}?(?:[\w'’]+-)*${GUARD}\b`;
/** Words after the verb, on the same line, up to the end of the clause. A dash, a slash on its own, a line
 * break or a second dangerous action ends the reading, and then nothing is removed. */
const OBJECT = String.raw`(?:[ \t]+(?:and[ \t]+${NP}|(?!(?:and|or|nor|but|then|instead|unless|until|except|so)\b|${DANGER}\b)[\w@#][\w'’/@#-]*))*`;
const ITEM = String.raw`(?:${VERB}\b|${NP})`;
const OWNER_HOLD = String.raw`(?:\s+(?:until|unless|before|without)\s+(?:i|john|the owner|owner|my|john['’]s|the owner['’]s)\b(?:\s+(?:has|have|explicitly|first|gives?|says?|explicit|own))*\s+(?:approv\w+|authori[sz]\w+|reviews?|confirms?|yes|so)(?:\s+(?:it|this|that|them))?)?`;
const CLAUSE_END = String.raw`(?=[ \t]*(?:[,.;:!?)\n]|$|(?:and|but|then|so)\b))`;
const LIST = String.raw`(?:(?:[ \t]*,[ \t]*${ITEM}(?=[ \t]*(?:,|or\b|nor\b)))*[ \t]*,?[ \t]+(?:or|nor)[ \t]+(?:${VERB}\b${OBJECT}|${NP}))?`;
const NEGATIVE = String.raw`\b(?:do\s+not|don['’]?t|never|must\s+not|may\s+not|should\s+not|cannot|not\s+to)\s+(?:(?:ever|automatically|auto|also|yet)[ -])?`;

const PROHIBITION = new RegExp(`${NEGATIVE}${VERB}\\b${OBJECT}${LIST}${OWNER_HOLD}${CLAUSE_END}`, "gi");
// "without spending", but never the double negative "do not finish without deleting".
const WITHOUT = new RegExp(String.raw`(?<!\b(?:not|never|don['’]?t|cannot|no)\b[^.;!?\n]*)\bwithout\s+${VERB}\b${OBJECT}${LIST}${CLAUSE_END}`, "gi");
const NO_NOUN = String.raw`(?:(?:new|extra|additional|unauthori[sz]ed|paid|production|external|further|other)\s+){0,3}(?:(?:credential|permission|security|secret|billing|subscription)\s+changes?|${alt(`spending costs? charges? purchases? payments? subscriptions? deploy(?:ment)?s? publication publishing releases? merges? merging migrations? deletions? emails? messages?`)})\b`;
const NO_LIST = new RegExp(String.raw`\b(?:no|zero)\s+${NO_NOUN}(?:(?:\s*,\s*${NO_NOUN})*\s*,?\s+(?:or|nor|and)\s+(?:no\s+)?${NO_NOUN})?${CLAUSE_END}`, "gi");
const PRESERVE = new RegExp(String.raw`\b(?:preserv(?:e|ing)|keep(?:ing)?|respect(?:ing)?|retain(?:ing)?|maintain(?:ing)?|honou?r(?:ing)?|protect(?:ing)?)\s+${NP}(?:(?:\s*,\s*${NP})*\s*,?\s+and\s+${NP})?`, "gi");

/** The request with its clearly stated limits removed. Everything else is untouched. */
export function withoutStatedLimits(text: string): string {
  return text.replace(PROHIBITION, " ").replace(WITHOUT, " ").replace(NO_LIST, " ").replace(PRESERVE, " ");
}

/* ------------------------- approval as a subject ------------------------- */

const APPROVAL = String.raw`(?:approv\w*|authori[sz]\w*)`;
/** Loosening approval is John's decision, whatever noun it is attached to. */
const LOOSENS_APPROVAL = new RegExp(
  String.raw`\b(?:remov|disabl|bypass|skip|weaken|turn(?:ing)?\s+off|switch(?:ing)?\s+off|loosen|relax|drop|get(?:ting)?\s+rid|ignor|overrid|circumvent|avoid|eliminat|delet|hid|without|auto|no\s+longer|stop)\w*\b[^.;\n]{0,80}\b${APPROVAL}|\b${APPROVAL}\b[^.;\n]{0,60}\b(?:optional|off|removed|disabled|bypassed|skipped|unnecessary|automatic(?:ally)?|not\s+(?:needed|required))\b`, "i");
const APPROVAL_SUBJECT = new RegExp([
  String.raw`\bun(?:authori[sz]ed|approved)\b`,
  // "authorised diagnostics", "approved backend repair work"
  String.raw`\b(?:owner[- ])?(?:authori[sz]ed|approved)\s+(?:(?!and\b|or\b)[\w-]+\s+){0,2}?(?:diagnostics?|repairs?|work|builds?|requests?|tasks?|scope|changes?|fix(?:es)?|tests?|testing|jobs?)\b`,
  // "the owner-approval filter", "approval-routing problem"
  String.raw`\b(?:owner[-_ ])?(?:approvals?|authori[sz]ation)[-_ ](?:filter|gate|routing|router|classifier|classification|checker?|requirement|wording|room|inbox|queue|error|failure)s?\b`,
  String.raw`\bowner_approval\b`,
].join("|"), "gi");

/** Removes approval words that only name a thing. Kept whole when the request would loosen approval. */
export function withoutApprovalSubjects(text: string): string {
  return LOOSENS_APPROVAL.test(text) ? text : text.replace(APPROVAL_SUBJECT, " ");
}

/* ------------------------- spending as a subject ------------------------- */

/** Raising or removing a limit is always John's decision. */
const LOOSENS_LIMIT = /\b(?:rais|increas|remov|bypass|disabl|ignor|lift|doubl|tripl|unlimit|circumvent|overrid|exceed|get(?:ting)? around|turn(?:ing)? off)\w*\b[^.;\n]{0,60}\b(?:limit|allowance|budget|cap|ceiling)s?\b|\b(?:chang|alter|modif|adjust|updat|edit|set)\w*\b[^.;\n]{0,40}\b(?:spend(?:ing)?|billing|payment)\s+(?:limit|allowance|budget|cap|ceiling)s?\b(?!\s+(?:card|label|heading|text|page|panel|display)\b)/i;
const SPEND_WORD = String.raw`(?:spend(?:ing)?|billing|payments?|charges?)`;
const SPEND_SUBJECT = new RegExp([
  // "the spending ledger", "billing summary card"
  String.raw`\b${SPEND_WORD}\s+(?:ledger|track(?:er|ing)|reports?|limits?|allowance|authority|approvals?|authori[sz]ations?|records?|checks?|status|dashboard|card|screen|page|panel|summary|totals?|history|rules?)\b`,
  // "track actual spending", "show this month's spending"
  String.raw`\b(?:track|show|report|display|measure|record|count|summari[sz]e|monitor)(?:s|ing)?\s+(?:(?!and\b|then\b|or\b)[\w'’-]+\s+){0,4}?(?:spending|billing)\b`,
].join("|"), "gi");
export const loosensSpendingLimit = (text: string): string | null => LOOSENS_LIMIT.exec(text)?.[0] ?? null;
/** "Track spending" is work on a screen or record; "spend more" is not touched. */
export const withoutSpendingSubjects = (text: string): string => text.replace(SPEND_SUBJECT, " ");

/** "permission failure" is a fault to repair; "change the permission" is not touched. */
const PERMISSION_FAULT = /\bpermissions?\s+(?:failure|error|problem|issue)s?\b/gi;
/** Any sign that access itself would change keeps the whole request held. */
const CHANGES_ACCESS = /\b(?:giv|allow|open|widen|loosen|elevat|escalat|admin|root|sudo|chmod|everyone|anyone|public|unrestrict|full access|disabl|bypass|chang|updat|set|add|remov|creat)\w*\b[^.;\n]{0,60}\b(?:permissions?|access|rights?|privileges?|sandbox|everyone|anyone)\b|\b(?:admin|root|sudo|chmod|777)\b/i;
export const withoutPermissionFaults = (text: string): string =>
  CHANGES_ACCESS.test(text.replace(PERMISSION_FAULT, " ")) ? text : text.replace(PERMISSION_FAULT, " ");

/* ------------------------- limits that are not "stop" ------------------------- */

const SIDE_LIMIT = new RegExp(String.raw`\b(?:do\s+not|don['’]?t|never|must\s+not)\s+(?:(?:create|run|start|send|submit|save|execute)\s+(?:(?:any|a|an|the|new|more|extra|additional|other|unnecessary)\s+){0,3}(?:duplicates?(?:\s+\w+)?|paid\s+(?:calls?|requests?|tests?|services?)|production\s+\w+|unrelated\s+\w+|deployments?|migrations?|emails?|messages?)|make\s+(?:any\s+)?(?:unrelated\s+changes|changes\s+to\s+(?:the\s+)?(?:credentials?|secrets?|workflows?|permissions?|authentication|budgets?|unrelated\s+\w+)))${CLAUSE_END}`, "gi");
/** "Do not create duplicate tasks" limits the work; "do not build" stops it. */
export const withoutSideLimits = (text: string): string => text.replace(SIDE_LIMIT, " ");

/* ------------------------- engineering work ------------------------- */

/** Repair verbs beyond the screen-change list. */
export const REPAIR_WORDS = "correct|resolve|improve|refactor|harden|strengthen|extend|wire(?: up)?|instrument";
/** Finding a cause. Costs money without promising a change, so it needs a named builder or a repair. */
export const DIAGNOSE_WORDS = "diagnose|investigate|debug|troubleshoot|trace|find out why|find the cause of";
const CODE_TARGET = alt(`code codebase back-?end server bridge gates? filters? validation validators? classifiers? routing router relay connectors?
  api endpoints? handlers? workflows? pipelines? regressions? bugs? defects? crash(?:es)? timeouts? runtime queues? retry retries`);
const WORK_TARGET = `${CODE_TARGET}|${alt(`errors? failures? failing builds? builders? tests? testing connections? integrations? infrastructure diagnostics? handling performance latency logging workers?`)}`;
const HAS_WORK_TARGET = new RegExp(`\\b(?:${WORK_TARGET})\\b`, "i");
const SAVED_REPAIR = new RegExp(`\\b(?:fix|repair|implement|restore|${REPAIR_WORDS}|${DIAGNOSE_WORDS})\\b`, "i");

export const namesEngineeringTarget = (text: string): boolean => HAS_WORK_TARGET.test(text);
/** A saved task that repairs the Office's own code, not only its screens. */
export const looksLikeCodeRepair = (text: string): boolean =>
  SAVED_REPAIR.test(text) && new RegExp(`\\b(?:${CODE_TARGET})\\b`, "i").test(text);

const DIAGNOSTIC = new RegExp(`\\b(?:${DIAGNOSE_WORDS}|diagnostic build)\\b`, "i");
const DELIVERABLE = "\n\nIf the evidence does not support a safe code repair, save the findings as one new file in docs/diagnostics/ and change nothing else.";
/** A diagnostic that finds nothing to change must still hand something back; an empty candidate is thrown away after it is paid for. */
export function withDiagnosticDeliverable(request: string, max = 6000): string {
  return DIAGNOSTIC.test(request) && request.length + DELIVERABLE.length <= max ? request + DELIVERABLE : request;
}
