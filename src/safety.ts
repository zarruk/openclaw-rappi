const FINAL_ACTION_PATTERNS = [
  /\bpedir\b/i,
  /\bpagar\b/i,
  /confirmar\s+(compra|pedido|orden|pago)/i,
  /realizar\s+(pedido|compra|pago)/i,
  /finalizar\s+(pedido|compra|pago)/i,
  /hacer\s+pedido/i,
  /enviar\s+pedido/i,
  /place\s+order/i,
  /pay\s+now/i,
  /confirm\s+(order|purchase|payment)/i,
  /submit\s+order/i,
  /complete\s+(order|purchase|payment)/i,
];

export function isFinalPurchaseAction(label: string): boolean {
  const normalized = (label || '').replace(/\s+/g, ' ').trim();
  return FINAL_ACTION_PATTERNS.some((pattern) => pattern.test(normalized));
}

const SENSITIVE_SCREEN_PATTERNS = [
  /captcha/i,
  /verificaci[oó]n\s+de\s+edad/i,
  /c[oó]digo\s+de\s+verificaci[oó]n/i,
  /2fa|doble\s+factor/i,
  /formula\s+m[eé]dica|prescripci[oó]n/i,
  /documento\s+de\s+identidad/i,
  /validaci[oó]n\s+de\s+identidad/i,
  /alcohol|tabaco|cigarr/i,
];

export function assertNotFinalPurchaseAction(label: string): void {
  const normalized = (label || '').replace(/\s+/g, ' ').trim();
  if (isFinalPurchaseAction(normalized)) {
    throw new Error(`Blocked by final-checkout guard: refusing to click "${normalized}"`);
  }
}

export function findSensitiveBlocker(visibleText: string): string | null {
  const normalized = visibleText || '';
  const found = SENSITIVE_SCREEN_PATTERNS.find((pattern) => pattern.test(normalized));
  return found ? `Sensitive or restricted screen detected (${found.source}). Human intervention required.` : null;
}

export function isProbablyCheckoutButBeforeFinal(text: string): boolean {
  return /checkout|resumen|direcci[oó]n|m[eé]todo\s+de\s+pago|tarifa|env[ií]o|total/i.test(text || '');
}
