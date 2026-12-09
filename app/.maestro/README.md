# Maestro end-to-end flows

This folder holds [Maestro](https://maestro.dev) flows (`*.yaml`) for the app.
There are none yet, on purpose.

The workflow `.github/workflows/e2e.yml` runs on pull requests, pushes to main
and manual dispatch. It has a `detect` job that sets
`has_flows` to true only when the top level of this folder contains at least one `*.yaml` or
`*.yml` file other than `config.yaml` or `config.yml`.
The `ios` (macOS simulator) and `android` (emulator) jobs depend on it, so
while the folder has no flows both jobs are skipped on every pull request.

A job skipped by an `if:` condition reports as skipped, which GitHub counts as
passing for required status checks, so the skeleton does not block merging.
Do not add `ios` or `android` as required checks before the first flow lands
and the steps marked `# SKELETON:` in the workflow have been exercised on a
real runner.

To turn the jobs on, add a flow file (for example `launch.yaml`) here.
