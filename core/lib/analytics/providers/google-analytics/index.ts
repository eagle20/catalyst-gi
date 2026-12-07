import { AnalyticsProvider } from '~/lib/analytics/types';

import {
  consentKey,
  getCookieDomains,
  getRevokedGoogleCookies,
  toGoogleConsent,
} from './consent-mode';

type GtagFn = (...args: unknown[]) => void;

interface GtagWindow {
  [dataLayerName: string]: unknown;
  gtag?: GtagFn;
}

export interface GoogleAnalyticsConfig {
  gaId: string;
  consentModeEnabled?: boolean;
  developerId?: string;
  dataLayerName?: string;
  debugMode?: boolean;
  nonce?: string;
  getConsent?: () => Analytics.Consent.ConsentValues | null;
}

export class GoogleAnalyticsProvider implements AnalyticsProvider {
  static #instance: GoogleAnalyticsProvider | null = null;

  readonly cart = this.getCartEvents();
  readonly navigation = this.getNavigationEvents();
  readonly consent = this.getConsentEvents();

  private readonly gtagScriptId = 'gtag-script';

  // Whether the Google tag has been set up on this page.
  #loaded = false;
  // Last consent state sent to Google, used to skip identical updates.
  #lastConsentKey: string | null = null;

  constructor(private readonly config: GoogleAnalyticsConfig) {
    this.validateConfig();

    if (GoogleAnalyticsProvider.#instance) {
      return GoogleAnalyticsProvider.#instance;
    }

    GoogleAnalyticsProvider.#instance = this;
  }

  initialize() {
    if (typeof window === 'undefined') {
      throw new Error('Google Analytics is only available in the browser environment');
    }

    // Advanced consent mode: the Google tag always loads. New visitors start with
    // every optional permission denied (cookieless pings only); a saved choice is
    // restored as the default.
    this.load(this.config.consentModeEnabled ? (this.config.getConsent?.() ?? null) : null);
  }

  private validateConfig() {
    if (!this.config.gaId) {
      throw new Error('Google Analytics requires a Google Analytics ID');
    }

    if (!this.config.dataLayerName) {
      this.config.dataLayerName = 'dataLayer';
    }
  }

  private getWindow(): GtagWindow {
    // The data layer name is configurable, so window needs an index signature here.
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    return window as unknown as GtagWindow;
  }

  private gtag(...args: unknown[]) {
    if (!this.#loaded) {
      return;
    }

    this.getWindow().gtag?.(...args);
  }

  // Sets up the Google tag in the order Google requires: data layer and gtag(),
  // then consent defaults, then configuration, then the gtag.js library.
  private load(consent: Analytics.Consent.ConsentValues | null) {
    if (this.#loaded) {
      return;
    }

    const win = this.getWindow();
    const dataLayerName = this.config.dataLayerName ?? 'dataLayer';
    const existingDataLayer = win[dataLayerName];
    const dataLayer: unknown[] = Array.isArray(existingDataLayer) ? existingDataLayer : [];

    win[dataLayerName] = dataLayer;

    if (!win.gtag) {
      win.gtag = function gtag() {
        // gtag.js only processes the `arguments` object, not plain arrays.
        // eslint-disable-next-line prefer-rest-params
        dataLayer.push(arguments);
      };
    }

    this.#loaded = true;

    if (this.config.consentModeEnabled) {
      const params = toGoogleConsent(consent);

      this.gtag('consent', 'default', params);
      this.#lastConsentKey = consentKey(params);

      // While ad_storage is denied, redact ad click identifiers from pings and
      // pass them through internal links instead, so conversions can still be
      // attributed without advertising cookies.
      this.gtag('set', 'ads_data_redaction', true);
      this.gtag('set', 'url_passthrough', true);
    }

    this.gtag('js', new Date());

    if (this.config.developerId) {
      this.gtag('set', `developer_id.${this.config.developerId}`, true);
    }

    this.gtag('config', this.config.gaId, this.config.debugMode ? { debug_mode: true } : {});

    this.loadGtagScript();
  }

  private loadGtagScript() {
    const existingScript = document.getElementById(this.gtagScriptId);

    if (existingScript) {
      return;
    }

    const script = document.createElement('script');

    script.id = this.gtagScriptId;
    script.async = true;

    if (this.config.nonce) {
      script.nonce = this.config.nonce;
    }

    script.src = `https://www.googletagmanager.com/gtag/js?id=${this.config.gaId}`;

    document.head.appendChild(script);
  }

