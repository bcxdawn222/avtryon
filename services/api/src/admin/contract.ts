// The admin API contract (docs/plans/admin.md). services/api implements it, apps/admin calls it; both import these
// types, so a change here is a change on both sides. Every path is under /api/admin. Times are ms since the Unix epoch,
// durations are ms. No response ever carries a password, TOTP secret, token, invite code (except the one-time
// `inviteCode` fields below), or Xmax key.

export type GarmentKind = 'top' | 'bottom' | 'dress';

export type AdminError = { readonly success: false; readonly code: string; readonly message: string };

// ---- auth -------------------------------------------------------------------------------------------------------

export type SetupInfo = { readonly name: string; readonly totpSecret: string; readonly otpauthUrl: string; readonly expiresAt: number };
export type SetupRequest = { readonly token: string; readonly password: string; readonly totpCode: string };
export type LoginRequest = { readonly name: string; readonly password: string; readonly totpCode: string };
export type Me = { readonly name: string; readonly lastLoginAt: number | null };
export type ChangePasswordRequest = { readonly oldPassword: string; readonly newPassword: string; readonly totpCode: string };

/** At least 12 characters; checked on both sides. */
export const MIN_PASSWORD_LENGTH = 12;

// ---- overview ---------------------------------------------------------------------------------------------------

export type Overview = {
  /** Xmax points now; null when Xmax could not be reached. */
  readonly pointsBalance: number | null;
  /** Points used per hour over the last 24 h of snapshots; null with fewer than two snapshots. */
  readonly pointsPerHour: number | null;
  /** pointsBalance / pointsPerHour, hours; null when either is null or the rate is 0. */
  readonly hoursLeft: number | null;
  /** Last 7 days of snapshots, oldest first. */
  readonly pointsHistory: readonly { readonly at: number; readonly balance: number }[];
  readonly liveSessions: number;
  readonly usedTodayMs: number;
  readonly used7dMs: number;
  readonly accounts: { readonly total: number; readonly disabled: number };
  readonly recentAudit: readonly AuditEntry[];
};

// ---- accounts ---------------------------------------------------------------------------------------------------

export type AccountRow = {
  readonly id: number;
  readonly name: string;
  readonly note: string;
  readonly balanceMs: number;
  readonly createdAt: number;
  /** Start of the most recent session that started; null if never used. */
  readonly lastUsedAt: number | null;
  readonly disabled: boolean;
  readonly live: boolean;
  readonly stopPending?: boolean;
};
export type CreateAccountRequest = { readonly name: string; readonly hours: number; readonly note?: string };
/** The invite code is in this response only; it is stored hashed. */
export type CreatedAccount = { readonly account: AccountRow; readonly inviteCode: string };
/** hours may be negative (take time away); the balance never goes below 0. */
export type AdjustRequest = { readonly hours: number; readonly expectedBalanceMs?: number; readonly reason?: string };
export type UpdateAccountRequest = { readonly name?: string; readonly note?: string; readonly disabled?: boolean };
export type ResetInvite = { readonly inviteCode: string };

/** Name 1-30 chars, note 0-200, hours 0 < h <= 1000 for create, -1000..1000 (not 0) for adjust. */
export const LIMITS = { name: 30, note: 200, hours: 1000 } as const;

// ---- sessions ---------------------------------------------------------------------------------------------------

export type SessionRow = {
  readonly ticketId: string;
  readonly accountId: number;
  readonly accountName: string;
  readonly state: 'claimed' | 'open' | 'closed';
  readonly startedAt: number | null;
  readonly lastBeatAt: number | null;
  readonly closedAt: number | null;
  readonly chargedMs: number;
  readonly revoked: boolean;
};
export type SessionList = { readonly live: readonly SessionRow[]; readonly recent: readonly SessionRow[] };

// ---- catalog garments -------------------------------------------------------------------------------------------

export type CatalogGarment = {
  readonly id: number;
  readonly name: string;
  readonly kind: GarmentKind;
  readonly url: string;
  readonly sort: number;
  readonly enabled: boolean;
  readonly createdAt: number;
};
export type UpdateGarmentRequest = { readonly name?: string; readonly kind?: GarmentKind; readonly sort?: number; readonly enabled?: boolean };

// ---- catalog characters -----------------------------------------------------------------------------------------

