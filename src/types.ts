export type Category = 'restaurant' | 'grocery' | 'pharmacy' | 'convenience' | 'unknown';
export type DraftStatus =
  | 'created'
  | 'navigating'
  | 'searching'
  | 'cart_ready'
  | 'needs_user_input'
  | 'blocked'
  | 'checkout_ready'
  | 'purchase_submitting'
  | 'purchase_submitted'
  | 'cancelled'
  | 'failed';

export interface DraftItemRequest {
  name: string;
  quantity: number;
  notes?: string;
}

export interface DraftPreferences {
  budgetMax?: number;
  dietary?: string[];
  allowSubstitutions?: boolean;
  preferredStore?: string;
  deliveryAddressHint?: string;
  /**
   * cart: stop once the cart is ready for review.
   * checkout: after a clean cart, advance to the checkout/review handoff screen,
   * while still refusing the final purchase/payment/order click.
   */
  handoffTarget?: 'cart' | 'checkout';
}

export interface DraftSafety {
  requireHumanFinalCheckout: true;
  restrictedItemsAllowed: false;
}

export interface DraftRequest {
  requestText: string;
  category: Category;
  items: DraftItemRequest[];
  preferences?: DraftPreferences;
  safety?: Partial<DraftSafety>;
}

export interface VisibleTotals {
  subtotal?: string;
  deliveryFees?: string;
  total?: string;
  address?: string;
}

export interface DraftSummary {
  store?: string;
  /** Current Rappi URL at the cart/checkout handoff screen. It may be session-bound by Rappi. */
  handoffUrl?: string;
  items: Array<{ name: string; quantity?: number; notes?: string; status: 'requested' | 'added' | 'missing' | 'proposed_substitution' | 'unknown'; visibleName?: string; visiblePrice?: string }>;
  missing: string[];
  substitutions: string[];
  totals: VisibleTotals;
  warnings: string[];
}

export interface PurchaseApproval {
  approvalText: string;
  approvedBy?: string;
  approvedAt?: string;
}

export interface Draft {
  id: string;
  status: DraftStatus;
  request: DraftRequest;
  summary: DraftSummary;
  createdAt: string;
  updatedAt: string;
  error?: string;
  logs: string[];
}

export interface Capabilities {
  service: string;
  version: string;
  categories: Category[];
  requiresHumanFinalCheckout: boolean;
  persistentMemory: false;
  chromeControl: 'cdp';
  handoffTargets: Array<'cart' | 'checkout'>;
  endpoints: string[];
  safetyGuards: string[];
}
