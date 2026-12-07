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

  it('does not load the Google tag before consent (basic mode)', async () => {
    const provider = await createProvider({ consentModeEnabled: true });

    provider.initialize();
    provider.navigation.productViewed(
      { currency: 'USD', value: 1, items: [{ id: '1', name: 'Product' }] },
      metadata,
    );

    expect(browser.win.dataLayer).toBeUndefined();
    expect(browser.win.gtag).toBeUndefined();
    expect(browser.scripts).toHaveLength(0);
  });

  it('sets the consent default before config when consent was saved earlier', async () => {
    const provider = await createProvider({
      consentModeEnabled: true,
      initial: consent({ measurement: true }),
    });

    provider.initialize();

    const sent = commands(browser.win);

    expect(sent.map((c) => c[0])).toEqual(['consent', 'js', 'set', 'config']);
    expect(sent[0]).toEqual([
      'consent',
      'default',
      {
        ad_storage: 'denied',
        ad_user_data: 'denied',
        ad_personalization: 'denied',
        analytics_storage: 'granted',
      },
    ]);
    expect(sent[3]).toEqual(['config', GA_ID, {}]);
    expect(browser.scripts[0]?.src).toBe(`https://www.googletagmanager.com/gtag/js?id=${GA_ID}`);
  });

  it('loads the tag with the shopper choice as default on first acceptance', async () => {
    const provider = await createProvider({ consentModeEnabled: true });

    provider.initialize();
    provider.consent.consentUpdated(consent({ measurement: true, marketing: true }));

    const sent = commands(browser.win);

    expect(sent[0]).toEqual([
      'consent',
      'default',
      {
        ad_storage: 'granted',
        ad_user_data: 'granted',
        ad_personalization: 'granted',
        analytics_storage: 'granted',
      },
    ]);
    expect(sent.filter((c) => c[1] === 'update')).toHaveLength(0);
    expect(browser.win[`ga-disable-${GA_ID}`]).toBe(false);
  });

  it('does not load the tag on reject all', async () => {
    const provider = await createProvider({ consentModeEnabled: true });

    provider.initialize();
    provider.consent.consentUpdated(consent());

    expect(browser.win.dataLayer).toBeUndefined();
    expect(browser.scripts).toHaveLength(0);
  });

  it('sends updates on change, skips identical ones, and handles withdrawal', async () => {
    const provider = await createProvider({
      consentModeEnabled: true,
      initial: consent({ measurement: true }),
    });

    provider.initialize();

    // Same as the default: no update.
    provider.consent.consentUpdated(consent({ measurement: true }));
    expect(commands(browser.win).filter((c) => c[1] === 'update')).toHaveLength(0);

    // Withdraw everything.
    browser.setCookies(['_ga', '_ga_TEST123', '_gcl_au', 'c15t-consent', 'cartId']);
    provider.consent.consentUpdated(consent());

    const updates = commands(browser.win).filter((c) => c[1] === 'update');

    expect(updates).toEqual([
      [
        'consent',
        'update',
        {
          ad_storage: 'denied',
          ad_user_data: 'denied',
          ad_personalization: 'denied',
          analytics_storage: 'denied',
        },
      ],
    ]);
    expect(browser.win[`ga-disable-${GA_ID}`]).toBe(true);

    const expired = browser.cookieWrites.map((c) => c.split('=')[0]);

    expect(new Set(expired)).toEqual(new Set(['_ga', '_ga_TEST123', '_gcl_au']));
    expect(browser.cookieWrites.some((c) => c.includes('domain=.gitool.com'))).toBe(true);
  });

  it('loads immediately without consent commands when consent mode is off', async () => {
    const provider = await createProvider({ consentModeEnabled: false });

    provider.initialize();

    expect(commands(browser.win).map((c) => c[0])).toEqual(['js', 'set', 'config']);
    expect(browser.scripts).toHaveLength(1);
  });
});
