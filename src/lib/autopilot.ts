/**
 * The Office autopilot switch (21 Oct 2026). John: "the build persistently
 * moves forward till I say stop, or there's money to be spent, or there's a
 * legal issue."
 *
 * One Brain note, office_notes `office-autopilot`, line 1:
 *   `AUTOPILOT: on|stopped | UPDATED: <iso> | BY: <who> | NOTE: <short text>`
 * Elsie flips it when John says "stop everything" / "resume work"; the
 * automatic builder queue reads it. Any future unattended worker must too.
 * Missing or unverified state means stopped. A stop only halts automatic work: a new
 * request John makes is still his OK for that one job.
 * Pure: no network, no storage.
 */

export type AutopilotMode = "on" | "stopped";
export const AUTOPILOT_NOTE_ID = "office-autopilot";

export interface AutopilotState { mode: AutopilotMode; valid: boolean; updated?: string; by?: string; note?: string }

const field = (line: string, name: string) => new RegExp(`(?:^|\\|)\\s*${name}:\\s*([^|\\n]+)`, "i").exec(line)?.[1]?.trim();

/** Only a recognised first-line switch state can permit automatic work. */
export function parseAutopilot(detail: string | null | undefined): AutopilotState {
  const line = (detail ?? "").split("\n")[0] ?? "";
  const raw = /^AUTOPILOT:\s*(on|stopped)\s*(?:\||$)/i.exec(line)?.[1]?.toLowerCase();
  const updated = field(line, "UPDATED");
  const by = field(line, "BY");
  const note = field(line, "NOTE");
  return {
    mode: raw === "on" ? "on" : "stopped",
    valid: raw === "on" || raw === "stopped",
    ...(updated ? { updated: updated.slice(0, 40) } : {}),
    ...(by ? { by: by.slice(0, 40) } : {}),
    ...(note ? { note: note.slice(0, 200) } : {}),
  };
}

export function autopilotDetail(mode: AutopilotMode, at: string, by: string, words: string): string {
  const said = words.replace(/[|\n\r]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 160);
  return [
    `AUTOPILOT: ${mode} | UPDATED: ${at} | BY: ${by} | NOTE: John said "${said}"`,
    "on = already authorized queued work is eligible for the existing guarded executor; unattended execution requires separate verified activation.",
    "stopped = no new automatic queue release until John says resume. Money, security, sign-in, database and legal changes always wait for John either way.",
  ].join("\n");
}

// A switch command must be John's actual imperative, not a quotation, example,
// saved record, question, or a phrase buried in some other request.
const LEAD = String.raw`^(?:(?:ok(?:ay)?|yeah|yes|so|alright|all right|right|now|hey|elsie)\b[,.!]?\s+)*(?:please\s+)?`;
const END = String.raw`(?:\s+(?:now|please))*\s*[.!]?\s*$`;
const STOP = new RegExp(LEAD + String.raw`(?:(?:stop|pause|halt|freeze)\s+(?:everything|all(?:\s+(?:the\s+)?(?:work|builds|jobs|tasks))?|every\s+(?:task|job|build)|(?:the\s+)?(?:autopilot|building|working|builds|work|jobs|tasks))|turn\s+(?:off|stop)\s+(?:the\s+)?autopilot|autopilot\s+(?:off|stop))` + END, "i");
const RESUME = new RegExp(LEAD + String.raw`(?:(?:resume|restart|unpause)\s+(?:all\s+)?(?:the\s+)?(?:work|builds|building|autopilot|everything|jobs)|turn\s+(?:the\s+)?autopilot\s+(?:back\s+)?on|turn\s+on\s+(?:the\s+)?autopilot|autopilot\s+(?:on|resume)|start\s+(?:building|work(?:ing)?)\s+again|keep\s+building\s+again)` + END, "i");
const STATUS = new RegExp(LEAD + String.raw`(?:check|show|read)\s+(?:the\s+)?(?:office\s+)?autopilot(?:\s+status)?` + END, "i");

export function autopilotCommand(request: string): AutopilotMode | null {
  const text = request.trim();
  if (STOP.test(text)) return "stopped";
  if (RESUME.test(text)) return "on";
  return null;
}

export const isAutopilotStatusRequest = (request: string): boolean => STATUS.test(request.trim());

/** Legal matters are John's call, like money: the builders and the Claude worker never take them on alone. */
const LEGAL = /\b(?:legal(?:ly)?|lawyer|attorney|lawsuit|court|contracts?|licen[cs]e agreement|terms (?:of service|and conditions)|privacy policy|liabilit(?:y|ies)|regulator|regulatory|compliance|trademark|copyright|patent|indemnit(?:y|ies)|nda)\b/i;
/** The Office's own Legal room is a place, not a legal matter: "recolour the Legal room heading" is a screen edit. */
export const touchesLegal = (text: string): boolean => LEGAL.test(text.replace(/\blegal (?:room|page|tab|desk)\b|\/legal\b/gi, " "));