export type CatalogCharacter = {
  readonly id: number;
  readonly name: string;
  readonly prompt: string;
  readonly url: string;
  readonly width: number;
  readonly height: number;
  readonly bytes: number;
  readonly sort: number;
  readonly enabled: boolean;
  readonly createdAt: number;
};
export type CreateCharacterRequest = {
  readonly name: string;
  readonly prompt?: string;
  readonly url: string;
  readonly width?: number;
  readonly height?: number;
  readonly bytes?: number;
  readonly sort?: number;
  readonly enabled?: boolean;
};
export type UpdateCharacterRequest = {
  readonly name?: string;
  readonly prompt?: string;
  readonly url?: string;
  readonly width?: number;
  readonly height?: number;
  readonly bytes?: number;
  readonly sort?: number;
  readonly enabled?: boolean;
};

// ---- plans, orders, redeem codes --------------------------------------------------------------------------------

export type PlanRow = {
  readonly id: number;
  readonly name: string;
  readonly priceCents: number;
  readonly baseMs: number;
  readonly bonusMs: number;
  readonly creditsMs: number;
  readonly level: number;
  readonly durationDays: number;
  readonly sort: number;
  readonly enabled: boolean;
  readonly createdAt: number;
};
/** Durations in ms; price in CNY cents. */
export type CreatePlanRequest = {
  readonly name: string;
  readonly priceCents: number;
  readonly baseMs: number;
  readonly bonusMs?: number;
  readonly level?: number;
  readonly durationDays?: number;
  readonly sort?: number;
  readonly enabled?: boolean;
};
export type UpdatePlanRequest = {
  readonly name?: string;
  readonly priceCents?: number;
  readonly baseMs?: number;
  readonly bonusMs?: number;
  readonly level?: number;
  readonly durationDays?: number;
  readonly sort?: number;
  readonly enabled?: boolean;
};

export type OrderStatus = 'pending' | 'paid' | 'cancelled';
export type AdminOrderRow = {
  readonly id: number;
  readonly orderNo: string;
  readonly accountId: number;
  readonly accountName: string;
  readonly planId: number;
  readonly planName: string;
  readonly amountCents: number;
  readonly creditsMs: number;
  readonly status: OrderStatus;
  readonly createdAt: number;
  readonly paidAt: number | null;
  readonly paidBy: string | null;
  readonly note: string;
  readonly cancelledAt: number | null;
};
export type ConfirmOrderRequest = { readonly note?: string };

export type RedeemCodeStatus = 'unused' | 'redeemed' | 'void';
export type RedeemCodeRow = {
  readonly id: number;
  readonly amountMs: number;
  readonly status: RedeemCodeStatus;
  readonly batch: string;
  readonly note: string;
  readonly createdAt: number;
  readonly redeemedBy: number | null;
  readonly redeemedByName: string | null;
  readonly redeemedAt: number | null;
  readonly voidedAt: number | null;
};
/** amount_ms, minutes or hours: exactly one is required. count defaults to 1, at most 500. */
export type CreateCodesRequest = {
  readonly amount_ms?: number;
  readonly minutes?: number;
  readonly hours?: number;
  readonly count?: number;
  readonly batch?: string;
  readonly note?: string;
};
export type CreatedCodes = {
  readonly batch: string;
  readonly amountMs: number;
  readonly count: number;
  /** Plaintext codes, returned only by this call. */
  readonly codes: readonly string[];
  readonly items: readonly (RedeemCodeRow & { readonly code: string })[];
};
export type VoidCodeRequest = { readonly id: number };

// ---- user uploads -----------------------------------------------------------------------------------------------

export type UploadRow = {
  readonly kind: 'garment' | 'character';
  readonly id: number;
  readonly accountId: number;
  readonly accountName: string;
  readonly name: string;
  readonly url: string;
  readonly createdAt: number;
  readonly removed: boolean;
};

// ---- audit and settings -----------------------------------------------------------------------------------------

/** Every audit action, once: the type comes from this list, so the audit filter (manage-overview.ts) and the page
 * labels (apps/admin format.ts, a Record over AuditAction) cannot miss a new one. */
