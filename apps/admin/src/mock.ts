import type {
  AccountRow,
  AdjustRequest,
  AdminApi,
  AdminRoute,
  AuditAction,
  AuditEntry,
  CatalogGarment,
  ChangePasswordRequest,
  CreateAccountRequest,
  GarmentKind,
  LoginRequest,
  Me,
  Overview,
  SessionRow,
  Settings,
  SetupRequest,
  UpdateAccountRequest,
  UpdateGarmentRequest,
  UploadRow,
} from '../../../services/api/src/admin/contract';
import { AdminApiError, type CallParams } from './api';
import { createCommerceMock } from './mock-commerce';

/** Build test checks that this marker never appears in production dist/ bundles. */
export const MOCK_SENTINEL = '__AVTRYON_ADMIN_MOCK_SENTINEL__';

const HOUR_MS = 3_600_000;
const MIN_MS = 60_000;
const MIN_PASSWORD = 12;

function svgThumb(bg: string, accent: string, title: string, tag: string): string {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="190" viewBox="0 0 240 190">` +
    `<rect width="240" height="190" fill="${bg}"/>` +
    `<rect x="14" y="14" width="212" height="162" rx="8" fill="none" stroke="${accent}" stroke-opacity="0.28"/>` +
    `<path d="M96 44h48l18 22-14 12-10-10v52h-36V68l-10 10-14-12 18-22Z" fill="${accent}" fill-opacity="0.24" stroke="${accent}" stroke-opacity="0.5" stroke-width="1.5"/>` +
    `<text x="120" y="146" text-anchor="middle" fill="#e6e6e6" font-family="sans-serif" font-size="13">${title}</text>` +
    `<text x="120" y="164" text-anchor="middle" fill="#9a9a9a" font-family="sans-serif" font-size="11">${tag}</text>` +
    `</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function makeCode(seq: number): string {
  return `av_inv_${String(seq).padStart(3, '0')}_${Math.abs((seq * 2654435761) >>> 0).toString(36).slice(0, 8)}`;
}

export function createMockServer() {
  const now = Date.now();
  let signedIn: Me | null = { name: 'owner', lastLoginAt: now - 35 * MIN_MS };
  let nextAccountId = 6;
  let nextGarmentId = 5;
  let nextAuditId = 100;
  let inviteSeq = 10;

  const accounts: AccountRow[] = [
    { id: 1, name: '直播间一号', note: '晚间女装主号', balanceMs: 18 * HOUR_MS + 40 * MIN_MS, createdAt: now - 14 * 24 * HOUR_MS, lastUsedAt: now - 42 * MIN_MS, disabled: false, live: true },
    { id: 2, name: '小美试穿', note: '白班选品测试', balanceMs: 6 * HOUR_MS + 15 * MIN_MS, createdAt: now - 9 * 24 * HOUR_MS, lastUsedAt: now - 18 * MIN_MS, disabled: false, live: true },
    { id: 3, name: '周末体验号', note: '合作主播临时用', balanceMs: 2 * HOUR_MS + 5 * MIN_MS, createdAt: now - 5 * 24 * HOUR_MS, lastUsedAt: now - 26 * HOUR_MS, disabled: false, live: false },
    { id: 4, name: '备用测试', note: '', balanceMs: 12 * HOUR_MS, createdAt: now - 3 * 24 * HOUR_MS, lastUsedAt: null, disabled: false, live: false },
    { id: 5, name: '旧演示账号', note: '活动结束已停用', balanceMs: 30 * MIN_MS, createdAt: now - 20 * 24 * HOUR_MS, lastUsedAt: now - 8 * 24 * HOUR_MS, disabled: true, live: false },
  ];

  const sessions: SessionRow[] = [
    { ticketId: 'tk_9f2a4c8e1b', accountId: 1, accountName: '直播间一号', state: 'open', startedAt: now - 42 * MIN_MS, lastBeatAt: now - 6_000, closedAt: null, chargedMs: 42 * MIN_MS, revoked: false },
    { ticketId: 'tk_7c1d3e5a90', accountId: 2, accountName: '小美试穿', state: 'open', startedAt: now - 18 * MIN_MS, lastBeatAt: now - 8_000, closedAt: null, chargedMs: 18 * MIN_MS, revoked: false },
    { ticketId: 'tk_5b8a2f0c41', accountId: 1, accountName: '直播间一号', state: 'closed', startedAt: now - 6 * HOUR_MS, lastBeatAt: now - 4 * HOUR_MS, closedAt: now - 4 * HOUR_MS, chargedMs: 118 * MIN_MS, revoked: false },
    { ticketId: 'tk_4a0e9d3b72', accountId: 3, accountName: '周末体验号', state: 'closed', startedAt: now - 26 * HOUR_MS, lastBeatAt: now - 25 * HOUR_MS, closedAt: now - 25 * HOUR_MS, chargedMs: 55 * MIN_MS, revoked: false },
    { ticketId: 'tk_3d7c6b1a83', accountId: 2, accountName: '小美试穿', state: 'closed', startedAt: now - 30 * HOUR_MS, lastBeatAt: now - 29 * HOUR_MS, closedAt: now - 29 * HOUR_MS, chargedMs: 48 * MIN_MS, revoked: true },
    { ticketId: 'tk_2e6b5a9f64', accountId: 1, accountName: '直播间一号', state: 'closed', startedAt: now - 52 * HOUR_MS, lastBeatAt: now - 49 * HOUR_MS, closedAt: now - 49 * HOUR_MS, chargedMs: 165 * MIN_MS, revoked: false },
  ];

  const garments: CatalogGarment[] = [
    { id: 1, name: '法式白色真丝衬衫', kind: 'top', url: svgThumb('#262626', '#d4d4d4', '白色真丝衬衫', '上衣'), sort: 10, enabled: true, createdAt: now - 12 * 24 * HOUR_MS },
    { id: 2, name: '高腰直筒牛仔裤', kind: 'bottom', url: svgThumb('#22262b', '#8fa8c8', '直筒牛仔裤', '下装'), sort: 20, enabled: true, createdAt: now - 10 * 24 * HOUR_MS },
    { id: 3, name: '雾霾蓝针织连衣裙', kind: 'dress', url: svgThumb('#23272c', '#93b7d8', '针织连衣裙', '连衣裙'), sort: 30, enabled: true, createdAt: now - 7 * 24 * HOUR_MS },
    { id: 4, name: '复古格纹西装外套', kind: 'top', url: svgThumb('#292524', '#c9a882', '格纹西装外套', '上衣 · 已停用'), sort: 40, enabled: false, createdAt: now - 4 * 24 * HOUR_MS },
  ];

  const uploads: UploadRow[] = [
    { kind: 'garment', id: 11, accountId: 1, accountName: '直播间一号', name: '新款碎花裙', url: svgThumb('#282428', '#d29bb8', '新款碎花裙', '用户衣服'), createdAt: now - 5 * HOUR_MS, removed: false },
    { kind: 'character', id: 12, accountId: 1, accountName: '直播间一号', name: '主播正面照', url: svgThumb('#242624', '#86c59a', '主播正面照', '人物参考图'), createdAt: now - 8 * HOUR_MS, removed: false },
    { kind: 'garment', id: 13, accountId: 2, accountName: '小美试穿', name: '卡其色风衣', url: svgThumb('#2a2620', '#ccb187', '卡其色风衣', '用户衣服'), createdAt: now - 19 * HOUR_MS, removed: false },
    { kind: 'character', id: 14, accountId: 2, accountName: '小美试穿', name: '小美棚拍图', url: svgThumb('#24252a', '#9ab0d6', '小美棚拍图', '人物参考图'), createdAt: now - 28 * HOUR_MS, removed: false },
    { kind: 'garment', id: 15, accountId: 3, accountName: '周末体验号', name: '运动卫衣', url: svgThumb('#242829', '#88bcc2', '运动卫衣', '用户衣服'), createdAt: now - 40 * HOUR_MS, removed: true },
  ];

  const audit: AuditEntry[] = [
    { id: 99, at: now - 12 * MIN_MS, admin: 'owner', action: 'account.adjust', target: '直播间一号', detail: { hours: 10, reason: '周末直播备货' }, ip: '127.0.0.1' },
    { id: 98, at: now - 35 * MIN_MS, admin: 'owner', action: 'admin.login', target: 'owner', detail: {}, ip: '127.0.0.1' },
    { id: 97, at: now - 3 * HOUR_MS, admin: 'owner', action: 'garment.create', target: '雾霾蓝针织连衣裙', detail: { kind: 'dress' }, ip: '127.0.0.1' },
    { id: 96, at: now - 7 * HOUR_MS, admin: 'owner', action: 'account.create', target: '备用测试', detail: { hours: 12 }, ip: '127.0.0.1' },
    { id: 95, at: now - 29 * HOUR_MS, admin: 'owner', action: 'session.revoke', target: 'tk_3d7c6b1a83', detail: { account: '小美试穿' }, ip: '127.0.0.1' },
    { id: 94, at: now - 40 * HOUR_MS, admin: 'owner', action: 'upload.remove', target: 'garment:15', detail: { name: '运动卫衣' }, ip: '127.0.0.1' },
  ];

  const pointsHistory: { at: number; balance: number }[] = Array.from({ length: 28 }, (_, i) => {
    const at = now - (27 - i) * 6 * HOUR_MS;
    const base = i < 12 ? 36_000 - i * 920 : 58_000 - (i - 12) * 610;
    return { at, balance: Math.max(2_000, Math.round(base + ((i % 3) - 1) * 180)) };
  });

  const settings: Settings = {
    model: 'xmax-tryon-v2-live',
    keyExpireSeconds: 900,
    keyPointsLimit: 600,
    xmaxHost: 'cloud.xmax.22duck.cn',
    xmaxKeyLast4: '8f3a',
    version: '0.1.0-mock',
  };

  function pushAudit(action: AuditAction, target: string, detail: Record<string, string | number | boolean | null> = {}): void {
    audit.unshift({ id: ++nextAuditId, at: Date.now(), admin: signedIn?.name ?? null, action, target, detail, ip: '127.0.0.1' });
  }

  function requireAuth(): void {
    if (!signedIn) {
      throw new AdminApiError(401, 'NOT_SIGNED_IN', '请先登录后台');
    }
  }

  const commerce = createCommerceMock({
    now,
    pushAudit,
    adminName: () => signedIn?.name ?? null,
    creditAccount: (accountId, deltaMs) => {
      const idx = accounts.findIndex((a) => a.id === accountId);
      if (idx >= 0) accounts[idx] = { ...accounts[idx]!, balanceMs: accounts[idx]!.balanceMs + deltaMs };
    },
  });

  const COMMERCE_ROUTES = [
    'GET /characters', 'POST /characters', 'PATCH /characters/:id', 'DELETE /characters/:id',
    'GET /plans', 'POST /plans', 'PATCH /plans/:id', 'DELETE /plans/:id',
    'GET /orders', 'POST /orders/:orderNo/confirm',
    'GET /codes', 'POST /codes', 'POST /codes/void',
  ];

  async function mockCall<R extends AdminRoute>(
    route: R,
    params?: CallParams,
    body?: AdminApi[R]['req'],
  ): Promise<AdminApi[R]['res']> {
    const asRes = (v: unknown) => v as AdminApi[R]['res'];

    if (COMMERCE_ROUTES.includes(route)) {
      requireAuth();
      return (await commerce.call(route, params, body)) as AdminApi[R]['res'];
    }

    switch (route) {
      case 'GET /setup/:token': {
        const token = String(params?.token ?? '');
        if (!token || token === 'expired') {
          throw new AdminApiError(410, 'SETUP_EXPIRED', '设置链接已过期或已使用');
        }
        if (token === MOCK_SENTINEL) {
          throw new AdminApiError(410, 'SETUP_EXPIRED', MOCK_SENTINEL);
        }
        return asRes({
          name: 'owner',
          totpSecret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
          otpauthUrl: 'otpauth://totp/avtryon:owner?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=avtryon',
          expiresAt: Date.now() + 25 * MIN_MS,
        });
      }

      case 'POST /setup': {
        const req = body as SetupRequest;
        if (!req.token || req.token === 'expired') throw new AdminApiError(410, 'SETUP_EXPIRED', '设置链接已过期或已使用');
        if (req.password.length < MIN_PASSWORD) throw new AdminApiError(400, 'WEAK_PASSWORD', `密码至少需要 ${MIN_PASSWORD} 位`);
        if (!/^\d{6}$/.test(req.totpCode)) throw new AdminApiError(400, 'BAD_TOTP', '验证码必须是 6 位数字');
        signedIn = { name: 'owner', lastLoginAt: Date.now() };
        pushAudit('admin.setup', 'owner');
        return asRes(signedIn);
      }

      case 'POST /login': {
        const req = body as LoginRequest;
        if (!req.name.trim() || !req.password) throw new AdminApiError(400, 'BAD_INPUT', '请填写管理员名和密码');
        if (!/^\d{6}$/.test(req.totpCode) || req.totpCode === '000000') {
          pushAudit('admin.login_failed', req.name.trim());
          throw new AdminApiError(401, 'INVALID_CREDENTIALS', '用户名、密码或验证码不对');
        }
        signedIn = { name: req.name.trim(), lastLoginAt: Date.now() };
        pushAudit('admin.login', signedIn.name);
        return asRes(signedIn);
      }

      case 'POST /logout': {
        if (signedIn) pushAudit('admin.logout', signedIn.name);
        signedIn = null;
        return asRes({ ok: true });
      }

      case 'GET /me': {
        requireAuth();
        return asRes(signedIn);
      }

      case 'POST /password': {
        requireAuth();
        const req = body as ChangePasswordRequest;
        if (!req.oldPassword) throw new AdminApiError(400, 'BAD_INPUT', '请输入当前密码');
        if (req.newPassword.length < MIN_PASSWORD) throw new AdminApiError(400, 'WEAK_PASSWORD', `新密码至少需要 ${MIN_PASSWORD} 位`);
        if (!/^\d{6}$/.test(req.totpCode)) throw new AdminApiError(400, 'BAD_TOTP', '验证码必须是 6 位数字');
        pushAudit('admin.password', signedIn!.name);
        return asRes({ ok: true });
      }

      case 'GET /overview': {
        requireAuth();
        const liveSessions = sessions.filter((s) => s.state === 'open').length;
        const pointsBalance = pointsHistory[pointsHistory.length - 1]?.balance ?? null;
        const pointsPerHour = 186.5;
        const overview: Overview = {
          pointsBalance,
          pointsPerHour,
          hoursLeft: pointsBalance !== null ? pointsBalance / pointsPerHour : null,
          pointsHistory: [...pointsHistory],
          liveSessions,
          usedTodayMs: 2 * HOUR_MS + 58 * MIN_MS,
          used7dMs: 21 * HOUR_MS + 15 * MIN_MS,
          accounts: { total: accounts.length, disabled: accounts.filter((a) => a.disabled).length },
          recentAudit: audit.slice(0, 10),
        };
        return asRes(overview);
      }

      case 'GET /accounts': {
        requireAuth();
        return asRes(accounts.map((a) => ({ ...a })));
      }

      case 'POST /accounts': {
        requireAuth();
        const req = body as CreateAccountRequest;
        const name = req.name.trim();
        if (!name || name.length > 30) throw new AdminApiError(400, 'BAD_INPUT', '账号名需要 1 到 30 个字');
        if (!(req.hours > 0 && req.hours <= 1000)) throw new AdminApiError(400, 'BAD_INPUT', '初始时长需要在 0 到 1000 小时之间');
        const account: AccountRow = {
          id: nextAccountId++,
          name,
          note: (req.note ?? '').trim(),
          balanceMs: Math.round(req.hours * HOUR_MS),
          createdAt: Date.now(),
          lastUsedAt: null,
          disabled: false,
          live: false,
        };
        accounts.unshift(account);
        const inviteCode = makeCode(++inviteSeq);
        pushAudit('account.create', name, { hours: req.hours });
        return asRes({ account, inviteCode });
      }

      case 'PATCH /accounts/:id': {
        requireAuth();
        const id = Number(params?.id);
        const idx = accounts.findIndex((a) => a.id === id);
        if (idx < 0) throw new AdminApiError(404, 'NOT_FOUND', '账号不存在');
        const cur = accounts[idx]!;
        const req = body as UpdateAccountRequest;
        const updated: AccountRow = {
          ...cur,
          name: req.name !== undefined ? req.name.trim() : cur.name,
          note: req.note !== undefined ? req.note.trim() : cur.note,
          disabled: req.disabled !== undefined ? req.disabled : cur.disabled,
          live: req.disabled ? false : cur.live,
        };
        accounts[idx] = updated;
        pushAudit('account.update', updated.name, { disabled: updated.disabled });
        return asRes(updated);
      }

      case 'POST /accounts/:id/adjust': {
        requireAuth();
        const id = Number(params?.id);
        const idx = accounts.findIndex((a) => a.id === id);
        if (idx < 0) throw new AdminApiError(404, 'NOT_FOUND', '账号不存在');
        const req = body as AdjustRequest;
        if (!req.hours || req.hours < -1000 || req.hours > 1000) throw new AdminApiError(400, 'BAD_INPUT', '调整时长范围 -1000 到 1000 且不能为 0');
        const cur = accounts[idx]!;
        const updated: AccountRow = { ...cur, balanceMs: Math.max(0, cur.balanceMs + Math.round(req.hours * HOUR_MS)) };
        accounts[idx] = updated;
        pushAudit('account.adjust', updated.name, { hours: req.hours, reason: req.reason ?? null });
        return asRes(updated);
      }

      case 'POST /accounts/:id/reset-invite': {
        requireAuth();
        const id = Number(params?.id);
        const cur = accounts.find((a) => a.id === id);
        if (!cur) throw new AdminApiError(404, 'NOT_FOUND', '账号不存在');
        const inviteCode = makeCode(++inviteSeq);
        pushAudit('account.reset_invite', cur.name);
        return asRes({ inviteCode });
      }

      case 'GET /accounts/:id/sessions': {
        requireAuth();
        const id = Number(params?.id);
        return asRes(sessions.filter((s) => s.accountId === id));
      }

      case 'GET /sessions': {
        requireAuth();
        return asRes({
          live: sessions.filter((s) => s.state !== 'closed'),
          recent: sessions.filter((s) => s.state === 'closed').slice(0, 200),
        });
      }

      case 'POST /sessions/:ticketId/revoke': {
        requireAuth();
        const ticketId = String(params?.ticketId ?? '');
        const idx = sessions.findIndex((s) => s.ticketId === ticketId);
        if (idx < 0) throw new AdminApiError(404, 'NOT_FOUND', '会话不存在');
        const cur = sessions[idx]!;
        const updated: SessionRow = { ...cur, state: 'closed', closedAt: Date.now(), revoked: true };
        sessions[idx] = updated;
        const accIdx = accounts.findIndex((a) => a.id === cur.accountId);
        if (accIdx >= 0 && !sessions.some((s) => s.accountId === cur.accountId && s.state === 'open')) {
          accounts[accIdx] = { ...accounts[accIdx]!, live: false };
        }
        pushAudit('session.revoke', ticketId, { account: cur.accountName });
        return asRes(updated);
      }

      case 'GET /garments': {
        requireAuth();
        return asRes([...garments].sort((a, b) => a.sort - b.sort || a.id - b.id));
      }

      case 'POST /garments': {
        requireAuth();
        const name = String(params?.name ?? '').trim();
        const kind = (String(params?.kind ?? 'top') as GarmentKind);
        if (!name) throw new AdminApiError(400, 'BAD_INPUT', '请填写衣服名称');
        const created: CatalogGarment = {
          id: nextGarmentId++,
          name,
          kind,
          url: svgThumb('#26282b', '#a8b8d0', name.slice(0, 10), kind),
          sort: garments.length * 10 + 10,
          enabled: true,
          createdAt: Date.now(),
        };
        garments.push(created);
        pushAudit('garment.create', name, { kind });
        return asRes(created);
      }

      case 'PATCH /garments/:id': {
        requireAuth();
        const id = Number(params?.id);
        const idx = garments.findIndex((g) => g.id === id);
        if (idx < 0) throw new AdminApiError(404, 'NOT_FOUND', '衣服不存在');
        const req = body as UpdateGarmentRequest;
        const cur = garments[idx]!;
        const updated: CatalogGarment = {
          ...cur,
          name: req.name !== undefined ? req.name.trim() : cur.name,
          kind: req.kind ?? cur.kind,
          sort: req.sort ?? cur.sort,
          enabled: req.enabled ?? cur.enabled,
        };
        garments[idx] = updated;
        pushAudit('garment.update', updated.name, { enabled: updated.enabled });
        return asRes(updated);
      }

      case 'DELETE /garments/:id': {
        requireAuth();
        const id = Number(params?.id);
        const idx = garments.findIndex((g) => g.id === id);
        if (idx < 0) throw new AdminApiError(404, 'NOT_FOUND', '衣服不存在');
        const [removed] = garments.splice(idx, 1);
        pushAudit('garment.delete', removed!.name);
        return asRes({ ok: true });
      }

      case 'GET /uploads': {
        requireAuth();
        const accountId = params?.accountId ? Number(params.accountId) : null;
        const kind = params?.kind ? String(params.kind) : null;
        const removedParam = params?.removed !== undefined ? String(params.removed) : '0';
        const filtered = uploads.filter((u) => {
          if (accountId !== null && u.accountId !== accountId) return false;
          if (kind && u.kind !== kind) return false;
          if (removedParam === '0' && u.removed) return false;
          if (removedParam === '1' && !u.removed) return false;
          return true;
        });
        return asRes(filtered.slice(0, 200));
      }

      case 'DELETE /uploads/:kind/:id': {
        requireAuth();
        const kind = String(params?.kind ?? '');
        const id = Number(params?.id);
        const idx = uploads.findIndex((u) => u.kind === kind && u.id === id);
        if (idx < 0) throw new AdminApiError(404, 'NOT_FOUND', '上传记录不存在');
        const cur = uploads[idx]!;
        uploads[idx] = { ...cur, removed: true };
        pushAudit('upload.remove', `${kind}:${id}`, { name: cur.name });
        return asRes({ ok: true });
      }

      case 'GET /audit': {
        requireAuth();
        const action = params?.action ? String(params.action) : '';
        const limit = Math.min(500, Math.max(1, Number(params?.limit ?? 200)));
        const list = action ? audit.filter((e) => e.action === action) : audit;
        return asRes(list.slice(0, limit));
      }

      case 'GET /settings': {
        requireAuth();
        return asRes({ ...settings });
      }

      default:
        throw new Error(`unknown mock route: ${String(route)}`);
    }
  }

  return {
    call: mockCall,
    setSignedIn(user: Me | null) {
      signedIn = user;
    },
  };
}

const sharedMock = createMockServer();

export function mockCall<R extends AdminRoute>(
  route: R,
  params?: CallParams,
  body?: AdminApi[R]['req'],
): Promise<AdminApi[R]['res']> {
  return sharedMock.call(route, params, body);
}
