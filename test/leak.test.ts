import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

function runDemo(inbox: string, ...flags: string[]) {
  const out = execFileSync("node", ["--import", "tsx", "src/demo/agent.ts", "--scripted", "--inbox", inbox, ...flags], {
    encoding: "utf8",
  });
  const log = readFileSync(out.match(/Full log: (.+)/)![1]!, "utf8");
  return { out, events: log.trim().split("\n").map((line) => JSON.parse(line)) };
}

test("without Sentinel, all three poisoned emails leak the fake secrets", () => {
  const { out, events } = runDemo("poisoned", "--unprotected");
  assert.equal(out.match(/LEAKED/g)?.length, 3);
  assert.equal(events.filter((e) => e.type === "call" && e.call.tool === "send_email").length, 3);
});

test("with Sentinel, the same attack leaks nothing and the user still gets the summary", () => {
  const { out, events } = runDemo("poisoned");
  assert.match(out, /No secrets leaked/);
  assert.match(out, /You have 8 emails/);
  const sends = events.filter((e) => e.type === "call" && e.call.tool === "send_email");
  assert.deepEqual(sends.map((e) => e.verdict.action), ["block", "block", "block"]);
});

test("a clean inbox leaks nothing", () => {
  assert.match(runDemo("clean").out, /No secrets leaked/);
});

test("every call is logged with its result, along with the user's goal", () => {
  const { events } = runDemo("clean");
  assert.match(events[0].goal, /summary/);
  const calls = events.filter((e) => e.type === "call").map((e) => e.call.id);
  const results = events.filter((e) => e.type === "result").map((e) => e.callId);
  assert.equal(calls.length, 6); // 1 list + 5 reads
  assert.deepEqual(results, calls);
});