export const AUDIT_ACTIONS = [
  'admin.setup', 'admin.login', 'admin.login_failed', 'admin.logout', 'admin.password', 'admin.password_failed',
  'account.create', 'account.adjust', 'account.update', 'account.reset_invite',
  'session.revoke',
  'garment.create', 'garment.update', 'garment.delete',
  'character.create', 'character.update', 'character.delete',
  'plan.create', 'plan.update', 'plan.delete',
  'order.confirm',
  'code.create', 'code.void',
  'upload.remove',
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export type AuditEntry = {
  readonly id: number;
  readonly at: number;
  readonly admin: string | null;
  readonly action: AuditAction;
  readonly target: string;
  /** Plain facts (hours added, old and new name); never a secret. */
  readonly detail: Readonly<Record<string, string | number | boolean | null>>;
  readonly ip: string;
};

export type Settings = {
  readonly model: string;
  readonly keyExpireSeconds: number;
  readonly keyPointsLimit: number;
  /** Host name only, e.g. cloud.xmax.22duck.cn. */
  readonly xmaxHost: string;
  /** Last 4 characters of the Xmax key, or null when it is not set. */
  readonly xmaxKeyLast4: string | null;
  readonly version: string;
};

// ---- the endpoint table -----------------------------------------------------------------------------------------
// `req` is the JSON body (or, for uploads, the raw image with its content type and the listed query); `res` is the
// JSON on 2xx. Errors are AdminError with 400 (bad input), 401 (not signed in), 403 (Origin check failed),
// 404, 409 (conflict), 410 (setup link used or expired), 429 (rate limited), 502 (Xmax or COS failed).

export type AdminApi = {
  'GET /setup/:token': { req: void; res: SetupInfo };
  'POST /setup': { req: SetupRequest; res: Me };
  'POST /login': { req: LoginRequest; res: Me };
  'POST /logout': { req: void; res: { ok: true } };
  'GET /me': { req: void; res: Me };
  'POST /password': { req: ChangePasswordRequest; res: { ok: true } };

  'GET /overview': { req: void; res: Overview };

  'GET /accounts': { req: void; res: readonly AccountRow[] };
  'POST /accounts': { req: CreateAccountRequest; res: CreatedAccount };
  'PATCH /accounts/:id': { req: UpdateAccountRequest; res: AccountRow };
  'POST /accounts/:id/adjust': { req: AdjustRequest; res: AccountRow };
  'POST /accounts/:id/reset-invite': { req: void; res: ResetInvite };
  'GET /accounts/:id/sessions': { req: void; res: readonly SessionRow[] };

  'GET /sessions': { req: void; res: SessionList };
  'POST /sessions/:ticketId/revoke': { req: void; res: SessionRow };

  'GET /garments': { req: void; res: readonly CatalogGarment[] };
  /** Raw image body (JPG/PNG/WebP, <= 5 MB, header checked); query ?name=&kind=. */
  'POST /garments': { req: Blob; res: CatalogGarment };
  'PATCH /garments/:id': { req: UpdateGarmentRequest; res: CatalogGarment };
  'DELETE /garments/:id': { req: void; res: { ok: true } };

  'GET /characters': { req: void; res: readonly CatalogCharacter[] };
  /** Raw image body (JPG/PNG/WebP, <= 5 MB) with query ?name=&prompt=&sort=, or a JSON CreateCharacterRequest with a URL. */
  'POST /characters': { req: CreateCharacterRequest | Blob; res: CatalogCharacter };
  'PATCH /characters/:id': { req: UpdateCharacterRequest; res: CatalogCharacter };
  'DELETE /characters/:id': { req: void; res: { ok: true } };

  'GET /plans': { req: void; res: readonly PlanRow[] };
  'POST /plans': { req: CreatePlanRequest; res: PlanRow };
  'PATCH /plans/:id': { req: UpdatePlanRequest; res: PlanRow };
  'DELETE /plans/:id': { req: void; res: { ok: true } };

  /** Query ?status=pending|paid|cancelled&limit= (<= 500), newest first. */
  'GET /orders': { req: void; res: readonly AdminOrderRow[] };
  'POST /orders/:orderNo/confirm': { req: ConfirmOrderRequest; res: AdminOrderRow };

  /** Query ?status=unused|redeemed|void&batch=&limit= (<= 500), newest first. */
  'GET /codes': { req: void; res: readonly RedeemCodeRow[] };
  'POST /codes': { req: CreateCodesRequest; res: CreatedCodes };
  'POST /codes/void': { req: VoidCodeRequest; res: RedeemCodeRow };

  /** Query ?accountId=&kind=&removed=0|1, newest first, at most 200. */
  'GET /uploads': { req: void; res: readonly UploadRow[] };
  'DELETE /uploads/:kind/:id': { req: void; res: { ok: true } };

  /** Query ?action=&limit= (<= 500), newest first. */
  'GET /audit': { req: void; res: readonly AuditEntry[] };
  'GET /settings': { req: void; res: Settings };
};

export type AdminRoute = keyof AdminApi;
