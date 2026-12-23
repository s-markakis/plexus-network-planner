import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
// CommonJS, shared with the Electron main process; load it as-is.
const { hardenWebContents, isWebUrl, CHILD_WEB_PREFERENCES } = require('../electron/webHardening.cjs');

// A stand-in for an Electron webContents: records the window-open handler and
// the will-navigate listener so we can drive them without booting Electron.
function fakeContents(currentUrl = 'file:///app/dist/index.html') {
  const c = {
    url: currentUrl,
    openHandler: null,
    navListener: null,
    getURL() { return c.url; },
    setWindowOpenHandler(fn) { c.openHandler = fn; },
    on(event, fn) { if (event === 'will-navigate') c.navListener = fn; },
  };
  return c;
}
function fakeEvent() {
  const e = { prevented: false, preventDefault() { e.prevented = true; } };
  return e;
}

describe('isWebUrl', () => {
  it('matches only http(s) schemes', () => {
    expect(isWebUrl('http://example.com')).toBe(true);
    expect(isWebUrl('https://example.com')).toBe(true);
    expect(isWebUrl('HTTPS://EXAMPLE.COM')).toBe(true);
    for (const u of ['about:blank', '', 'file:///etc/passwd', 'data:text/html,x',
      'javascript:alert(1)', 'ftp://h/x', 'plexus://x', ' https://x']) {
      expect(isWebUrl(u)).toBe(false);
    }
  });
});

describe('hardenWebContents — window.open policy', () => {
  it('sends http(s) targets to the real browser and denies the popup', () => {
    const shell = { openExternal: vi.fn() };
    const c = fakeContents();
    hardenWebContents(c, { shell, childWebPreferences: CHILD_WEB_PREFERENCES });
    const r = c.openHandler({ url: 'https://evil.example/pwn' });
    expect(r).toEqual({ action: 'deny' });
    expect(shell.openExternal).toHaveBeenCalledWith('https://evil.example/pwn');
  });

  it('allows the export/print about:blank popup with Node disabled + sandbox', () => {
    const shell = { openExternal: vi.fn() };
    const c = fakeContents();
    hardenWebContents(c, { shell, childWebPreferences: CHILD_WEB_PREFERENCES });
    for (const blank of ['', 'about:blank']) {
      const r = c.openHandler({ url: blank });
      expect(r.action).toBe('allow');
      expect(r.overrideBrowserWindowOptions.webPreferences).toMatchObject({
        sandbox: true, contextIsolation: true, nodeIntegration: false,
      });
    }
    expect(shell.openExternal).not.toHaveBeenCalled();
  });

  it('denies every other scheme and never opens it externally', () => {
    const shell = { openExternal: vi.fn() };
    const c = fakeContents();
    hardenWebContents(c, { shell, childWebPreferences: CHILD_WEB_PREFERENCES });
    for (const u of ['file:///etc/passwd', 'data:text/html,<script>1</script>',
      'javascript:alert(1)', 'plexus://x']) {
      expect(c.openHandler({ url: u })).toEqual({ action: 'deny' });
    }
    expect(shell.openExternal).not.toHaveBeenCalled();
  });
});

describe('hardenWebContents — will-navigate policy', () => {
  it('blocks a link navigation away from the page and externalizes http(s)', () => {
    const shell = { openExternal: vi.fn() };
    const c = fakeContents();
    hardenWebContents(c, { shell, childWebPreferences: CHILD_WEB_PREFERENCES });
    const e = fakeEvent();
    c.navListener(e, 'https://evil.example/');
    expect(e.prevented).toBe(true);
    expect(shell.openExternal).toHaveBeenCalledWith('https://evil.example/');
  });

  it('blocks a non-web navigation (file:) WITHOUT opening it anywhere', () => {
    const shell = { openExternal: vi.fn() };
    const c = fakeContents();
    hardenWebContents(c, { shell, childWebPreferences: CHILD_WEB_PREFERENCES });
    const e = fakeEvent();
    c.navListener(e, 'file:///etc/passwd');
    expect(e.prevented).toBe(true);
    expect(shell.openExternal).not.toHaveBeenCalled();
  });

  it('allows a same-URL navigation (in-page/hash no-op)', () => {
    const shell = { openExternal: vi.fn() };
    const c = fakeContents('about:blank');
    hardenWebContents(c, { shell, childWebPreferences: CHILD_WEB_PREFERENCES });
    const e = fakeEvent();
    c.navListener(e, 'about:blank');
    expect(e.prevented).toBe(false);
    expect(shell.openExternal).not.toHaveBeenCalled();
  });

  it('is robust when no shell is injected (never throws)', () => {
    const c = fakeContents();
    hardenWebContents(c, {});
    expect(c.openHandler({ url: 'https://x/' })).toEqual({ action: 'deny' });
    const e = fakeEvent();
    expect(() => c.navListener(e, 'https://x/')).not.toThrow();
    expect(e.prevented).toBe(true);
  });
});
