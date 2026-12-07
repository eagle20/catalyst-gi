import { ConsentCookieSchema } from '../schema';

import { CONSENT_COOKIE_NAME } from './constants';
import { parseCompactFormat } from './parse-compact-format';

const getCookieValueByName = (name: string) => {
  if (typeof document === 'undefined') return null;

  const pair = document.cookie.split('; ').find((c) => c.startsWith(`${name}=`));

  return pair ? pair.slice(name.length + 1) : null;
};

export const getConsentCookie = () => {
  const cookie = getCookieValueByName(CONSENT_COOKIE_NAME);

  if (!cookie) return null;

  // An unreadable cookie never grants optional tracking: callers treat `null`
  // as "no consent", which keeps every optional category denied.
  try {
    const result = ConsentCookieSchema.safeParse(parseCompactFormat(decodeURIComponent(cookie)));

    if (result.success) {
      return result.data;
    }

    warnInvalidConsentCookie(result.error.issues.map((issue) => issue.path.join('.')));
  } catch {
    warnInvalidConsentCookie([]);
  }

  return null;
};

// Development-only diagnostics. Logs which fields failed, never the cookie value.
function warnInvalidConsentCookie(fields: string[]) {
  if (process.env.NODE_ENV !== 'development') return;

  // eslint-disable-next-line no-console
  console.warn(
    `[consent] Ignoring invalid ${CONSENT_COOKIE_NAME} cookie${
      fields.length ? ` (invalid fields: ${fields.join(', ')})` : ''
    }; optional consent treated as denied.`,
  );
}
