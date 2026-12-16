// Spec 187, D-223: drop the downloaded Maven metadata a restored cache brought, so the post step sees only this job's.
'use strict';
const fs = require('fs');
const { repository, remoteMetadata, marker } = require('./lib.js');

const found = remoteMetadata();
for (const f of found) {
  fs.rmSync(f, { force: true });
}
console.log(`Maven metadata guard: removed ${found.length} downloaded metadata file(s) from ${repository}`);
fs.writeFileSync(marker, String(Date.now()));
