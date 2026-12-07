import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type ConsentValues = Analytics.Consent.ConsentValues;

const GA_ID = 'G-TEST123';

const consent = (overrides: Partial<ConsentValues> = {}): ConsentValues => ({
  necessary: true,
  functionality: false,
  marketing: false,
  measurement: false,
  ...overrides,
});

const metadata = { channelId: 1, eventUuid: 'uuid' };

interface FakeBrowser {
  win: Record<string, unknown>;
  scripts: Array<{ id?: string; src?: string }>;
  cookieWrites: string[];
  setCookies: (names: string[]) => void;
}

function stubBrowser(): FakeBrowser {
  const scripts: FakeBrowser['scripts'] = [];
  const cookieWrites: string[] = [];
  let cookieString = '';

  const win: Record<string, unknown> = { location: { hostname: 'www.gitool.com' } };

  const document = {
    getElementById: (id: string) => scripts.find((s) => s.id === id) ?? null,
    createElement: () => ({}),
    head: { appendChild: (el: { id?: string; src?: string }) => scripts.push(el) },
    get cookie() {
      return cookieString;
    },
    set cookie(value: string) {
      cookieWrites.push(value);
    },
  };

  vi.stubGlobal('window', win);
  vi.stubGlobal('document', document);

  return {
    win,
    scripts,
    cookieWrites,
    setCookies: (names) => {
      cookieString = names.map((n) => `${n}=x`).join('; ');
    },
  };
}

// The provider is a singleton, so load a fresh module per test.
async function createProvider(config: {
  consentModeEnabled: boolean;
  initial?: ConsentValues | null;
}) {
  vi.resetModules();

  const { GoogleAnalyticsProvider } = await import('./index');

  return new GoogleAnalyticsProvider({
    gaId: GA_ID,
    developerId: 'dev',
    consentModeEnabled: config.consentModeEnabled,
    getConsent: () => config.initial ?? null,
  });
}

const commands = (win: Record<string, unknown>): unknown[][] => {
  const dataLayer: unknown = win.dataLayer;

  if (!Array.isArray(dataLayer)) {
    return [];
  }

  return dataLayer.map((args: ArrayLike<unknown>) => Array.from(args));
};

describe('GoogleAnalyticsProvider', () => {
  let browser: FakeBrowser;

  beforeEach(() => {
    browser = stubBrowser();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const DENIED = {
    ad_storage: 'denied',
    ad_user_data: 'denied',
    ad_personalization: 'denied',
    analytics_storage: 'denied',
  };

  const updates = () =>
    commands(browser.win).filter((c) => c[0] === 'consent' && c[1] === 'update');

  it('loads the tag before any choice with every optional permission denied', async () => {
    const provider = await createProvider({ consentModeEnabled: true });

    provider.initialize();

    const sent = commands(browser.win);

    expect(sent.map((c) => c.slice(0, 2))).toEqual([
      ['consent', 'default'],
      ['set', 'ads_data_redaction'],
      ['set', 'url_passthrough'],
      ['js', sent[3]?.[1]],
      ['set', 'developer_id.dev'],
      ['config', GA_ID],
    ]);
    expect(sent[0]).toEqual(['consent', 'default', DENIED]);
    expect(sent[1]).toEqual(['set', 'ads_data_redaction', true]);
    expect(sent[2]).toEqual(['set', 'url_passthrough', true]);
    expect(browser.scripts.map((s) => s.src)).toEqual([
      `https://www.googletagmanager.com/gtag/js?id=${GA_ID}`,
    ]);
    expect(browser.win[`ga-disable-${GA_ID}`]).toBeUndefined();
  });

  it('sends events under denied consent (cookieless measurement)', async () => {
    const provider = await createProvider({ consentModeEnabled: true });

    provider.initialize();
    provider.navigation.productViewed(
      { currency: 'USD', value: 1, items: [{ id: '1', name: 'Product' }] },
      metadata,
    );

    expect(commands(browser.win).some((c) => c[0] === 'event' && c[1] === 'view_item')).toBe(true);
  });

  it('restores a saved choice as the consent default', async () => {
    const provider = await createProvider({
      consentModeEnabled: true,
      initial: consent({ measurement: true }),
    });

    provider.initialize();

    expect(commands(browser.win)[0]).toEqual([
      'consent',
      'default',
      { ...DENIED, analytics_storage: 'granted' },
    ]);
  });

  it('updates to granted on accept all', async () => {
    const provider = await createProvider({ consentModeEnabled: true });

    provider.initialize();
    provider.consent.consentUpdated(consent({ measurement: true, marketing: true }));

    expect(updates()).toEqual([
      [
        'consent',
        'update',
        {
          ad_storage: 'granted',
          ad_user_data: 'granted',
          ad_personalization: 'granted',
          analytics_storage: 'granted',
        },
      ],
    ]);
  });

  it('grants analytics only without advertising permissions', async () => {
    const provider = await createProvider({ consentModeEnabled: true });

    provider.initialize();
    provider.consent.consentUpdated(consent({ measurement: true }));

    expect(updates()).toEqual([['consent', 'update', { ...DENIED, analytics_storage: 'granted' }]]);
  });

  it('keeps everything denied on reject all without a redundant update', async () => {
    const provider = await createProvider({ consentModeEnabled: true });

    provider.initialize();
    provider.consent.consentUpdated(consent());

    expect(updates()).toHaveLength(0);
    expect(browser.scripts).toHaveLength(1);
  });

  it('handles withdrawal: denied update, cookies removed, tag stays loaded', async () => {
    const provider = await createProvider({
      consentModeEnabled: true,
      initial: consent({ measurement: true, marketing: true }),
    });

    provider.initialize();
    browser.setCookies(['_ga', '_ga_TEST123', '_gcl_au', 'c15t-consent', 'cartId']);
    provider.consent.consentUpdated(consent());

    expect(updates()).toEqual([['consent', 'update', DENIED]]);
    expect(browser.win[`ga-disable-${GA_ID}`]).toBeUndefined();

    const expired = browser.cookieWrites.map((c) => c.split('=')[0]);

    expect(new Set(expired)).toEqual(new Set(['_ga', '_ga_TEST123', '_gcl_au']));
    expect(browser.cookieWrites.some((c) => c.includes('domain=.gitool.com'))).toBe(true);
  });

  it('skips identical consent updates', async () => {
    const provider = await createProvider({
      consentModeEnabled: true,
      initial: consent({ measurement: true }),
    });

    provider.initialize();
    provider.consent.consentUpdated(consent({ measurement: true }));
    provider.consent.consentUpdated(consent({ measurement: true, functionality: true }));

    expect(updates()).toHaveLength(0);
  });

  it('loads only once when initialized repeatedly', async () => {
    const provider = await createProvider({ consentModeEnabled: true });

    provider.initialize();
    provider.initialize();

    expect(commands(browser.win).filter((c) => c[0] === 'config')).toHaveLength(1);
    expect(browser.scripts).toHaveLength(1);
  });

  it('loads without consent commands when consent mode is off', async () => {
    const provider = await createProvider({ consentModeEnabled: false });

    provider.initialize();

    expect(commands(browser.win).map((c) => c[0])).toEqual(['js', 'set', 'config']);
    expect(browser.scripts).toHaveLength(1);
  });
});
