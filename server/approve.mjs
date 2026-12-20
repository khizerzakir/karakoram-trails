// Approve reviewed community submissions: merges files into app/data/community.geojson.
//   node server/approve.mjs contributions/pending/1734700000000-ab12cd34.geojson [...more]
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const target = join(ROOT, 'app', 'data', 'community.geojson');
const fc = JSON.parse(await readFile(target, 'utf8'));
await mkdir(join(ROOT, 'contributions', 'approved'), { recursive: true });
for (const f of process.argv.slice(2)) {
  const feat = JSON.parse(await readFile(f, 'utf8'));
  feat.properties.status = 'reviewed'; feat.properties.id = 'c-' + basename(f, '.geojson');
  fc.features.push(feat);
  await rename(f, join(ROOT, 'contributions', 'approved', basename(f)));
  console.log('approved', feat.properties.name);
}
await writeFile(target, JSON.stringify(fc));
