import { describe, expect, it } from 'vitest';

import {
  allowsGoogleTag,
  consentKey,
  DENIED_GOOGLE_CONSENT,
  getCookieDomains,
  getRevokedGoogleCookies,
  toGoogleConsent,
} from './consent-mode';

const consent = (overrides: Partial<Analytics.Consent.ConsentValues> = {}) => ({
  necessary: true,
  functionality: false,
  marketing: false,
  measurement: false,
  ...overrides,
});

describe('toGoogleConsent', () => {
  it('denies everything when there is no consent', () => {
    expect(toGoogleConsent(null)).toEqual(DENIED_GOOGLE_CONSENT);
  });

  it('grants everything on accept all', () => {
    expect(toGoogleConsent(consent({ marketing: true, measurement: true }))).toEqual({
      ad_storage: 'granted',
      ad_user_data: 'granted',
      ad_personalization: 'granted',
      analytics_storage: 'granted',
    });
  });

  it('denies all optional parameters on reject all', () => {
    expect(toGoogleConsent(consent())).toEqual(DENIED_GOOGLE_CONSENT);
  });

  it('grants analytics only without advertising permissions', () => {
    expect(toGoogleConsent(consent({ measurement: true }))).toEqual({
      ad_storage: 'denied',
      ad_user_data: 'denied',
      ad_personalization: 'denied',
      analytics_storage: 'granted',
    });
  });

  it('does not grant anything for functionality-only consent', () => {
    expect(toGoogleConsent(consent({ functionality: true }))).toEqual(DENIED_GOOGLE_CONSENT);
  });
});

describe('allowsGoogleTag', () => {
  it('only allows the tag when analytics or marketing is granted', () => {
    expect(allowsGoogleTag(null)).toBe(false);
    expect(allowsGoogleTag(consent())).toBe(false);
    expect(allowsGoogleTag(consent({ functionality: true }))).toBe(false);
    expect(allowsGoogleTag(consent({ measurement: true }))).toBe(true);
    expect(allowsGoogleTag(consent({ marketing: true }))).toBe(true);
  });
});

describe('consentKey', () => {
  it('is equal for identical states and differs otherwise', () => {
    expect(consentKey(toGoogleConsent(consent()))).toBe(consentKey(DENIED_GOOGLE_CONSENT));
    expect(consentKey(toGoogleConsent(consent({ measurement: true })))).not.toBe(
      consentKey(DENIED_GOOGLE_CONSENT),
    );
  });
});

describe('getRevokedGoogleCookies', () => {
  const cookies = [
    '_ga',
    '_ga_5JCKV7SPK9',
    '_gid',
    '_gat_UA123',
    '_gcl_au',
    '_gac_UA123',
    'c15t-consent',
    'authjs.session-token',
    '__Host-authjs.csrf-token',
    'cartId',
    '_gallery',
  ];

  it('removes analytics and advertising cookies when everything is denied', () => {
    expect(getRevokedGoogleCookies(cookies, DENIED_GOOGLE_CONSENT)).toEqual([
      '_ga',
      '_ga_5JCKV7SPK9',
      '_gid',
      '_gat_UA123',
      '_gcl_au',
      '_gac_UA123',
    ]);
  });

  it('keeps analytics cookies when only analytics is granted', () => {
    expect(
      getRevokedGoogleCookies(cookies, toGoogleConsent(consent({ measurement: true }))),
    ).toEqual(['_gcl_au', '_gac_UA123']);
  });

  it('removes nothing when everything is granted', () => {
    expect(
      getRevokedGoogleCookies(
        cookies,
        toGoogleConsent(consent({ measurement: true, marketing: true })),
      ),
    ).toEqual([]);
  });

  it('never matches necessary cookies', () => {
    const revoked = getRevokedGoogleCookies(cookies, DENIED_GOOGLE_CONSENT);

    expect(revoked).not.toContain('c15t-consent');
    expect(revoked).not.toContain('cartId');
    expect(revoked).not.toContain('authjs.session-token');
    expect(revoked).not.toContain('_gallery');
  });
});

describe('getCookieDomains', () => {
  it('includes the host-only cookie and each parent domain', () => {
    expect(getCookieDomains('www.gitool.com')).toEqual([
      undefined,
      '.www.gitool.com',
      '.gitool.com',
    ]);
  });
});
