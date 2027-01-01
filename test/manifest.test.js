import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const manifest = JSON.parse(
  readFileSync(new URL("../extension/manifest.json", import.meta.url), "utf8"),
);

function readExtensionFile(name) {
  return readFileSync(new URL(`../extension/${name}`, import.meta.url), "utf8")
    .replace(/\r\n/g, "\n");
}

test("content scripts never reuse the same file across worlds at the same run_at", () => {
  const entries = manifest.content_scripts || [];
  for (let left = 0; left < entries.length; left += 1) {
    for (let right = left + 1; right < entries.length; right += 1) {
      const first = entries[left];
      const second = entries[right];
      const firstWorld = first.world || "ISOLATED";
      const secondWorld = second.world || "ISOLATED";
      if (firstWorld === secondWorld || first.run_at !== second.run_at) {
        continue;
      }
      const overlap = (first.js || []).filter((file) =>
        (second.js || []).includes(file),
      );
      assert.deepEqual(
        overlap,
        [],
        `Chromium only injects a file once per frame and run_at, so ${overlap.join(", ")} would be skipped in one world`,
      );
    }
  }
});

test("main world loads lobby data, audio control, then the runtime", () => {
  const main = manifest.content_scripts.find(
    (entry) => entry.world === "MAIN",
  );
  assert.ok(main);
  assert.deepEqual(main.js, [
    "lobby-data.main.js",
    "audio-control.js",
    "lobby-runtime.js",
  ]);
  assert.equal(main.run_at, "document_idle");
});

test("lobby-data.main.js stays identical to lobby-data.js", () => {
  assert.equal(
    readExtensionFile("lobby-data.main.js"),
    readExtensionFile("lobby-data.js"),
  );
});

test("isolated world entry loads the bridge client before content.js", () => {
  const isolated = manifest.content_scripts.find((entry) => !entry.world);
  assert.ok(isolated);
  assert.ok(isolated.js.includes("diagnostics.js"));
  assert.ok(isolated.js.includes("lobby-data.js"));
  assert.ok(isolated.js.includes("panel-state.js"));
  assert.ok(
    isolated.js.indexOf("bridge-client.js") < isolated.js.indexOf("content.js"),
  );
});
