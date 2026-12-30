import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
const manifest = JSON.parse(await fs.readFile('/tmp/reset-source-manifest.json', 'utf8'));
const mismatches = [];
for (const [file, expected] of Object.entries(manifest.files)) {
  try {
    const bytes = await fs.readFile(`/work/${file}`);
    const actual = createHash('sha256').update(bytes).digest('hex');
    if (actual !== expected) mismatches.push({ file, expected, actual });
  } catch (error) { mismatches.push({ file, error: String(error) }); }
}
const result = { commit: manifest.commit, archiveSha256: manifest.archiveSha256, checked: Object.keys(manifest.files).length, mismatches };
console.log(JSON.stringify(result, null, 2));
if (mismatches.length) process.exitCode = 1;
