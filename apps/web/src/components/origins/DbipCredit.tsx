// The DB-IP Lite files are free under CC BY 4.0, which asks for a link to
// DB-IP wherever their places are shown.
import { useTranslation } from 'react-i18next';

export const DBIP_URL = 'https://db-ip.com';

export function DbipCredit({ className = '' }: { className?: string }) {
  const { t } = useTranslation();
  return (
    <p className={`text-xs text-muted ${className}`}>
      {t('privacy.credit.by')}{' '}
      <a
        href={DBIP_URL}
        target="_blank"
        rel="noreferrer noopener"
        className="underline underline-offset-2 hover:text-text"
      >
        {t('privacy.credit.name')}
      </a>
    </p>
  );
}
