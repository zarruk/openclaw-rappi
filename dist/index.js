import http from 'node:http';
import { URL } from 'node:url';
import { createDraft, getDraft, setStatus, updateDraft } from './drafts.js';
import { adoptCurrentCheckout, buildDraft, confirmPurchase, healthCheck, prepareCheckout } from './rappiAutomator.js';
const PORT = Number(process.env.OPENCLAW_RAPPI_PORT || 4777);
const HOST = process.env.OPENCLAW_RAPPI_HOST || '127.0.0.1';
const VALID_CATEGORIES = new Set(['restaurant', 'grocery', 'pharmacy', 'convenience', 'unknown']);
const capabilities = {
    service: 'openclaw-rappi',
    version: '0.2.0',
    categories: ['restaurant', 'grocery', 'pharmacy', 'convenience', 'unknown'],
    requiresHumanFinalCheckout: true,
    persistentMemory: false,
    chromeControl: 'cdp',
    handoffTargets: ['cart', 'checkout'],
    endpoints: ['GET /health', 'GET /capabilities', 'POST /drafts', 'POST /drafts/adopt-checkout', 'GET /drafts/:id', 'POST /drafts/:id/prepare-checkout', 'POST /drafts/:id/confirm-purchase', 'POST /drafts/:id/cancel'],
    safetyGuards: [
        'Final purchase/payment/order click requires exact per-draft approval text from the user in chat before POST /confirm-purchase',
        'Before final click, checkout total and address must still match the summarized checkout state',
        'Stops on captcha, 2FA, age verification, prescription, alcohol/tobacco signals',
        'Does not change saved payment methods, addresses, or personal data',
        'No Rappi private APIs or anti-fraud bypasses',
        'In-memory draft state only',
    ],
};
const server = http.createServer(async (req, res) => {
    try {
        const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
        addDefaultHeaders(res);
        if (req.method === 'OPTIONS')
            return sendJson(res, 204, {});
        if (req.method === 'GET' && url.pathname === '/health')
            return sendJson(res, 200, await healthCheck());
        if (req.method === 'GET' && url.pathname === '/capabilities')
            return sendJson(res, 200, capabilities);
        if (req.method === 'POST' && url.pathname === '/drafts') {
            const body = await readJson(req);
            const request = validateDraftRequest(body);
            const draft = createDraft(request);
            buildDraft(draft).catch((error) => {
                updateDraft(draft.id, { error: error instanceof Error ? error.message : String(error) });
                setStatus(draft.id, 'failed', 'Unexpected background failure');
            });
            return sendJson(res, 202, draft);
        }
        if (req.method === 'POST' && url.pathname === '/drafts/adopt-checkout') {
            const body = await readJson(req);
            const request = validateDraftRequest(body);
            const draft = createDraft(request);
            adoptCurrentCheckout(draft).catch((error) => {
                updateDraft(draft.id, { error: error instanceof Error ? error.message : String(error) });
                setStatus(draft.id, 'failed', 'Unexpected checkout adoption failure');
            });
            return sendJson(res, 202, draft);
        }
        const draftMatch = url.pathname.match(/^\/drafts\/([^/]+)$/);
        if (req.method === 'GET' && draftMatch) {
            const draft = getDraft(draftMatch[1]);
            if (!draft)
                return sendJson(res, 404, { error: 'Draft not found' });
            return sendJson(res, 200, draft);
        }
        const checkoutMatch = url.pathname.match(/^\/drafts\/([^/]+)\/prepare-checkout$/);
        if (req.method === 'POST' && checkoutMatch) {
            const draft = getDraft(checkoutMatch[1]);
            if (!draft)
                return sendJson(res, 404, { error: 'Draft not found' });
            prepareCheckout(draft).catch((error) => {
                updateDraft(draft.id, { error: error instanceof Error ? error.message : String(error) });
                setStatus(draft.id, 'failed', 'Unexpected checkout preparation failure');
            });
            return sendJson(res, 202, draft);
        }
        const confirmPurchaseMatch = url.pathname.match(/^\/drafts\/([^/]+)\/confirm-purchase$/);
        if (req.method === 'POST' && confirmPurchaseMatch) {
            const draft = getDraft(confirmPurchaseMatch[1]);
            if (!draft)
                return sendJson(res, 404, { error: 'Draft not found' });
            const approval = validatePurchaseApproval(await readJson(req));
            confirmPurchase(draft, approval).catch((error) => {
                updateDraft(draft.id, { error: error instanceof Error ? error.message : String(error) });
                setStatus(draft.id, 'failed', 'Unexpected approved purchase submission failure');
            });
            return sendJson(res, 202, draft);
        }
        const cancelMatch = url.pathname.match(/^\/drafts\/([^/]+)\/cancel$/);
        if (req.method === 'POST' && cancelMatch) {
            const draft = getDraft(cancelMatch[1]);
            if (!draft)
                return sendJson(res, 404, { error: 'Draft not found' });
            setStatus(draft.id, 'cancelled', 'Cancelled by caller. No further automation will run for this request.');
            return sendJson(res, 200, draft);
        }
        return sendJson(res, 404, { error: 'Not found' });
    }
    catch (error) {
        return sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
    }
});
server.listen(PORT, HOST, () => {
    console.log(`openclaw-rappi listening on http://${HOST}:${PORT}`);
    console.log(`Chrome CDP endpoint: ${process.env.RAPPI_CDP_URL || process.env.CHROME_CDP_URL || 'http://127.0.0.1:9222'}`);
});
function addDefaultHeaders(res) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Access-Control-Allow-Origin', 'http://127.0.0.1');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}
function validatePurchaseApproval(value) {
    if (!value || typeof value !== 'object')
        throw new Error('Body must be a JSON object');
    const input = value;
    if (typeof input.approvalText !== 'string' || !input.approvalText.trim())
        throw new Error('approvalText is required');
    return {
        approvalText: input.approvalText.trim(),
        approvedBy: typeof input.approvedBy === 'string' ? input.approvedBy : undefined,
        approvedAt: typeof input.approvedAt === 'string' ? input.approvedAt : new Date().toISOString(),
    };
}
function sendJson(res, statusCode, payload) {
    res.statusCode = statusCode;
    res.end(JSON.stringify(payload, null, 2));
}
async function readJson(req) {
    const chunks = [];
    for await (const chunk of req)
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const raw = Buffer.concat(chunks).toString('utf8');
    if (!raw.trim())
        return {};
    return JSON.parse(raw);
}
function validateDraftRequest(value) {
    if (!value || typeof value !== 'object')
        throw new Error('Body must be a JSON object');
    const input = value;
    if (typeof input.requestText !== 'string' || !input.requestText.trim())
        throw new Error('requestText is required');
    const category = VALID_CATEGORIES.has(input.category) ? input.category : 'unknown';
    if (!Array.isArray(input.items) || input.items.length === 0)
        throw new Error('items must be a non-empty array');
    const items = input.items.map((item, index) => {
        if (!item || typeof item.name !== 'string' || !item.name.trim())
            throw new Error(`items[${index}].name is required`);
        const quantity = Number(item.quantity ?? 1);
        if (!Number.isFinite(quantity) || quantity <= 0)
            throw new Error(`items[${index}].quantity must be a positive number`);
        return { name: item.name.trim(), quantity: Math.ceil(quantity), notes: typeof item.notes === 'string' ? item.notes : undefined };
    });
    const preferences = typeof input.preferences === 'object' && input.preferences ? input.preferences : {};
    const budgetMax = preferences.budgetMax === undefined ? undefined : Number(preferences.budgetMax);
    if (budgetMax !== undefined && (!Number.isFinite(budgetMax) || budgetMax <= 0))
        throw new Error('preferences.budgetMax must be a positive number');
    const handoffTarget = preferences.handoffTarget === 'checkout' ? 'checkout' : 'cart';
    if (input.safety?.requireHumanFinalCheckout === false)
        throw new Error('safety.requireHumanFinalCheckout cannot be false');
    if (input.safety?.restrictedItemsAllowed === true)
        throw new Error('safety.restrictedItemsAllowed cannot be true in this MVP');
    return {
        requestText: input.requestText.trim(),
        category,
        items,
        preferences: {
            budgetMax,
            dietary: Array.isArray(preferences.dietary) ? preferences.dietary.map(String) : [],
            allowSubstitutions: preferences.allowSubstitutions === true,
            preferredStore: typeof preferences.preferredStore === 'string' ? preferences.preferredStore : undefined,
            deliveryAddressHint: typeof preferences.deliveryAddressHint === 'string' ? preferences.deliveryAddressHint : undefined,
            handoffTarget,
        },
        safety: { requireHumanFinalCheckout: true, restrictedItemsAllowed: false },
    };
}
