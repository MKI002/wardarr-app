# 0033: English only

Status: accepted. Supersedes the Languages section of [0005](0005-notifications-and-languages.md)
(the earlier rule: English and German, every text in both).

## Decision

Wardarr ships in English and nothing else.

- Every text lives in `packages/i18n/locales/en`. No other language is shipped, and nothing in the app
  or on the project page is written in another language.
- There is no language switcher, no setting for a language, and no detection of the browser language.
  The page is `lang="en"`. Dates, times, numbers and lists are formatted for English.
- Notifications and the iCal feed are always English.
- The i18n package keeps its shape (one bundle per language, typed keys, `t(lang, key)` on the server) so
  that a language could be added later. A test checks that every key the code uses exists in English;
  there is no parity test because there is nothing to be in step with.

## What stays, on purpose

- Databases made before this change keep working. The `language` column of the notification channels
  table stays (not null, default `en`), and a `language` entry in a user's stored preferences is left
  alone. Both are ignored. No migration removes or rewrites data.
- Media-language names that belong to the services' own data (a "German" language tag on a release, in
  a custom format or a profile) are data, not Wardarr's language, and are kept.
