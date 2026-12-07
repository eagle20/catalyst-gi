'use client';

import { useConsentManager } from '@c15t/nextjs/client';
import { PropsWithChildren, useEffect } from 'react';

import { FragmentOf } from '~/client/graphql';
import { Analytics } from '~/lib/analytics';
import { GoogleAnalyticsProvider } from '~/lib/analytics/providers/google-analytics';
import { AnalyticsProvider as AnalyticsProviderLib } from '~/lib/analytics/react';
import { getConsentCookie } from '~/lib/consent-manager/cookies/client';

import { WebAnalyticsFragment } from './fragment';

interface Props {
  channelId: number;
  isCookieConsentEnabled: boolean;
  settings?: FragmentOf<typeof WebAnalyticsFragment> | null;
}

const getConsent = () => {
  const consentCookie = getConsentCookie();

  if (!consentCookie) {
    return null;
  }

  return {
    functionality: consentCookie['c.functionality'],
    marketing: consentCookie['c.marketing'],
    measurement: consentCookie['c.measurement'],
    necessary: consentCookie['c.necessary'],
  };
};

const getAnalytics = ({ channelId, isCookieConsentEnabled, settings }: Props): Analytics | null => {
  if (settings?.webAnalytics?.ga4?.tagId && channelId) {
    const googleAnalytics = new GoogleAnalyticsProvider({
      gaId: settings.webAnalytics.ga4.tagId,
      consentModeEnabled: isCookieConsentEnabled,
      developerId: 'dMjk3Nj',
      getConsent,
    });

    return new Analytics({
      channelId,
      providers: [googleAnalytics],
    });
  }

  return null;
};

export function AnalyticsProvider({
  channelId,
  isCookieConsentEnabled,
  settings,
  children,
}: PropsWithChildren<Props>) {
  const { consents, hasConsented } = useConsentManager();
  const hasDecided = hasConsented();

  const analytics = getAnalytics({
    channelId,
    isCookieConsentEnabled,
    settings,
  });

  const { functionality, marketing, measurement, necessary } = consents;

  // Sync Google consent from c15t's state rather than the consent cookie: c15t
  // updates its state before persisting the cookie, so the cookie is stale (or
  // missing on a first visit) when this runs. This covers the first choice,
  // later changes and withdrawals. The provider skips identical updates.
  useEffect(() => {
    if (!isCookieConsentEnabled || !analytics || !hasDecided) {
      return;
    }

    analytics.consent.consentUpdated({
      functionality: Boolean(functionality),
      marketing: Boolean(marketing),
      measurement: Boolean(measurement),
      necessary: Boolean(necessary),
    });
  }, [
    isCookieConsentEnabled,
    analytics,
    hasDecided,
    functionality,
    marketing,
    measurement,
    necessary,
  ]);

  return <AnalyticsProviderLib analytics={analytics ?? null}>{children}</AnalyticsProviderLib>;
}
