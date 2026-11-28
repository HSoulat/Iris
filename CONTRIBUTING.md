# Contributing to Iris

Thanks for helping improve Iris. This file explains how contributions are handled and the
license terms they come under. For how the code is built and tested, see the Contributing
section of the [README](README.md#contributing).

## How contributions work

This repository is a read-only export of each release; Iris is developed in a private
repository.

- Open an issue before you start a new feature, so we can agree on the scope.
- Open a pull request on this repository. It is reviewed here, in public.
- An accepted pull request is not merged here. A maintainer re-applies it in the private
  repository, and it ships with the next release. That release credits you with a
  `Co-authored-by` line, and the pull request is closed with "included in vX.Y.Z".
- Changes therefore appear here only with the next release.
- Sign off your commits (see the agreement below).

## Commits and versions

- Write commit messages as [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/):
  `<type>(<scope>): <summary>` with a summary in the imperative, 72 characters or fewer, and a
  body that says what changed and why. Types: `feat`, `fix`, `docs`, `test`, `refactor`,
  `perf`, `build`, `ci`, `chore`, `revert`. Scopes: a service (`identity`, `studio`,
  `commerce`, `notifications`), `client`, `contracts`, `helm`, `infra`, or `deps`.
- Mark a breaking change with `!` after the type and a `BREAKING CHANGE:` footer that says
  how to migrate.
- Keep one logical change per commit, with its tests. Never commit secrets or `.env` files.
- Branch from the latest release tag, with a short lowercase name such as `fix/footer-focus`.
- Iris has one product version, tagged `vX.Y.Z` and following
  [Semantic Versioning](https://semver.org/spec/v2.0.0.html): a major for an incompatible
  change to a public interface (`/api/v1`, events, roles, deployment values), a minor for new
  backwards-compatible behavior, and a patch for fixes only.

## License of contributions

Iris is dual-licensed:

- publicly under the [GNU Affero General Public License v3.0 only](LICENSE)
  (`AGPL-3.0-only`), and
- under separate commercial licenses that the copyright holder (Horten Soulat) grants on
  request.

So that both licenses can keep covering the whole codebase, every contribution must be made
under the Contributor License Agreement below. Opening a pull request means you accept it.

## Contributor License Agreement

By submitting a contribution (code, documentation, translations, or other material) to this
repository, you agree that:

1. **You can grant these rights.** The contribution is your original work, or you have the
   right to submit it under these terms. If your employer has rights to work you create, you
   have their permission, or they have waived those rights.
2. **License to the project.** You grant Horten Soulat and anyone who receives Iris from
   them a perpetual, worldwide, non-exclusive, royalty-free, irrevocable license to use,
   reproduce, modify, distribute, sublicense, and relicense your contribution, under the
   AGPL-3.0 and under any other license terms, commercial ones included.
3. **Patent license.** You grant the same parties a perpetual, worldwide, non-exclusive,
   royalty-free, irrevocable patent license for any patent claims you can license that your
   contribution would otherwise infringe, on the same scope as section 11 of the AGPL-3.0.
4. **You keep your copyright.** This agreement does not transfer ownership. You may use your
   contribution in any other way you like.
5. **No warranty.** You provide the contribution "as is", without warranty of any kind.
6. **Sign-off.** Each commit carries a `Signed-off-by: Your Name <email>` line
   (`git commit -s`), which records your agreement to these terms.

Third-party code must keep its original license notices, and its license must be compatible
with the AGPL-3.0. Say in the pull request when you include any.

## Commercial licensing

To use Iris without the AGPL-3.0 obligations (for example, running a modified version as a
service without publishing its source), contact
[@HSoulat](https://github.com/HSoulat) on GitHub to discuss a commercial license.
