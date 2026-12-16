import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// The production job is allowed to start only for the explicit publish step.
// Expectations below are the current workflow, not a second copy of its if.

const source = readFileSync(
  new URL("../.github/workflows/deploy.yml", import.meta.url),
  "utf8",
);

const CONDITIONS = {
  "github.event_name == 'workflow_dispatch' || github.ref_name != 'main'": (event, ref) =>
    event === "workflow_dispatch" || ref !== "main",
  "github.event_name == 'workflow_dispatch'": (event) => event === "workflow_dispatch",
  "github.event_name == 'workflow_dispatch' && github.ref_name == 'main'": (event, ref) =>
    event === "workflow_dispatch" && ref === "main",
};

function starts(text, event, ref) {
  const jobsAt = text.indexOf("\njobs:\n");
  if (jobsAt < 0) {
    throw new Error("deploy workflow has no jobs block");
  }
  const trigger = text.slice(0, jobsAt);
  if (!new RegExp("^ {2}" + event + ":", "m").test(trigger)) {
    return false;
  }
  if (event === "push") {
    const start = trigger.search(/^ {2}push:/m);
    const rest = trigger.slice(start);
    const boundary = rest.slice(1).search(/\n {2}[a-z]/);
    const block = boundary < 0 ? rest : rest.slice(0, boundary + 1);
    const bracket = block.match(/branches:\s*\[([^\]]+)\]/);
    if (!bracket) {
      throw new Error("push trigger has no branch list");
    }
    const names = bracket[1].split(",").map((name) => name.trim().replace(/['"]/g, ""));
    if (!names.includes(ref)) {
      return false;
    }
  }
  const conditionMatch = text.slice(jobsAt).match(/\n {4}if: \$\{\{([^}]+)\}\}/);
  if (!conditionMatch) {
    return true;
  }
  const condition = conditionMatch[1].replace(/\s+/g, " ").trim().replaceAll('"', "'");
  const rule = CONDITIONS[condition];
  if (!rule) {
    throw new Error(`unrecognised publish condition: ${condition}`);
  }
  return rule(event, ref);
}

function usesPublishGate(text) {
  return (
    text.includes("require_publish_checks.py") ||
    text.includes("/.github/workflows/deploy-worker.yml@") ||
    text.includes("/.github/workflows/validate-static.yml@")
  );
}

const PUBLISH_GATE = "d1b1b308301c1413788a201bbcc128e117495f8d";

function checksPassedJob(text) {
  const start = text.search(/^ {2}checks-passed:/m);
  if (start < 0) {
    return "";
  }
  const rest = text.slice(start);
  const boundary = rest.slice(1).search(/\n {2}[a-z0-9-]/);
  return boundary < 0 ? rest : rest.slice(0, boundary + 1);
}

// A valid explicit publish is workflow_dispatch on main, with the waiting
// gate. The wait is not attached to a push. Any other decision refuses.
function explicitPublishAllowed(text) {
  if (!starts(text, "workflow_dispatch", "main") || starts(text, "push", "main")) {
    return false;
  }
  const jobsAt = text.indexOf("\njobs:\n");
  if (jobsAt < 0 || /^ {2}push:/m.test(text.slice(0, jobsAt))) {
    return false;
  }
  const job = checksPassedJob(text);
  return (
    job.includes("require_publish_checks.py") &&
    job.includes(`ref: ${PUBLISH_GATE}`) &&
    /^ {4}timeout-minutes: 35$/m.test(job) &&
    job.includes('ATLAS_PUBLISH_WAIT_SECONDS: "1800"') &&
    job.includes('ATLAS_PUBLISH_POLL_SECONDS: "15"') &&
    job.includes("steps.decide.outputs.decision != 'publish'") &&
    job.includes("exit 1")
  );
}

test("a valid production publish is allowed", () => {
  assert.equal(starts(source, "workflow_dispatch", "main"), true);
  assert.equal(usesPublishGate(source), true);
  assert.equal(explicitPublishAllowed(source), true);
});

test("a push to main is refused", () => {
  assert.equal(starts(source, "push", "main"), false);
});

test("any other main event is refused", () => {
  for (const event of ["pull_request", "workflow_run", "schedule"]) {
    assert.equal(starts(source, event, "main"), false, event);
  }
});

test("a push-to-main workflow is detected", () => {
  const invalid = [
    "on:",
    "  push:",
    "    branches: [main]",
    "jobs:",
    "  deploy:",
    "    uses: AtlasReaper311/atlas-infra/.github/workflows/deploy-worker.yml@example",
    "",
  ].join("\n");
  assert.equal(starts(invalid, "push", "main"), true);
  assert.equal(starts(source, "push", "main"), false);
});

test("an invalid publish is refused", () => {
  const pushMain = [
    "on:",
    "  push:",
    "    branches: [main]",
    "jobs:",
    "  checks-passed:",
    "    timeout-minutes: 35",
    "    steps:",
    "      - name: Check out publish gate",
    `        ref: ${PUBLISH_GATE}`,
    "      - name: Decide whether production can publish",
    "        env:",
    '          ATLAS_PUBLISH_WAIT_SECONDS: "1800"',
    "        run: python3 .atlas-publish-gate/scripts/require_publish_checks.py",
    "      - name: Block a publish whose checks have not passed",
    "        if: ${{ steps.decide.outputs.decision != 'publish' }}",
    "        run: exit 1",
    "",
  ].join("\n");
  const staleGate = source
    .replace(PUBLISH_GATE, "c129326d68fcec0481eb475c4b101d6a3ffe7eb7")
    .replace("timeout-minutes: 35", "timeout-minutes: 10")
    .replace('          ATLAS_PUBLISH_WAIT_SECONDS: "1800"\n', "");
  const missingWait = source.replace('          ATLAS_PUBLISH_WAIT_SECONDS: "1800"\n', "");

  assert.equal(explicitPublishAllowed(source), true);
  assert.equal(explicitPublishAllowed(pushMain), false);
  assert.equal(starts(pushMain, "push", "main"), true);
  assert.equal(explicitPublishAllowed(staleGate), false);
  assert.equal(starts(staleGate, "workflow_dispatch", "main"), true);
  assert.equal(explicitPublishAllowed(missingWait), false);
  assert.equal(starts(missingWait, "workflow_dispatch", "main"), true);
});
