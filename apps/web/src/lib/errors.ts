import type { TFunction } from 'i18next';
import { ApiError } from './api';

type T = TFunction;

const TRASH_ERRORS = new Set([
  'guideMissing',
  'guideFetchFailed',
  'templateInUse',
  'noTemplate',
  'syncFirst',
  'wrongProduct',
  'noBackup',
  'alreadyRolledBack',
  'confirmationRequired',
  'productFixed',
]);

const BACKUP_ERRORS = new Set([
  'notABackup',
  'backupCorrupt',
  'backupTooNew',
  'passphraseRequired',
  'wrongPassphrase',
  'keyMismatch',
  'alreadyEncrypted',
  'restartUnavailable',
  'backupUnavailable',
  'demo',
]);

const API_KEY_ERRORS = new Set(['tooManyKeys']);

const PEOPLE_ERRORS = new Set(['alone', 'changedSince', 'alreadyUndone', 'taken', 'sameServer']);
const STANDING_ERRORS = new Set(['viaSignal', 'alreadyWithdrawn', 'tooManyLines']);

const AUTOMATION_ERRORS = new Set(['tooManyRules', 'invalidRule', 'testFirst', 'confirm', 'ruleChanged']);

const KNOWN = new Set([
  'invalidCredentials',
  'tooManyAttempts',
  'usernameTaken',
  'lastAdmin',
  'cannotDeleteSelf',
  'setupComplete',
  'forbidden',
]);

/** Turns an API error into a sentence for the user. */
export function errorText(t: T, err: unknown): { message: string; next?: string } {
  if (err instanceof ApiError) {
    if (err.code === 'nameTaken') return { message: t('ui.errors.nameTaken') };
    if (err.code === 'invalidUrl') {
      const reason = (err.details as { reason?: string } | undefined)?.reason ?? 'invalidUrl';
      return { message: t(`ui.instance.urlError.${reason}`) };
    }
    if (err.code === 'serviceError') {
      const kind = (err.details as { kind?: string } | undefined)?.kind ?? 'badResponse';
      return { message: t('ui.errors.serviceError', { reason: t(`ui.instance.testFailed.${kind}`) }) };
    }
    if (err.code === 'notLinked')
      return { message: t('ui.errors.notLinked'), next: t('ui.errors.notLinkedNext') };
    if (err.code === 'budget') return { message: t('ui.errors.budget') };
    if (err.code === 'nothingToImport') return { message: t('ui.errors.nothingToImport') };
    if (err.code === 'notFound')
      return { message: t('ui.errors.notFound'), next: t('ui.errors.notFoundNext') };
    if (err.code === 'unreachable')
      return { message: t('ui.errors.unreachable'), next: t('ui.errors.unreachableNext') };
    if (err.code === 'tooManyRequests' || err.code === 'tooManyAttempts') {
      // The server says how long to wait; without it, the lock's usual 15 minutes.
      const wait = Number((err.details as { retryAfter?: unknown } | undefined)?.retryAfter);
      if (!Number.isFinite(wait) || wait <= 0) return { message: t('ui.errors.tooManyAttempts') };
      return {
        message: t('ui.errors.waitFor', {
          time:
            wait < 60
              ? t('ui.errors.seconds', { count: Math.ceil(wait) })
              : t('ui.errors.minutes', { count: Math.ceil(wait / 60) }),
        }),
      };
    }
    // The same code means "wrong login" (401) or "credential fields invalid" (400).
    if (err.code === 'invalidCredentials' && err.status === 400)
      return { message: t('ui.errors.validation') };
    if (err.code === 'invalidInput' || err.code === 'invalidName')
      return { message: t('ui.errors.validation') };
    if (KNOWN.has(err.code)) return { message: t(`ui.errors.${err.code}`) };
    if (TRASH_ERRORS.has(err.code)) return { message: t(`trash.errors.${err.code}`) };
    if (API_KEY_ERRORS.has(err.code)) return { message: t(`apiKeys.errors.${err.code}`) };
    if (PEOPLE_ERRORS.has(err.code)) return { message: t(`people.errors.${err.code}`) };
    if (STANDING_ERRORS.has(err.code)) return { message: t(`standing.errors.${err.code}`) };
    if (AUTOMATION_ERRORS.has(err.code))
      return {
        message: t(`automations.errors.${err.code}`, {
          count: (err.details as { count?: number } | undefined)?.count ?? 50,
        }),
      };
    if (BACKUP_ERRORS.has(err.code)) return { message: t(`backups.errors.${err.code}`) };
    if (err.status === 413) return { message: t('backups.errors.tooLarge') };
    if (err.status === 403) return { message: t('ui.errors.forbidden') };
  }
  return { message: t('ui.errors.generic'), next: t('ui.errors.genericNext') };
}

/**
 * An error that names what failed ("Could not load the indexer numbers.")
 * and then why, or what to try when the reason is unknown.
 */
export function loadError(t: T, what: string, err: unknown): { message: string; next?: string } {
  const why = errorText(t, err);
  const generic = why.message === t('ui.errors.generic');
  return {
    message: t(what),
    // The Retry button sits next to it, so the generic hint does not say "try again" a second time.
    next: generic ? t('ui.errors.genericLog') : [why.message, why.next].filter(Boolean).join(' '),
  };
}
