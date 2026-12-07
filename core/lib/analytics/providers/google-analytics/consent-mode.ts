type ConsentValues = Analytics.Consent.ConsentValues;

type GoogleConsentStatus = 'granted' | 'denied';

export interface GoogleConsentParams {
  ad_storage: GoogleConsentStatus;
  ad_user_data: GoogleConsentStatus;
  ad_personalization: GoogleConsentStatus;
  analytics_storage: GoogleConsentStatus;
}

export const DENIED_GOOGLE_CONSENT: GoogleConsentParams = {
  ad_storage: 'denied',
  ad_user_data: 'denied',
  ad_personalization: 'denied',
  analytics_storage: 'denied',
};

export function toGoogleConsent(consent: ConsentValues | null): GoogleConsentParams {
  if (!consent) {
    return { ...DENIED_GOOGLE_CONSENT };
  }

  const ads: GoogleConsentStatus = consent.marketing ? 'granted' : 'denied';

  return {
    ad_storage: ads,
    ad_user_data: ads,
    ad_personalization: ads,
    analytics_storage: consent.measurement ? 'granted' : 'denied',
  };
}

// Basic consent mode: the Google tag is only loaded once the shopper has granted
// a category that Google tags actually use.
export function allowsGoogleTag(consent: ConsentValues | null): boolean {
  return Boolean(consent?.measurement || consent?.marketing);
}

export function consentKey(params: GoogleConsentParams): string {
  return [
    params.ad_storage,
    params.ad_user_data,
    params.ad_personalization,
    params.analytics_storage,
  ].join('|');
}

const ANALYTICS_COOKIE_PATTERNS = [/^_ga$/, /^_ga_[A-Z0-9]+$/, /^_gid$/, /^_gat(_.*)?$/];
const ADVERTISING_COOKIE_PATTERNS = [/^_gcl_[a-z]+$/, /^_gac_.+$/];

// Names of Google cookies the shopper no longer permits. Only Google-owned cookie
// names are matched, so cart, auth, security and consent cookies are never touched.
export function getRevokedGoogleCookies(
  cookieNames: string[],
  params: GoogleConsentParams,
): string[] {
  const patterns = [
    ...(params.analytics_storage === 'denied' ? ANALYTICS_COOKIE_PATTERNS : []),
    ...(params.ad_storage === 'denied' ? ADVERTISING_COOKIE_PATTERNS : []),
  ];

  return cookieNames.filter((name) => patterns.some((pattern) => pattern.test(name)));
}

// Google sets its cookies on the registrable domain (e.g. `.gitool.com`), so
// expire each cookie on every parent domain of the current host as well.
export function getCookieDomains(hostname: string): Array<string | undefined> {
  const parts = hostname.split('.');
  const domains: Array<string | undefined> = [undefined];

  for (let i = 0; i < parts.length - 1; i += 1) {
    domains.push(`.${parts.slice(i).join('.')}`);
  }

  return domains;
}
