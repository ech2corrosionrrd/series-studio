// phase3.sh removes old series-lab images after a deploy: the newest KEEP_IMAGES stay for a rollback, the image
// just deployed is never removed, and nothing outside the series-lab repository (other projects on the shared host,
// the shared build cache) is touched.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const phase3 = readFileSync("deploy/series-lab/phase3.sh", "utf8");
const step = phase3.slice(phase3.indexOf('echo "==> 9. old images'), phase3.indexOf('echo "done'));

test("step 9 runs after the smoke check and keeps 5 images by default", () => {
  assert.ok(step.length > 0, "step 9 exists");
  assert.ok(phase3.indexOf('echo "==> 8. smoke"') < phase3.indexOf('echo "==> 9. old images'));
  assert.match(step, /keep_images=\$\{KEEP_IMAGES:-5\}/);
});

test("only series-lab images are listed and removed, never the deployed one", () => {
  assert.match(step, /docker images series-lab /);
  assert.match(step, /docker rmi "series-lab:\$tag"/);
  assert.match(step, /\[ "\$tag" != "\$REV" \]/);
  assert.doesNotMatch(step, /builder prune|system prune|image prune/);
});
