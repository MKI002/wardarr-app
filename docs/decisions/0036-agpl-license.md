# 0036: Wardarr is licensed under the AGPL-3.0

Status: accepted. Replaces the MIT license the project started with.

## Decision

From the release after v1.1.2 on, Wardarr is released under the
[GNU Affero General Public License v3.0](../../LICENSE), SPDX identifier `AGPL-3.0-only`.

- `LICENSE` holds the full, unchanged license text.
- Every `package.json` declares `"license": "AGPL-3.0-only"`, and the container image carries the
  label `org.opencontainers.image.licenses="AGPL-3.0-only"`.
- Copyright stays with "The Wardarr Authors" ([NOTICE.md](../../NOTICE.md)).
- Contributions are accepted under the same license ([CONTRIBUTING.md](../../CONTRIBUTING.md)).

## Why

Wardarr is a self-hosted web application. Under MIT, anyone could take it, change it and run it as a
hosted service without sharing those changes. The AGPL closes that gap: whoever offers a modified
Wardarr to users over a network must offer those users the source of the modified version
(section 13). Plain GPL-3.0 only applies when the program is distributed, not when it is run as a
service, so it would not cover that case.

## What stays as it was

- Releases up to and including v1.1.2 were published under MIT. Anyone who received them keeps that
  grant; the change only applies to later releases.
- Third-party files keep their own licenses, as listed in [NOTICE.md](../../NOTICE.md). The GPL-3.0
  logos are compatible with the AGPL (section 13 of both licenses), and every runtime dependency is
  under a permissive license (MIT, ISC, BSD, Apache-2.0, BlueOak-1.0.0, 0BSD, Unlicense) that may be
  used in an AGPL program.
- Nothing changes for people who run Wardarr unmodified at home: they can use it as before.

## What was weighed

- **Keep MIT.** Most permissive, but lets a hosted fork stay closed.
- **GPL-3.0.** Copyleft, but the network use case is exactly where it does not apply.
- **AGPL-3.0-or-later.** Would let a future AGPL version apply automatically. `-only` was chosen so the
  terms cannot change without a decision by the project.
