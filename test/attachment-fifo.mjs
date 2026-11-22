import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Attachment/resource validation happens before a worker and its deadline exist. Opening a FIFO
// for reading must not wait for a writer before checking that the input is a regular file.
const dir = await mkdtemp(join(tmpdir(), "pi-delegate-attachment-fifo-"));
try {
  const fifo = join(dir, "reference.txt");
  const alias = join(dir, "reference-link.txt");
  execFileSync("mkfifo", [fifo]);
  await symlink(fifo, alias);
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    const { withAttachments, readTextFiles } = await import(process.argv[1]);
    for (const path of process.argv.slice(2)) {
      await assert.rejects(() => withAttachments("Review this file.", [path]), /not a regular file/);
      await assert.rejects(() => readTextFiles([path], "resources"), /resources: .*not a regular file/);
    }
  `, new URL("../dist/attachments.js", import.meta.url).href, fifo, alias], {
    encoding: "utf8", timeout: 5_000,
  });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
  console.log("  OK -> attachments/resources reject named pipes and their symlinks without waiting for a writer");
} finally {
  await rm(dir, { recursive: true, force: true });
}
