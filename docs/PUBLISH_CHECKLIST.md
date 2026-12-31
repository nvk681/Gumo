# Publish checklist

Pushing a tag that starts with `v` publishes to npm. A published version cannot be replaced, so check first.

1. `npm run lint` and `npm test` pass on `main`, and GitHub Actions is green, including the integration job.
2. `npm pack --dry-run` lists only the files users need.
3. The version is set in `package.json` and `package-lock.json`: `npm version <version> --no-git-tag-version`.
4. `CHANGELOG.md` and the README release table have today's date for this version.
5. Commit, push `main`, and wait for GitHub Actions again.
6. Tag and push only that tag. Never use `git push --tags`, because old local tags would publish too.

   ```bash
   git tag v<version>
   git push origin v<version>
   ```

7. Check the result: `npm view gumo version` and `npx gumo@latest --version`.
