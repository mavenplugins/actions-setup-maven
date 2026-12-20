import * as core from '@actions/core';
import * as installer from './installer';

async function run() {
  try {
    const version = core.getInput('maven-version');
    if (!version) {
      throw new Error("Input 'maven-version' is not set or empty");
    }
    // Remove trailing slashes to avoid double slashes in the download URL
    const mavenRepoUrl = core.getInput('maven-repo-url').replace(/\/+$/, '');
    if (!mavenRepoUrl) {
      throw new Error("Input 'maven-repo-url' is not set or empty");
    }
    await installer.getMaven(version, mavenRepoUrl);
  } catch (error) {
    core.setFailed((error as Error).message);
  }
}

run();
