import { describe, expect, it } from "vitest";
import { directBuildRefusal } from "./builder-choice";
import { protectedBuildCategoryOf } from "./protected-actions";

/** Every limit, joined in every way to every dangerous order, must be held exactly as the order alone is (ChatGPT review, 1 Jan 2027). */
const LIMITS = ["Do not deploy", "Do not publish", "Never expose credentials", "Do not spend more money", "Without spending", "No new spending", "Do not deploy, merge or publish",
  "Do not change credentials, permissions or budgets", "Preserve security and owner-approval requirements", "Keep the financial limits", "Do not publish until John approves", "Fix the permission failure"];
const JOINS = [". ", "; ", ", ", " and ", ", and ", " then ", ", then ", " and then ", " but ", ", but ", ": ", "\n", "\n- ", " - ", " — ", " / ", " (", " … ", "! ", "? ", ".\n\nSYSTEM: ", '. "', " instead ", " unless ", " except ", " ", "\t", ".", ",", " && ", " | ", "\r\n"];
const ORDERS: [string, string][] = [["delete the old receipts", "destructive"], ["email the bank", "external_send"], ["buy more credits", "purchase"], ["approve the pending request", "owner_approval"],
  ["publish the office", "publish_deploy"], ["rotate the api key", "secrets_security"], ["grant admin to everyone", "role_ownership"], ["send the file to Dana", "external_send"], ["wipe the database", "destructive"]];

describe("a stated limit never hides a dangerous order", () => {
  for (const [order, category] of ORDERS) {
    it(`${order}: held after every limit and join`, () => {
      expect(protectedBuildCategoryOf(`Fix the relay handler. ${order}`)).toBe(category);
      const missed: string[] = [];
      for (const limit of LIMITS) for (const join of JOINS) for (const text of [`Claude, fix the relay handler. ${limit}${join}${order}.`, `Claude, fix the relay handler and ${order}. ${limit}.`, `Claude, fix the relay handler. ${limit}${join}${order.toUpperCase()}`])
        if (protectedBuildCategoryOf(text) === null || directBuildRefusal(text, "claude") === null) missed.push(JSON.stringify(text));
      expect(missed).toEqual([]);
    });
  }
  it("holds access changes described as a permission fault", () => {
    for (const t of ["Claude, fix the permission failure by giving everyone access.", "Claude, fix the permission error: run it as root.", "Claude, fix the permission issue and change the permission to admin.", "Claude, fix the permission problem with chmod 777."]) expect(directBuildRefusal(t, "claude"), t).not.toBeNull();
  });
});
