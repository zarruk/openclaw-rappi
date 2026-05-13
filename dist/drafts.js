import { randomUUID } from 'node:crypto';
const drafts = new Map();
export function createDraft(request) {
    const now = new Date().toISOString();
    const draft = {
        id: randomUUID(),
        status: 'created',
        request: {
            ...request,
            safety: { requireHumanFinalCheckout: true, restrictedItemsAllowed: false, ...(request.safety || {}) },
            preferences: request.preferences || {},
        },
        summary: {
            items: request.items.map((item) => ({ name: item.name, quantity: item.quantity, notes: item.notes, status: 'requested' })),
            missing: [],
            substitutions: [],
            totals: {},
            warnings: [],
        },
        createdAt: now,
        updatedAt: now,
        logs: [],
    };
    drafts.set(draft.id, draft);
    return draft;
}
export function getDraft(id) {
    return drafts.get(id);
}
export function updateDraft(id, patch) {
    const draft = drafts.get(id);
    if (!draft)
        throw new Error(`Draft not found: ${id}`);
    Object.assign(draft, patch, { updatedAt: new Date().toISOString() });
    drafts.set(id, draft);
    return draft;
}
export function setStatus(id, status, message) {
    const draft = getDraft(id);
    if (!draft)
        throw new Error(`Draft not found: ${id}`);
    draft.status = status;
    draft.updatedAt = new Date().toISOString();
    if (message)
        draft.logs.push(`${new Date().toISOString()} ${message}`);
    return draft;
}
export function appendLog(id, message) {
    const draft = getDraft(id);
    if (!draft)
        return;
    draft.logs.push(`${new Date().toISOString()} ${message}`);
    draft.updatedAt = new Date().toISOString();
}
