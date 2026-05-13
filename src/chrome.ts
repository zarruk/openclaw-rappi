import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface ChromeTarget {
  id: string;
  type: string;
  title: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

export interface ChromeProbe {
  ok: boolean;
  cdpUrl: string;
  message: string;
  targets?: ChromeTarget[];
}

export function defaultCdpUrl(): string {
  return process.env.RAPPI_CDP_URL || process.env.CHROME_CDP_URL || 'http://127.0.0.1:9222';
}

export async function probeChrome(cdpUrl = defaultCdpUrl()): Promise<ChromeProbe> {
  try {
    const targets = (await fetchJson(`${cdpUrl}/json/list`)) as ChromeTarget[];
    return { ok: true, cdpUrl, message: `Chrome CDP reachable at ${cdpUrl}`, targets };
  } catch (error) {
    return {
      ok: false,
      cdpUrl,
      message: `Chrome CDP is not reachable at ${cdpUrl}. Start personal Chrome with remote debugging, e.g. open -na "Google Chrome" --args --remote-debugging-port=9222 --user-data-dir="$HOME/Library/Application Support/Google/Chrome"`,
    };
  }
}

export async function openPersonalChromeIfNeeded(cdpUrl = defaultCdpUrl()): Promise<void> {
  const probe = await probeChrome(cdpUrl);
  if (probe.ok) return;
  // Best-effort only. If Chrome is already running without remote debugging, macOS may ignore these args.
  await execFileAsync('open', ['-a', 'Google Chrome', '--args', '--remote-debugging-port=9222']);
}

export async function openOrReuseTab(url: string, labelHint = 'Rappi'): Promise<ChromePage> {
  const cdpUrl = defaultCdpUrl();
  const probe = await probeChrome(cdpUrl);
  if (!probe.ok) throw new Error(probe.message);

  const existing = probe.targets?.find((target) => target.type === 'page' && /rappi\./i.test(target.url) && target.webSocketDebuggerUrl);
  const target = existing || ((await fetchJson(`${cdpUrl}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })) as ChromeTarget);
  if (!target.webSocketDebuggerUrl) throw new Error(`No websocket URL for Chrome target ${labelHint}`);
  const page = new ChromePage(target.webSocketDebuggerUrl);
  await page.connect();
  if (!existing) await page.wait(1500);
  return page;
}

export async function fetchJson(url: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(url, init);
  if (!response.ok) throw new Error(`${response.status} ${response.statusText} for ${url}`);
  return response.json();
}

export class ChromePage {
  private nextId = 1;
  private ws?: WebSocket;
  private pending = new Map<number, { resolve: (value: unknown) => void; reject: (reason?: unknown) => void; timeout: NodeJS.Timeout }>();

  constructor(private readonly wsUrl: string) {}

  async connect(): Promise<void> {
    this.ws = new WebSocket(this.wsUrl);
    this.ws.addEventListener('message', (event) => this.onMessage(String(event.data)));
    this.ws.addEventListener('close', () => this.rejectAll(new Error('Chrome websocket closed')));
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Timed out connecting to Chrome websocket')), 10000);
      this.ws?.addEventListener('open', () => {
        clearTimeout(timeout);
        resolve();
      }, { once: true });
      this.ws?.addEventListener('error', () => {
        clearTimeout(timeout);
        reject(new Error('Chrome websocket connection error'));
      }, { once: true });
    });
    await this.send('Runtime.enable');
    await this.send('Page.enable');
  }

  async close(): Promise<void> {
    this.ws?.close();
  }

  async send(method: string, params: Record<string, unknown> = {}, timeoutMs = 30000): Promise<any> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) throw new Error('Chrome websocket is not open');
    const id = this.nextId++;
    const payload = JSON.stringify({ id, method, params });
    const promise = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timed out waiting for ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timeout });
    });
    this.ws.send(payload);
    return promise;
  }

  async evaluate<T = unknown>(expression: string, timeoutMs = 30000): Promise<T> {
    const response = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, timeoutMs);
    if (response.result?.exceptionDetails) {
      throw new Error(`Page evaluation failed: ${JSON.stringify(response.result.exceptionDetails)}`);
    }
    return response.result?.result?.value as T;
  }

  async navigate(url: string): Promise<void> {
    await this.send('Page.navigate', { url });
    await this.wait(2500);
  }

  async wait(ms: number): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, ms));
  }

  async visibleState(): Promise<{ url: string; title: string; text: string; buttons: Array<{ text: string; selector: string }>; inputs: Array<{ selector: string; placeholder: string; value: string; type: string }> }> {
    return this.evaluate(`(() => {
      function cssPath(el) {
        if (el.id) return '#' + CSS.escape(el.id);
        const parts = [];
        while (el && el.nodeType === 1 && parts.length < 5) {
          let part = el.nodeName.toLowerCase();
          if (el.className && typeof el.className === 'string') part += '.' + el.className.trim().split(/\\s+/).slice(0,2).map(CSS.escape).join('.');
          const parent = el.parentElement;
          if (parent) {
            const same = [...parent.children].filter(c => c.nodeName === el.nodeName);
            if (same.length > 1) part += ':nth-of-type(' + (same.indexOf(el) + 1) + ')';
          }
          parts.unshift(part); el = parent;
        }
        return parts.join(' > ');
      }
      const clickable = [...document.querySelectorAll('button,a,[role="button"],input[type="button"],input[type="submit"]')]
        .filter(e => !e.disabled && (e.innerText || e.value || e.getAttribute('aria-label')))
        .slice(0, 120)
        .map(e => ({ text: (e.innerText || e.value || e.getAttribute('aria-label') || '').replace(/\\s+/g,' ').trim(), selector: cssPath(e) }));
      const inputs = [...document.querySelectorAll('input,textarea,[contenteditable="true"]')]
        .filter(e => !e.disabled && e.type !== 'hidden')
        .slice(0, 80)
        .map(e => ({ selector: cssPath(e), placeholder: e.placeholder || e.getAttribute('aria-label') || '', value: e.type === 'password' ? '[redacted]' : (e.value || e.innerText || ''), type: e.type || e.tagName.toLowerCase() }));
      return { url: location.href, title: document.title, text: document.body.innerText.slice(0, 6000), buttons: clickable, inputs };
    })()`);
  }

  async clickSelector(selector: string): Promise<void> {
    await this.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) throw new Error('Element not found: ${selector.replace(/'/g, '')}');
      el.scrollIntoView({ block: 'center', inline: 'center' });
      el.click();
      return true;
    })()`);
    await this.wait(1200);
  }

  async fillSelector(selector: string, value: string): Promise<void> {
    await this.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) throw new Error('Input not found: ${selector.replace(/'/g, '')}');
      el.focus();
      el.value = ${JSON.stringify(value)};
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    await this.wait(500);
  }

  async pressEnter(selector?: string): Promise<void> {
    if (selector) await this.clickSelector(selector);
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter' });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter' });
    await this.wait(1500);
  }

  private onMessage(raw: string): void {
    const message = JSON.parse(raw);
    if (!message.id) return;
    const entry = this.pending.get(message.id);
    if (!entry) return;
    clearTimeout(entry.timeout);
    this.pending.delete(message.id);
    entry.resolve(message);
  }

  private rejectAll(error: Error): void {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timeout);
      entry.reject(error);
      this.pending.delete(id);
    }
  }
}
