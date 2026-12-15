// Spec 187, D-223: fail the job if a Maven build downloaded metadata (maven-metadata.xml) from a repository.
'use strict';
const path = require('path');
const { repository, remoteMetadata } = require('./lib.js');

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
