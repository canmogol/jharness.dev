// Spec 187, D-223: fail the job if a Maven build downloaded metadata (maven-metadata.xml) from a repository.
'use strict';
const path = require('path');
const fs = require('fs');
const { repository, remoteMetadata, marker, addedSince } = require('./lib.js');

// Spec 187: how many files this job's builds downloaded into the restored cache (0 when the cache had all it needed).
let since = null;
try {
  since = Number(fs.readFileSync(marker, 'utf8'));
} catch {
  // no marker: the main step didn't run
}
if (since) {
  const added = addedSince(since).map((f) => path.relative(repository, f)).sort();
  console.log(`Maven downloads this job: ${added.length} file(s) not in the restored cache` +
    (added.length ? `, e.g. ${added.slice(0, 5).join(', ')}` : ''));
}

const found = remoteMetadata();
if (found.length === 0) {
  console.log('Maven metadata guard: no build downloaded Maven metadata');
} else {
  for (const f of found) {
    console.log(`::error::A Maven build downloaded ${path.relative(repository, f)}. Maven metadata isn't pinned, so a ` +
      'mirror could change what it picks: call plugin goals as group:artifact:goal with the version in the root pom ' +
      '(scripts/maven-plugin-versions.py), and use no version ranges');
  }
  process.exitCode = 1;
}
