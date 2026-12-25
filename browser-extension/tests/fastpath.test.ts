import { describe, expect, it } from "vitest";
import cases from "../../shared/fixtures/fastpath_cases.json";
import type { QuickAction } from "../src/protocol";
import { planButton, planText, planWithoutAi } from "../src/agent/fastpath";

// Every phrase and button means the same on the extension as on the desktop app: these cases
// are what the Python original (pc-daemon/agent/fastpath.py) makes of them.
describe("the fast path matches the desktop app's", () => {
  it.each(cases.phrases.map((c) => [c.text, c.plan] as const))("%s", (text, expected) => {
    expect(planText(text)).toEqual(expected);
  });

  it.each(cases.without_ai.map((c) => [c.text, c.plan] as const))("without an AI: %s", (text, expected) => {
    expect(planWithoutAi(text)).toEqual(expected);
  });

  it.each(cases.buttons.map((c) => [c.action, c.plan] as const))("button %s", (action, expected) => {
    expect(planButton(action as QuickAction, { url: "https://example.com/" })).toEqual(expected);
  });
});
