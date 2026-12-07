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

test("the deploy snapshot has its own folder: it never takes a daily slot and never goes to the cloud", () => {
  const start = backup.indexOf('if [ "${BACKUP_MODE:-full}" = deploy ]; then');
  assert.ok(start > 0, "deploy mode exists");
  const block = backup.slice(start, backup.indexOf("\nfi", start));
  assert.match(block, /\$DEST\/deploy\/\$STAMP/);
  assert.match(block, /prune "\$DEST\/deploy" "\$\{BACKUP_DEPLOY_KEEP:-5\}"/);
  assert.match(block, /note_status true full keep/);
  assert.match(block, /exit 0/);
  assert.ok(start < backup.indexOf('slot="$DEST/daily/$STAMP"'), "it leaves before the daily slot is made");
  assert.match(install, /^BACKUP_MODE=deploy "\$BASE\/backup\.sh"$/m);
  assert.match(install, /^VERIFY_DRILL_DIR=deploy "\$BASE\/verify-backup\.sh" drill$/m);
  assert.match(readFileSync("deploy/series-lab/verify-backup.sh", "utf8"), /sub=\$\{VERIFY_DRILL_DIR:-daily\}/);
  assert.match(install, /^15 3 \* \* \* root \$BASE\/backup\.sh /m);
});

// 06.12.2026: backup.sh encrypted with -iter 200000 while the cloud drill decrypted with openssl's default count,
// so the weekly check reported "does not decrypt". Every decrypt must use the same count as the encrypt.
test("cloud copies are decrypted with the same PBKDF2 iteration count they were encrypted with", () => {
  const verify = readFileSync("deploy/series-lab/verify-backup.sh", "utf8");
  const setup = readFileSync("deploy/series-lab/setup-offsite.sh", "utf8");
  const docs = readFileSync("docs/DEPLOY-PLATFORM.md", "utf8");
  assert.match(backup, /openssl enc -aes-256-cbc -pbkdf2 -iter 200000 /);
  assert.match(verify, /for iter in "-iter 200000" ""; do/);
  assert.match(verify, /openssl enc -d -aes-256-cbc -pbkdf2 \$iter /);
  for (const line of setup.split("\n").filter((l) => /openssl enc/.test(l))) assert.match(line, /-iter 200000/);
  assert.match(docs, /openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:BACKUP_PASSPHRASE/);
});
