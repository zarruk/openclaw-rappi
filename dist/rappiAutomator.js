import { appendLog, setStatus, updateDraft } from './drafts.js';
import { openOrReuseTab, probeChrome } from './chrome.js';
import { assertNotFinalPurchaseAction, findSensitiveBlocker, isProbablyCheckoutButBeforeFinal } from './safety.js';
const RAPPI_HOME = process.env.RAPPI_HOME_URL || 'https://www.rappi.com.co/';
export async function healthCheck() {
    const chrome = await probeChrome();
    let rappiReachable = false;
    try {
        const res = await fetch(RAPPI_HOME, { method: 'HEAD', redirect: 'follow' });
        rappiReachable = res.ok;
    }
    catch {
        rappiReachable = false;
    }
    const hasRappiTab = !!chrome.targets?.some((target) => /rappi\./i.test(target.url));
    return {
        ok: chrome.ok && rappiReachable,
        chromeControl: chrome.ok,
        cdpUrl: chrome.cdpUrl,
        rappiReachable,
        session: hasRappiTab ? 'rappi_tab_present' : 'unknown_until_opened',
        message: chrome.ok ? 'Service reachable. Login state is verified when a draft opens Rappi.' : chrome.message,
    };
}
export async function buildDraft(draft) {
    let page;
    try {
        setStatus(draft.id, 'navigating', 'Opening Rappi in visible Chrome');
        page = await openOrReuseTab(RAPPI_HOME, 'Rappi');
        await page.navigate(RAPPI_HOME);
        let state = await page.visibleState();
        const sensitive = findSensitiveBlocker(state.text);
        if (sensitive)
            return block(draft.id, sensitive);
        if (requiresLogin(state.text))
            return needsUser(draft.id, 'Rappi is asking for login or account access. Please log in manually in Chrome, then retry.');
        if (needsAddress(state.text) && !draft.request.preferences?.deliveryAddressHint) {
            draft.summary.warnings.push('Rappi may need manual address confirmation. I will not modify saved addresses without explicit confirmation.');
        }
        setStatus(draft.id, 'searching', 'Searching requested store/items');
        const query = searchQueryFor(draft.request.items, draft.request.preferences?.preferredStore, draft.request.requestText);
        const searched = await useSearch(page, query);
        appendLog(draft.id, searched ? `Searched Rappi for: ${query}` : 'Could not find a reliable search input; leaving Rappi open for manual intervention.');
        if (!searched)
            return needsUser(draft.id, 'Could not find Rappi search box reliably. Rappi is open; please search/select manually or retry after the page finishes loading.');
        state = await page.visibleState();
        const blocker = findSensitiveBlocker(state.text);
        if (blocker)
            return block(draft.id, blocker);
        await maybeOpenFirstRelevantResult(page, draft.request.preferences?.preferredStore || draft.request.items[0]?.name);
        await page.wait(2500);
        const added = [];
        const missing = [];
        for (const item of draft.request.items) {
            const itemAdded = await addItem(page, item);
            if (itemAdded)
                added.push(item.name);
            else
                missing.push(item.name);
        }
        state = await page.visibleState();
        const summary = summarizeFromPage(draft, state.text, added, missing, state.url);
        const budgetWarning = budgetCheck(summary.totals.total || summary.totals.subtotal, draft.request.preferences?.budgetMax);
        if (budgetWarning) {
            summary.warnings.push(budgetWarning);
            updateDraft(draft.id, { summary });
            return setStatus(draft.id, 'needs_user_input', budgetWarning), undefined;
        }
        updateDraft(draft.id, { summary });
        if (missing.length) {
            setStatus(draft.id, 'needs_user_input', 'Some requested items could not be confidently added.');
        }
        else if (draft.request.preferences?.handoffTarget === 'checkout') {
            setStatus(draft.id, 'cart_ready', 'Cart appears ready. Advancing to checkout handoff screen without final purchase click.');
            await page?.close().catch(() => undefined);
            page = undefined;
            await prepareCheckout(draft);
        }
        else {
            setStatus(draft.id, 'cart_ready', 'Cart appears ready for review.');
        }
    }
    catch (error) {
        fail(draft.id, error);
    }
    finally {
        await page?.close().catch(() => undefined);
    }
}
export async function prepareCheckout(draft) {
    let page;
    try {
        if (draft.status === 'cancelled')
            throw new Error('Draft is cancelled');
        setStatus(draft.id, 'navigating', 'Preparing checkout without final purchase click');
        page = await openOrReuseTab(RAPPI_HOME, 'Rappi');
        let state = await page.visibleState();
        const blocker = findSensitiveBlocker(state.text);
        if (blocker)
            return block(draft.id, blocker);
        const cartButton = findButton(state.buttons, [/carrito/i, /canasta/i, /ver\s+(pedido|orden|carrito)/i, /basket/i, /cart/i]);
        if (cartButton)
            await safeClick(page, cartButton.selector, cartButton.text);
        state = await page.visibleState();
        const nextButton = findButton(state.buttons, [/checkout/i, /continuar/i, /siguiente/i]);
        if (nextButton)
            await safeClick(page, nextButton.selector, nextButton.text);
        state = await page.visibleState();
        const sensitive = findSensitiveBlocker(state.text);
        if (sensitive)
            return block(draft.id, sensitive);
        const summary = summarizeFromPage(draft, state.text, [], [], state.url);
        updateDraft(draft.id, { summary });
        const finalButton = findButton(state.buttons, [/\bpedir\b/i, /\bpagar\b/i, /confirmar/i, /place order/i, /pay now/i]);
        if (finalButton || isProbablyCheckoutButBeforeFinal(state.text)) {
            setStatus(draft.id, 'checkout_ready', finalButton ? `Stopped before final button: "${finalButton.text}"` : 'Stopped at checkout/review screen before final purchase action.');
        }
        else {
            setStatus(draft.id, 'needs_user_input', 'Could not confirm checkout screen. Rappi is open for manual review.');
        }
    }
    catch (error) {
        fail(draft.id, error);
    }
    finally {
        await page?.close().catch(() => undefined);
    }
}
export async function adoptCurrentCheckout(draft) {
    let page;
    try {
        if (draft.status === 'cancelled')
            throw new Error('Draft is cancelled');
        setStatus(draft.id, 'navigating', 'Adopting the currently visible Rappi checkout without clicking final purchase');
        page = await openOrReuseTab(RAPPI_HOME, 'Rappi checkout');
        const preferredCheckoutUrl = draft.request.preferences?.checkoutUrl;
        if (typeof preferredCheckoutUrl === 'string' && preferredCheckoutUrl) {
            await page.navigate(preferredCheckoutUrl);
        }
        let state = await page.visibleState();
        if (!/\/checkout\//i.test(state.url) && /turbo/i.test(draft.request.requestText + ' ' + draft.request.preferences?.preferredStore)) {
            await page.navigate('https://www.rappi.com.co/checkout/turbo');
            state = await page.visibleState();
        }
        const blocker = findSensitiveBlocker(state.text);
        if (blocker)
            return block(draft.id, blocker);
        const added = draft.request.items.map((item) => item.name);
        const summary = summarizeFromPage(draft, state.text, added, [], state.url);
        updateDraft(draft.id, { summary });
        const finalButton = findButton(state.buttons, [/\bpedir\b/i, /\bpagar\b/i, /confirmar/i, /hacer\s+pedido/i, /place order/i, /pay now/i]);
        if (finalButton || isProbablyCheckoutButBeforeFinal(state.text)) {
            setStatus(draft.id, 'checkout_ready', finalButton ? `Adopted checkout and stopped before final button: "${finalButton.text}"` : 'Adopted checkout/review screen before final purchase action.');
        }
        else {
            setStatus(draft.id, 'needs_user_input', 'Could not confirm checkout screen while adopting current Rappi state.');
        }
    }
    catch (error) {
        fail(draft.id, error);
    }
    finally {
        await page?.close().catch(() => undefined);
    }
}
export async function confirmPurchase(draft, approval) {
    let page;
    try {
        if (draft.status === 'cancelled')
            throw new Error('Draft is cancelled');
        if (draft.status !== 'checkout_ready')
            throw new Error(`Draft must be checkout_ready before purchase confirmation; current status is ${draft.status}`);
        validateApproval(draft, approval);
        setStatus(draft.id, 'purchase_submitting', 'Submitting approved purchase; stopping on any sensitive or changed checkout state');
        page = await openOrReuseTab(draft.summary.handoffUrl || RAPPI_HOME, 'Rappi checkout');
        await page.navigate(draft.summary.handoffUrl || pageUrlFromDraft(draft));
        await page.wait(2500);
        let state = await page.visibleState();
        const blocker = findSensitiveBlocker(state.text);
        if (blocker)
            return block(draft.id, blocker);
        assertCheckoutStillMatches(draft, state.text);
        const clicked = await clickFinalPurchaseButton(page);
        if (!clicked) {
            setStatus(draft.id, 'needs_user_input', 'Could not find a final purchase/payment button safely. Rappi is open at checkout for manual review.');
            return;
        }
        await page.wait(5000);
        state = await page.visibleState();
        const postClickBlocker = findSensitiveBlocker(state.text);
        if (postClickBlocker)
            return block(draft.id, postClickBlocker);
        const summary = summarizeFromPage(draft, state.text, [], [], state.url);
        updateDraft(draft.id, { summary });
        setStatus(draft.id, 'purchase_submitted', 'Approved purchase click was submitted. Check Rappi for final order status.');
    }
    catch (error) {
        fail(draft.id, error);
    }
    finally {
        await page?.close().catch(() => undefined);
    }
}
function validateApproval(draft, approval) {
    const approvalText = (approval?.approvalText || '').trim();
    const expected = `APRUEBO COMPRA RAPPI ${draft.id}`;
    if (approvalText !== expected) {
        throw new Error(`Explicit approval text must match exactly: ${expected}`);
    }
    if (!draft.summary.totals.total)
        throw new Error('Cannot submit purchase without a visible total in the checkout summary.');
    if (!draft.summary.totals.address)
        throw new Error('Cannot submit purchase without a visible delivery address in the checkout summary.');
}
function assertCheckoutStillMatches(draft, text) {
    const normalized = text || '';
    const expectedTotal = draft.summary.totals.total;
    const expectedAddress = draft.summary.totals.address;
    if (expectedTotal && !normalized.includes(expectedTotal)) {
        throw new Error(`Checkout total changed or is no longer visible. Expected ${expectedTotal}.`);
    }
    if (expectedAddress) {
        const addressNeedle = expectedAddress.replace(/^(entregar\s+en|direcci[oó]n|delivery)\s*:?\s*/i, '').trim();
        if (addressNeedle && !normalized.includes(addressNeedle)) {
            throw new Error('Checkout delivery address changed or is no longer visible.');
        }
    }
}
async function clickFinalPurchaseButton(page) {
    return page.evaluate(`(async () => {
    const finalPatterns = [
      /\\bpedir\\b/i,
      /\\bpagar\\b/i,
      /confirmar\\s+(compra|pedido|orden|pago)/i,
      /realizar\\s+(pedido|compra|pago)/i,
      /finalizar\\s+(pedido|compra|pago)/i,
      /hacer\\s+pedido/i,
      /enviar\\s+pedido/i,
      /place\\s+order/i,
      /pay\\s+now/i,
      /confirm\\s+(order|purchase|payment)/i,
      /submit\\s+order/i,
      /complete\\s+(order|purchase|payment)/i,
    ];
    const clickables = () => [...document.querySelectorAll('button,[role="button"],input[type="button"],input[type="submit"]')]
      .filter(el => !el.disabled && (el.innerText || el.value || el.getAttribute('aria-label')));
    for (const y of [0, document.body.scrollHeight, document.body.scrollHeight / 2, 0]) {
      window.scrollTo(0, y);
      await new Promise(resolve => setTimeout(resolve, 600));
      const button = clickables().find(el => finalPatterns.some(pattern => pattern.test((el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim())));
      if (button) {
        button.scrollIntoView({ block: 'center', inline: 'center' });
        await new Promise(resolve => setTimeout(resolve, 300));
        button.click();
        return true;
      }
    }
    return false;
  })()`, 15000);
}
function pageUrlFromDraft(draft) {
    return draft.summary.handoffUrl || RAPPI_HOME;
}
function requiresLogin(text) {
    return /inicia\s+sesi[oó]n|ingresa\s+a\s+tu\s+cuenta|login|continuar\s+con\s+google|celular/i.test(text);
}
function needsAddress(text) {
    return /direcci[oó]n|entregar\s+en|ubicaci[oó]n|delivery address/i.test(text);
}
function searchQueryFor(items, preferredStore, requestText) {
    if (preferredStore)
        return preferredStore;
    if (items.length === 1)
        return items[0].name;
    return items.map((item) => item.name).slice(0, 3).join(' ') || requestText;
}
async function useSearch(page, query) {
    const state = await page.visibleState();
    const searchInput = state.inputs.find((input) => /buscar|search|producto|restaurante|tienda/i.test(input.placeholder + ' ' + input.selector));
    if (!searchInput)
        return false;
    await page.fillSelector(searchInput.selector, query);
    await page.pressEnter(searchInput.selector);
    return true;
}
async function maybeOpenFirstRelevantResult(page, wanted) {
    const state = await page.visibleState();
    const escaped = wanted.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const result = findButton(state.buttons, [new RegExp(escaped, 'i'), /ver\s+tienda/i, /restaurante/i, /tienda/i]);
    if (result)
        await safeClick(page, result.selector, result.text);
}
async function addItem(page, item) {
    let state = await page.visibleState();
    const searchInput = state.inputs.find((input) => /buscar|search|producto|plato/i.test(input.placeholder + ' ' + input.selector));
    if (searchInput) {
        await page.fillSelector(searchInput.selector, item.name);
        await page.pressEnter(searchInput.selector);
        await page.wait(1500);
    }
    state = await page.visibleState();
    const blocker = findSensitiveBlocker(state.text);
    if (blocker)
        throw new Error(blocker);
    const itemRegex = new RegExp(item.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const openItem = findButton(state.buttons, [itemRegex, /ver\s+opciones/i, /seleccionar/i]);
    if (openItem && !/agregar|añadir|sumar|\+/i.test(openItem.text)) {
        await safeClick(page, openItem.selector, openItem.text);
        await page.wait(1000);
        state = await page.visibleState();
    }
    const add = findButton(state.buttons, [/agregar/i, /a[ñn]adir/i, /sumar/i, /^\+$/i, /add/i]);
    if (!add)
        return false;
    for (let i = 0; i < Math.max(1, item.quantity || 1); i++) {
        await safeClick(page, add.selector, add.text || 'Agregar');
        await page.wait(800);
    }
    return true;
}
async function safeClick(page, selector, label) {
    assertNotFinalPurchaseAction(label);
    await page.clickSelector(selector);
}
function findButton(buttons, patterns) {
    return buttons.find((button) => patterns.some((pattern) => pattern.test(button.text)));
}
function summarizeFromPage(draft, text, added, missing, handoffUrl) {
    const totals = extractTotals(text);
    return {
        store: extractStore(text),
        handoffUrl,
        items: draft.request.items.map((item) => ({
            name: item.name,
            quantity: item.quantity,
            notes: item.notes,
            status: added.includes(item.name) ? 'added' : missing.includes(item.name) ? 'missing' : 'unknown',
        })),
        missing,
        substitutions: [],
        totals,
        warnings: [...draft.summary.warnings],
    };
}
function extractStore(text) {
    const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
    return lines.find((line) => line.length > 2 && line.length < 60 && !/buscar|carrito|total|subtotal|direcci[oó]n/i.test(line));
}
function extractTotals(text) {
    const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
    const pricePattern = /\$\s?[\d.,]+/;
    const find = (label) => {
        for (let index = 0; index < lines.length; index++) {
            const line = lines[index] || '';
            if (!label.test(line))
                continue;
            const inlinePrice = line.match(pricePattern)?.[0];
            if (inlinePrice)
                return inlinePrice;
            for (let offset = 1; offset <= 3; offset++) {
                const nearbyPrice = lines[index + offset]?.match(pricePattern)?.[0];
                if (nearbyPrice)
                    return nearbyPrice;
            }
        }
        return undefined;
    };
    const findAddress = () => {
        const index = lines.findIndex((line) => /entregar\s+en|direcci[oó]n\s+de\s+entrega|delivery address/i.test(line));
        if (index < 0)
            return undefined;
        for (let offset = 1; offset <= 5; offset++) {
            const candidate = lines[index + offset];
            if (!candidate || /cambiar|instrucciones|opcional/i.test(candidate))
                continue;
            return candidate;
        }
        return lines[index];
    };
    return {
        subtotal: find(/subtotal|costo\s+de\s+productos/i),
        deliveryFees: find(/env[ií]o|domicilio|tarifa/i),
        total: find(/^total$/i),
        address: findAddress(),
    };
}
function budgetCheck(totalText, budgetMax) {
    if (!budgetMax || !totalText)
        return null;
    const value = Number(totalText.replace(/[^\d]/g, ''));
    if (value && value > budgetMax)
        return `Visible total/subtotal (${totalText}) exceeds budget max (${budgetMax}). Stopping for confirmation.`;
    return null;
}
function needsUser(id, message) {
    const draft = updateDraft(id, { error: message });
    draft.summary.warnings.push(message);
    setStatus(id, 'needs_user_input', message);
}
function block(id, message) {
    const draft = updateDraft(id, { error: message });
    draft.summary.warnings.push(message);
    setStatus(id, 'blocked', message);
}
function fail(id, error) {
    const message = error instanceof Error ? error.message : String(error);
    updateDraft(id, { error: message });
    setStatus(id, 'failed', message);
}
