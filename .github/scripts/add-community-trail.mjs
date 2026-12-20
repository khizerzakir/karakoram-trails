// Used by approve-trail.yml: extracts the ```geojson block from the issue and appends it.
import { readFileSync, writeFileSync } from 'node:fs';
import { cleanSubmission } from '../../server/providers.mjs';
const event = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const m = /```geojson\s*([\s\S]*?)```/.exec(event.issue.body || '');
if (!m) { console.error('No geojson block in the issue'); process.exit(1); }
const c = cleanSubmission(JSON.parse(m[1]));
if (c.error) { console.error(c.error); process.exit(1); }
const file = 'app/data/community.geojson';
const fc = JSON.parse(readFileSync(file, 'utf8'));
const id = 'gh-' + event.issue.number;
fc.features = fc.features.filter(f => f.properties?.id !== id);
c.feature.properties.id = id; c.feature.properties.status = 'reviewed'; c.feature.properties.issue = event.issue.html_url;
fc.features.push(c.feature);
writeFileSync(file, JSON.stringify(fc));
console.log('Added', c.feature.properties.name, '— community trails:', fc.features.length);
