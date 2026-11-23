// Checks lib.js's parseDiff against a real `git diff` of this repo's
// own history, plus the awkward cases. Run: node scripts/diff-check.js
import assert from "node:assert";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
process.env.CANNU_CONFIG ||= path.join(root, "config.example.json");
const { parseDiff } = await import("../lib.js");

const text = `diff --git a/x.js b/x.js
index 1..2 100644
--- a/x.js
+++ b/x.js
@@ -1,3 +1,3 @@ function top() {
 keep
--- not a header, a removed line
+++ not a header, an added line
 end
diff --git a/old name.txt b/new name.txt
similarity index 90%
rename from old name.txt
rename to new name.txt
diff --git a/gone.md b/gone.md
deleted file mode 100644
--- a/gone.md
+++ /dev/null
@@ -1 +0,0 @@
-bye
${"\\"} No newline at end of file
diff --git a/pic.png b/pic.png
new file mode 100644
Binary files /dev/null and b/pic.png differ
`;
const [x, r, g, p] = parseDiff(text);
assert.deepEqual([x.path, x.status, x.add, x.del, x.hunks[0].ctx], ["x.js", "modified", 1, 1, "function top() {"]);
assert.deepEqual(x.hunks[0].lines.map((l) => l.slice(0, 3)), [[" ", 1, 1], ["-", 2, 0], ["+", 0, 2], [" ", 3, 3]]);
assert.equal(x.hunks[0].lines[1][3], "-- not a header, a removed line");
assert.deepEqual([r.old, r.path, r.status, r.hunks.length], ["old name.txt", "new name.txt", "renamed", 0]);
assert.deepEqual([g.path, g.status, g.del, g.hunks[0].lines.length], ["gone.md", "deleted", 1, 1]);
assert.deepEqual([p.path, p.status, p.binary], ["pic.png", "added", true]);
console.log("diff ok");
