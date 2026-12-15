// Spec 187, D-223: the maven-metadata files Maven downloaded from a repository, under ~/.m2/repository.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const repository = path.join(process.env.HOME || os.homedir(), '.m2', 'repository');
// maven-metadata-<repository id>.xml, as Maven saves what a repository served; maven-metadata-local.xml is mvn install's.
const REMOTE = /^maven-metadata-(?!local\.xml$).+\.xml$/;

function remoteMetadata(dir = repository, found = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      remoteMetadata(p, found);
    } else if (REMOTE.test(e.name)) {
      found.push(p);
    }
  }
  return found;
}

// The marker the main step leaves, so the post step can tell which files this job's builds added.
const marker = path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'maven-metadata-guard.start');
// Files Maven writes for its own bookkeeping, and the project's own installed modules.
const BOOKKEEPING = /(^_remote\.repositories$|^resolver-status\.properties$|^maven-metadata-local\.xml$|\.lastUpdated$)/;

function addedSince(since, dir = repository, found = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (p !== path.join(repository, 'dev', 'jharness')) {
        addedSince(since, p, found);
      }
    } else if (!BOOKKEEPING.test(e.name) && fs.statSync(p).mtimeMs > since) {
      found.push(p);
    }
  }
  return found;
}

module.exports = { repository, remoteMetadata, REMOTE, marker, addedSince };
