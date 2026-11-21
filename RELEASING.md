# Releasing CP Code Judge

Extension identity: `harshdhiman.cp-judge`. Repository: <https://github.com/HarshD0011/judge>.

## One-time Open VSX setup

The extension is already listed on Open VSX under this identity. Use the existing publishing account and verify the following setup rather than creating a second namespace.

1. Sign in to [Open VSX](https://open-vsx.org/) with the publishing GitHub account. Link an Eclipse account and accept the Publisher Agreement in your profile if not already completed.
2. Create the `harshdhiman` namespace if it does not already exist. Request ownership following [Managing Namespaces](https://github.com/EclipseFdn/open-vsx.org/wiki/Managing-Namespaces). Keep this publisher name consistent with the VS Code Marketplace. If the matching extension already exists there, Open VSX requires namespace **owner** rights before it can be published normally.
3. Generate an [Open VSX access token](https://open-vsx.org/user-settings/tokens). In GitHub repository settings, create the `open-vsx` environment and add an environment secret named `OVSX_PAT` (a repository secret also works). Optional environment protection rules can require approval before upload.

For namespace creation, set `OVSX_PAT` in your local environment using your secret manager, then run:

```sh
npm ci
npm exec -- ovsx create-namespace harshdhiman
```

Do not add the token to source files or commit it. Account agreements and namespace ownership must be completed by the account owner. See the official [Open VSX publishing guide](https://github.com/EclipseFdn/open-vsx.org/wiki/Publishing-Extensions).

To set the repository-level secret with the authenticated GitHub CLI, run `gh secret set OVSX_PAT --repo HarshD0011/judge` and paste the token when prompted.

## Validate and package locally

Use Node.js 22.13+ and npm. Native macOS/Linux packages also need `cc`. Install `gcc`, `g++`, `rustc`, and Go to run all language tests.

```sh
npm ci
npm run check
npm run test:integration
npm run package
npm run package -- universal
```

`npm audit --omit=dev` checks the shipped dependency set. The extension has no runtime npm dependencies. Full `npm audit` covers build and test tools, including the remaining moderate-severity `glob` and `minimatch` advisories. These tools are excluded from the VSIX. Review advisories for compatible fixes before each release.

The default target matches the host. Explicit supported targets are `darwin-x64`, `darwin-arm64`, `linux-x64`, `linux-arm64`, `win32-x64`, `win32-arm64`, and `universal`. Native packages must be built on a matching host; the packaging script rejects cross-target builds. The universal package excludes every native collector and uses wall-time accounting. Do not publish a package made by calling `vsce` directly: use the script so target selection and native contents agree.

Packages are written to `dist/cp-judge-<version>-<target>.vsix`. Generated VSIX files and native binaries stay out of Git. Development/test files, dependencies, and local examples are excluded from the VSIX. Tests use self-contained fixtures in `src/test/fixtures.ts` and do not depend on the ignored `examples/` directory.

To try a built package in a compatible editor:

```sh
code --install-extension dist/cp-judge-2.0.0-universal.vsix
```

Open a supported solution, add several test cases in CP Judge, run the suite, and inspect a result. Also check one compile failure, a timeout, and the panel in light/dark themes before a release.

## Publish the repository and release

1. Confirm the version is available in GitHub tags and Open VSX. Track it in `package.json`, `package-lock.json`, the README version badge, and `CHANGELOG.md`. Replace “Unreleased” in the changelog with the publication date when preparing the release commit.
2. Commit the extension source, native C source, scripts, tests, documentation, `sample_image.png`, and `.github/workflows/`. Review `git diff --check` and `git status --short`. Keep generated artifacts and local examples out of the commit.
3. Push the release commit to `origin/main`, then wait for CI to pass. CI attaches the five release packages as downloadable workflow artifacts.
4. Create and push the matching annotated tag only when ready to publish:

```sh
git tag -a v2.0.0 -m "CP Code Judge 2.0.0"
git push origin v2.0.0
```

Pushing the tag starts `.github/workflows/release.yml`. It rejects a tag that differs from `package.json`, runs all CI checks, builds the four native packages plus the universal fallback, creates a GitHub release with those VSIX files, then publishes those same files to Open VSX. The publishing token is exposed only to the upload step. No VS Code Marketplace upload is configured.

The tagged build includes `sample_image.png` in every VSIX and points the packaged README at the copy in the release tag on GitHub. Later changes on `main` do not alter the release screenshot.

If publishing fails after some targets have uploaded, fix the account/secret issue and rerun the failed jobs. Existing GitHub assets are replaced, and `--skip-duplicate` lets Open VSX skip already-published targets. A released version cannot be overwritten; code changes require a new version and tag.

## Manual Open VSX upload

With `OVSX_PAT` set, pass explicit prebuilt packages:

```sh
npm run publish:openvsx -- dist/cp-judge-2.0.0-darwin-arm64.vsix
```

On macOS/Linux, `npm run publish:openvsx -- dist/*.vsix --skip-duplicate` uploads all packages in `dist/`. Use a clean directory containing only the intended version. The npm command requires a package path and never silently rebuilds from source. Alternatively, upload the VSIX through Open VSX's **Publish Extension** page.

Open VSX processes uploads asynchronously. Check the extension's version and platform list at <https://open-vsx.org/extension/harshdhiman/cp-judge> after publishing. An upload can be pending review if namespace ownership is incomplete.