  private removeRevokedCookies(params: ReturnType<typeof toGoogleConsent>) {
    if (typeof document === 'undefined') {
      return;
    }

    const cookieNames = document.cookie
      .split(';')
      .map((cookie) => cookie.split('=')[0]?.trim() ?? '')
      .filter(Boolean);

    const revoked = getRevokedGoogleCookies(cookieNames, params);

    if (revoked.length === 0) {
      return;
    }

    const domains = getCookieDomains(window.location.hostname);

    revoked.forEach((name) => {
      domains.forEach((domain) => {
        const domainAttr = domain ? `; domain=${domain}` : '';

        document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/${domainAttr}`;
      });
    });
  }

  private getCartEvents() {
    return {
      cartViewed: (payload, metadata) => {
        this.gtag('event', 'view_cart', {
          event_id: metadata.eventUuid,
          channel_id: metadata.channelId,
          currency: payload.currency,
          value: payload.value,
          items: payload.items.map((item) => {
            return {
              item_name: item.name,
              item_id: item.sku ?? item.id,
              price: item.price,
              quantity: item.quantity,
              currency: payload.currency,
              item_brand: item.brand,
              variant_id: item.variant_id,
              item_category: item.categories?.at(0),
              item_category2: item.categories?.at(1),
              item_category3: item.categories?.at(2),
              item_category4: item.categories?.at(3),
              item_category5: item.categories?.at(4),
            };
          }),
        });
      },
      productAdded: (payload, metadata) => {
        this.gtag('event', 'add_to_cart', {
          event_id: metadata.eventUuid,
          channel_id: metadata.channelId,
          currency: payload.currency,
          value: payload.value,
          items: payload.items.map((item) => {
            return {
              item_name: item.name,
              item_id: item.sku ?? item.id,
              price: item.price,
              quantity: item.quantity,
              currency: payload.currency,
              item_brand: item.brand,
              variant_id: item.variant_id,
              item_category: item.categories?.at(0),
              item_category2: item.categories?.at(1),
              item_category3: item.categories?.at(2),
              item_category4: item.categories?.at(3),
              item_category5: item.categories?.at(4),
            };
          }),
        });
      },
      productRemoved: (payload, metadata) => {
        this.gtag('event', 'remove_from_cart', {
          event_id: metadata.eventUuid,
          channel_id: metadata.channelId,
          currency: payload.currency,
          value: payload.value,
          items: payload.items.map((item) => {
            return {
              item_name: item.name,
              item_id: item.sku ?? item.id,
              price: item.price,
              quantity: item.quantity,
              currency: payload.currency,
              item_brand: item.brand,
              variant_id: item.variant_id,
              item_category: item.categories?.at(0),
              item_category2: item.categories?.at(1),
              item_category3: item.categories?.at(2),
              item_category4: item.categories?.at(3),
              item_category5: item.categories?.at(4),
            };
          }),
        });
      },
    } satisfies Analytics.Cart.ProviderEvents;
  }

  private getNavigationEvents() {
    return {
      categoryViewed: (payload, metadata) => {
        this.gtag('event', 'view_item_list', {
          event_id: metadata.eventUuid,
          channel_id: metadata.channelId,
          item_list_id: payload.id,
          item_list_name: payload.name,
          items: payload.items.map((item) => {
            return {
              item_name: item.name,
              item_id: item.sku ?? item.id,
              price: item.price,
              quantity: item.quantity,
              currency: payload.currency,
              item_brand: item.brand,
              variant_id: item.variant_id,
              item_category: item.categories?.at(0),
              item_category2: item.categories?.at(1),
              item_category3: item.categories?.at(2),
              item_category4: item.categories?.at(3),
              item_category5: item.categories?.at(4),
            };
          }),
        });
      },
      productViewed: (payload, metadata) => {
        this.gtag('event', 'view_item', {
          event_id: metadata.eventUuid,
          channel_id: metadata.channelId,
          currency: payload.currency,
          value: payload.value,
          items: payload.items.map((item) => {
            return {
              item_name: item.name,
              item_id: item.sku ?? item.id,
              price: item.price,
              quantity: item.quantity,
              currency: payload.currency,
              item_brand: item.brand,
              variant_id: item.variant_id,
              item_category: item.categories?.at(0),
              item_category2: item.categories?.at(1),
              item_category3: item.categories?.at(2),
              item_category4: item.categories?.at(3),
              item_category5: item.categories?.at(4),
            };
          }),
        });
      },
    } satisfies Analytics.Navigation.ProviderEvents;
  }

  private getConsentEvents() {
    return {
      consentUpdated: (consent) => {
        if (!this.config.consentModeEnabled || typeof window === 'undefined') {
          return;
        }

        const params = toGoogleConsent(consent);

        if (!this.#loaded) {
          // Not initialized yet: load with this choice as the consent default.
          this.load(consent);
          this.removeRevokedCookies(params);

          return;
        }

        const key = consentKey(params);

        if (key !== this.#lastConsentKey) {
          this.gtag('consent', 'update', params);
          this.#lastConsentKey = key;
        }

        this.removeRevokedCookies(params);
      },
    } satisfies Analytics.Consent.ProviderEvents;
  }
}
