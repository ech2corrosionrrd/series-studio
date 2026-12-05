// Cloud copies of the backup (Cloudflare R2): one a day, kept 15 days. The deploy snapshot stays on the server disk,
// otherwise every deploy adds a full ~400 MB archive to the bucket (05.12.2026: 14.5 GB after 60 days).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const backup = readFileSync("deploy/series-lab/backup.sh", "utf8");
const install = readFileSync("deploy/series-lab/install-backup.sh", "utf8");

test("cloud copies are kept 15 days by default", () => {
  assert.match(backup, /keep_days=\$\{BACKUP_REMOTE_KEEP_DAYS:-15\}/);
  assert.match(install, /# BACKUP_REMOTE_KEEP_DAYS=15/);
});

test("BACKUP_OFFSITE=0 stops before the upload and keeps the last cloud copy's status", () => {
  const skip = backup.indexOf('if [ "${BACKUP_OFFSITE:-1}" = 0 ]; then');
  assert.ok(skip > 0, "the switch exists");
  const block = backup.slice(skip, backup.indexOf("fi", skip));
  assert.match(block, /note_status true full keep/);
  assert.match(block, /exit 0/);
  assert.ok(skip < backup.indexOf('"$rclone_bin" copy'), "the switch comes before the cloud upload");
  assert.ok(backup.indexOf('prune "$DEST/daily" 7') < skip, "the local snapshot is still saved and rotated");
});

test("the deploy snapshot does not go to the cloud; the 03:15 cron run does", () => {
  assert.match(install, /^BACKUP_OFFSITE=0 "\$BASE\/backup\.sh"$/m);
  assert.match(install, /^15 3 \* \* \* root \$BASE\/backup\.sh /m);
});
