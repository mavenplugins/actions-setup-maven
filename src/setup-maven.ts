import * as core from '@actions/core';
import * as installer from './installer';

async function run() {
  try {
    let version = core.getInput('maven-version');
    let mavenRepoUrl = core.getInput('maven-repo-url');
    if (version && mavenRepoUrl) {
      await installer.getMaven(version, mavenRepoUrl);
    }
  } catch (error) {
    core.setFailed((error as Error).message);
  }
}

run();
