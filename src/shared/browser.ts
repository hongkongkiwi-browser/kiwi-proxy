/**
 * Cross-browser runtime helpers for Chromium (Chrome, Ungoogled Chromium, Brave,
 * Edge, Opera, Vivaldi, Arc) and Gecko/Firefox (Firefox, LibreWolf, Zen, Floorp, Waterfox).
 */

export interface FirefoxProxyInfo {
  type: 'direct' | 'http' | 'https' | 'socks' | 'socks4';
  host?: string;
  port?: number;
  username?: string;
  password?: string;
  proxyDNS?: boolean;
  failoverTimeout?: number;
}

export interface FirefoxProxyRequestDetails {
  url: string;
  incognito?: boolean;
  tabId?: number;
  type?: string;
}

export interface FirefoxBrowserApi {
  proxy?: {
    onRequest?: {
      addListener: (
        listener: (
          details: FirefoxProxyRequestDetails,
        ) => FirefoxProxyInfo | FirefoxProxyInfo[] | undefined | Promise<FirefoxProxyInfo | FirefoxProxyInfo[] | undefined>,
        filter: { urls: string[] },
      ) => void;
    };
    onError?: {
      addListener: (listener: (error: Error) => void) => void;
    };
    settings?: {
      set: (details: { value: Record<string, unknown> }) => Promise<void>;
      clear: (details: Record<string, unknown>) => Promise<void>;
      get: (details: Record<string, unknown>) => Promise<{ levelOfControl?: string }>;
    };
  };
  webRequest?: {
    onAuthRequired?: {
      addListener: (
        listener: (
          details: chrome.webRequest.WebAuthenticationChallengeDetails,
        ) => Promise<chrome.webRequest.BlockingResponse> | chrome.webRequest.BlockingResponse,
        filter: chrome.webRequest.RequestFilter,
        extraInfoSpec: string[],
      ) => void;
    };
  };
  privacy?: {
    network?: {
      webRTCIPHandlingPolicy?: {
        set: (details: { value: string }) => Promise<void>;
        clear: (details: Record<string, unknown>) => Promise<void>;
      };
    };
  };
  extension?: {
    isAllowedIncognitoAccess?: () => Promise<boolean>;
  };
}

export function getFirefoxBrowser(): FirefoxBrowserApi | null {
  const b = (globalThis as { browser?: FirefoxBrowserApi }).browser;
  if (b && typeof b.proxy?.onRequest?.addListener === 'function') {
    return b;
  }
  return null;
}

export function isFirefoxProxyApi(): boolean {
  return getFirefoxBrowser() !== null;
}

export function hasBrowserProxyApi(): boolean {
  if (isFirefoxProxyApi()) return true;
  return Boolean(typeof chrome !== 'undefined' && chrome?.proxy?.settings);
}

export function isSafariBrowser(): boolean {
  if (typeof navigator !== 'undefined' && /Safari/i.test(navigator.userAgent)) {
    return !/Chrome|Chromium|Edg|Firefox|OPR/i.test(navigator.userAgent);
  }
  return !hasBrowserProxyApi();
}

/**
 * Sends a structured message to the native Safari WebExtension app handler
 * (`SafariWebExtensionHandler.swift`) when running inside Safari.
 * Returns null if native messaging is unavailable or rejected.
 */
export async function sendSafariNativeMessage(
  payload: Record<string, unknown>
): Promise<Record<string, unknown> | null> {
  try {
    const b = (globalThis as {
      browser?: {
        runtime?: {
          sendNativeMessage?: (
            application: string,
            message: Record<string, unknown>
          ) => Promise<Record<string, unknown>>;
        };
      };
    }).browser;
    if (b?.runtime?.sendNativeMessage) {
      return await b.runtime.sendNativeMessage('application.id', payload);
    }
  } catch {
    // Native handler is optional in scaffold mode
  }
  return null;
}

/**
 * Chromium default cookie store is '0'; Firefox default cookie store is 'firefox-default'.
 * Incognito / Private Browsing stores ('1', 'firefox-private', etc.) return false.
 */
export function isDefaultCookieStore(storeId?: string): boolean {
  return !storeId || storeId === '0' || storeId === 'firefox-default';
}

export async function isExtensionAllowedIncognito(): Promise<boolean> {
  const ff = getFirefoxBrowser();
  if (ff?.extension?.isAllowedIncognitoAccess) {
    try {
      return Boolean(await ff.extension.isAllowedIncognitoAccess());
    } catch {
      return false;
    }
  }
  return new Promise((resolve) => {
    try {
      if (!chrome?.extension?.isAllowedIncognitoAccess) {
        resolve(false);
        return;
      }
      chrome.extension.isAllowedIncognitoAccess((allowed) => resolve(Boolean(allowed)));
    } catch {
      resolve(false);
    }
  });
}

export function supportsSocksAuth(): boolean {
  return isFirefoxProxyApi();
}
