import assert from "node:assert/strict";
import { coordinatorSchema, createCoordinatorTools } from "../dist/coordinator.js";
import { waitForMany } from "../dist/core.js";

const plan = coordinatorSchema.parse({ tasks: [{ prompt: "planned work" }] });
const call = async (tools, name, args = {}, signal) =>
  (await tools.find((tool) => tool.name === name).execute("test", args, signal)).structuredContent;
const empty = { settled: [], pending: [], continueIds: [], sessions: [] };
const nextTick = () => new Promise((resolve) => setImmediate(resolve));

// With no launched children, there is nothing to wait for in any mode. This covers a
// coordinator checking its dispatch receipts before launch and after startup failed.
for (const until of ["settled", "all_settled", "progress"]) {
  const controller = new AbortController();
  let finished = false;
  const waiting = waitForMany([], { until, timeoutMs: 1000, signal: controller.signal })
    .then((value) => { finished = true; return value; });
  try {
    await nextTick();
    assert.equal(finished, true, `an empty ${until} wait must not spend its timeout`);
    assert.deepEqual(await waiting, empty);
  } finally {
    controller.abort();
    await waiting;
  }
}

const tools = createCoordinatorTools(plan, process.cwd(), {
  startBatch: async () => { throw new Error("startup refused"); },
  waitForMany,
});
for (const afterFailure of [false, true]) {
  if (afterFailure) await assert.rejects(call(tools, "delegate_start_batch"), /startup refused/);
  const controller = new AbortController();
  let finished = false;
  const waiting = call(tools, "delegate_wait", { until: "settled", timeoutMs: 1000 }, controller.signal)
    .then((value) => { finished = true; return value; });
  try {
    await nextTick();
    assert.equal(finished, true, "an empty coordinator returns its receipts immediately");
    assert.deepEqual(await waiting, { ...empty, nextAction: "finish" });
  } finally {
    controller.abort();
    await waiting;
  }
}

// A dispatch already in progress is not an empty team. A simultaneous wait must
// include its child after startup, preserving the existing dispatch/wait contract.
const starting = Promise.withResolvers();
const observed = [];
const pendingTools = createCoordinatorTools(plan, process.cwd(), {
  startBatch: () => starting.promise,
  waitForMany: async (ids) => {
    observed.push(ids);
    return { settled: ids, pending: [], continueIds: [],
      sessions: ids.map((sessionId) => ({ sessionId, state: "done", pendingQuestions: 0 })) };
  },
});
const dispatch = call(pendingTools, "delegate_start_batch");
let finished = false;
const waiting = call(pendingTools, "delegate_wait", { until: "settled", timeoutMs: 1000 })
  .then((value) => { finished = true; return value; });
await nextTick();
assert.equal(finished, false, "a wait must include a dispatch whose startup is pending");
assert.deepEqual(observed, []);
starting.resolve({ requested: 1, started: 1, sessionIds: ["child"],
  sessions: [{ index: 0, sessionId: "child", state: "running" }] });
await dispatch;
assert.deepEqual((await waiting).settled, ["child"]);
assert.deepEqual(observed, [["child"]]);

console.log("  OK -> empty waits finish immediately; coordinator waits still include pending dispatches");
