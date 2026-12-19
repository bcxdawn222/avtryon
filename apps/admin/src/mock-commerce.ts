import type {
  AdminOrderRow, AuditAction, CatalogCharacter, ConfirmOrderRequest, CreateCharacterRequest, CreateCodesRequest,
  CreatePlanRequest, PlanRow, RedeemCodeRow, UpdateCharacterRequest, UpdatePlanRequest,
} from '../../../services/api/src/admin/contract';
import { AdminApiError, type CallParams } from './api';

// In-memory commerce backend for the admin mock mode (plans, orders, redeem codes, official characters).

const HOUR_MS = 3_600_000;
const MIN_MS = 60_000;

function characterThumb(title: string, tag: string): string {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="300" viewBox="0 0 240 300">` +
    `<rect width="240" height="300" fill="#26282c"/>` +
    `<circle cx="120" cy="118" r="46" fill="#c8b0d8" fill-opacity="0.28" stroke="#c8b0d8" stroke-opacity="0.5"/>` +
    `<path d="M52 250c8-42 34-64 68-64s60 22 68 64" fill="#c8b0d8" fill-opacity="0.2" stroke="#c8b0d8" stroke-opacity="0.5"/>` +
    `<text x="120" y="262" text-anchor="middle" fill="#e6e6e6" font-family="sans-serif" font-size="13">${title}</text>` +
    `<text x="120" y="280" text-anchor="middle" fill="#9a9a9a" font-family="sans-serif" font-size="11">${tag}</text>` +
    `</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function createCommerceMock(options: {
  readonly now: number;
  readonly pushAudit: (action: AuditAction, target: string, detail?: Record<string, string | number | boolean | null>) => void;
  readonly adminName: () => string | null;
  readonly creditAccount: (accountId: number, deltaMs: number) => void;
}) {
  const { now, pushAudit } = options;
  let nextCharacterId = 4;
  let nextPlanId = 4;
  let nextOrderId = 3;
  let nextCodeId = 4;
  let codeSeq = 0;

  const characters: CatalogCharacter[] = [
    { id: 1, name: '都市女主', prompt: '保持人物五官与气质，都市夜景棚拍光线，正面半身', url: characterThumb('都市女主', '官方角色'), width: 768, height: 1024, bytes: 184_320, sort: 10, enabled: true, createdAt: now - 15 * 24 * HOUR_MS },
    { id: 2, name: '清新男生', prompt: '清爽短发，校园白衬衫，自然光', url: characterThumb('清新男生', '官方角色'), width: 768, height: 1024, bytes: 172_032, sort: 20, enabled: true, createdAt: now - 12 * 24 * HOUR_MS },
    { id: 3, name: '复古港风', prompt: '复古胶片质感，暖色侧光，中长卷发', url: characterThumb('复古港风', '官方角色'), width: 640, height: 960, bytes: 156_672, sort: 30, enabled: false, createdAt: now - 6 * 24 * HOUR_MS },
  ];

  const plans: PlanRow[] = [
    { id: 1, name: '1 小时体验版', priceCents: 990, baseMs: 1 * HOUR_MS, bonusMs: 0, creditsMs: 1 * HOUR_MS, level: 1, durationDays: 1, sort: 10, enabled: true, createdAt: now - 30 * 24 * HOUR_MS },
    { id: 2, name: '10 小时畅享版', priceCents: 8900, baseMs: 10 * HOUR_MS, bonusMs: 1 * HOUR_MS, creditsMs: 11 * HOUR_MS, level: 2, durationDays: 30, sort: 20, enabled: true, createdAt: now - 30 * 24 * HOUR_MS },
    { id: 3, name: '30 小时超值版', priceCents: 23900, baseMs: 30 * HOUR_MS, bonusMs: 3 * HOUR_MS, creditsMs: 33 * HOUR_MS, level: 3, durationDays: 60, sort: 30, enabled: true, createdAt: now - 30 * 24 * HOUR_MS },
  ];

  const orders: AdminOrderRow[] = [
    { id: 1, orderNo: 'AV20261217101500A1B2C3D4', accountId: 1, accountName: '直播间一号', planId: 3, planName: '30 小时超值版', amountCents: 23900, creditsMs: 33 * HOUR_MS, status: 'paid', createdAt: now - 2 * HOUR_MS, paidAt: now - HOUR_MS, paidBy: 'owner', note: '微信收款已核对', cancelledAt: null },
    { id: 2, orderNo: 'AV20261217113000E5F6A7B8', accountId: 3, accountName: '周末体验号', planId: 1, planName: '1 小时体验版', amountCents: 990, creditsMs: 1 * HOUR_MS, status: 'pending', createdAt: now - 20 * MIN_MS, paidAt: null, paidBy: null, note: '', cancelledAt: null },
  ];

  const codes: RedeemCodeRow[] = [
    { id: 1, amountMs: 1 * HOUR_MS, status: 'unused', batch: 'MOCK', note: '活动赠送', createdAt: now - 5 * HOUR_MS, redeemedBy: null, redeemedByName: null, redeemedAt: null, voidedAt: null },
    { id: 2, amountMs: 10 * HOUR_MS, status: 'redeemed', batch: 'MOCK', note: '活动赠送', createdAt: now - 8 * HOUR_MS, redeemedBy: 1, redeemedByName: '直播间一号', redeemedAt: now - 7 * HOUR_MS, voidedAt: null },
    { id: 3, amountMs: 30 * MIN_MS, status: 'void', batch: 'OLD', note: '', createdAt: now - 2 * 24 * HOUR_MS, redeemedBy: null, redeemedByName: null, redeemedAt: null, voidedAt: now - 24 * HOUR_MS },
  ];

  async function call(route: string, params?: CallParams, body?: unknown): Promise<unknown> {
    switch (route) {
      case 'GET /characters':
        return [...characters].sort((a, b) => a.sort - b.sort || a.id - b.id).map((c) => ({ ...c }));

      case 'POST /characters': {
        let name: string;
        let prompt: string;
        let url: string;
        let width = 0;
        let height = 0;
        let bytes = 0;
        let sort = characters.length * 10 + 10;
        let enabled = true;
        if (body instanceof Blob) {
          name = String(params?.name ?? '').trim();
          prompt = String(params?.prompt ?? '').trim();
          if (!name) throw new AdminApiError(400, 'BAD_CHARACTER_NAME', '请填写角色名称');
          url = characterThumb(name.slice(0, 10), '官方角色');
          width = 768;
          height = 1024;
          bytes = body.size;
          if (params?.sort !== undefined && params?.sort !== '') {
            const n = Number(params.sort);
            if (!Number.isInteger(n)) throw new AdminApiError(400, 'BAD_SORT', '排序必须是整数');
            sort = n;
          }
        } else {
          const req = (body ?? {}) as CreateCharacterRequest;
          name = (req.name ?? '').trim();
          prompt = (req.prompt ?? '').trim();
          if (!name) throw new AdminApiError(400, 'BAD_CHARACTER_NAME', '请填写角色名称');
          if (!req.url || !/^https:\/\//.test(req.url)) throw new AdminApiError(400, 'BAD_CHARACTER_URL', '角色图片需要使用 https 链接');
          url = req.url;
          width = req.width ?? 0;
          height = req.height ?? 0;
          bytes = req.bytes ?? 0;
          sort = req.sort ?? sort;
          enabled = req.enabled ?? true;
        }
        const created: CatalogCharacter = {
          id: nextCharacterId++, name, prompt, url, width, height, bytes, sort, enabled, createdAt: Date.now(),
        };
        characters.push(created);
        pushAudit('character.create', name, { width, height, bytes });
        return created;
      }

      case 'PATCH /characters/:id': {
        const id = Number(params?.id);
        const idx = characters.findIndex((c) => c.id === id);
        if (idx < 0) throw new AdminApiError(404, 'NOT_FOUND', '角色不存在');
        const req = (body ?? {}) as UpdateCharacterRequest;
        const cur = characters[idx]!;
        const updated: CatalogCharacter = {
          ...cur,
          name: req.name !== undefined ? req.name.trim() : cur.name,
          prompt: req.prompt !== undefined ? req.prompt.trim() : cur.prompt,
          url: req.url ?? cur.url,
          width: req.width ?? cur.width,
          height: req.height ?? cur.height,
          bytes: req.bytes ?? cur.bytes,
          sort: req.sort ?? cur.sort,
          enabled: req.enabled ?? cur.enabled,
        };
        characters[idx] = updated;
        pushAudit('character.update', updated.name, { enabled: updated.enabled });
        return updated;
      }

      case 'DELETE /characters/:id': {
        const id = Number(params?.id);
        const idx = characters.findIndex((c) => c.id === id);
        if (idx < 0) throw new AdminApiError(404, 'NOT_FOUND', '角色不存在');
        const [removed] = characters.splice(idx, 1);
        pushAudit('character.delete', removed!.name);
        return { ok: true };
      }

      case 'GET /plans':
        return [...plans].sort((a, b) => a.sort - b.sort || a.id - b.id).map((p) => ({ ...p }));

      case 'POST /plans': {
        const req = body as CreatePlanRequest;
        const name = (req.name ?? '').trim();
        if (!name) throw new AdminApiError(400, 'BAD_PLAN_NAME', '请填写套餐名称');
        if (!Number.isInteger(req.priceCents) || req.priceCents < 0) throw new AdminApiError(400, 'BAD_PRICE', '价格需要是非负整数分');
        if (!Number.isInteger(req.baseMs) || req.baseMs < 0) throw new AdminApiError(400, 'BAD_DURATION', '基础时长不正确');
        const bonusMs = req.bonusMs ?? 0;
        if (!Number.isInteger(bonusMs) || bonusMs < 0 || req.baseMs + bonusMs <= 0) throw new AdminApiError(400, 'BAD_DURATION', '套餐总时长需要大于 0');
        const created: PlanRow = {
          id: nextPlanId++,
          name,
          priceCents: req.priceCents,
          baseMs: req.baseMs,
          bonusMs,
          creditsMs: req.baseMs + bonusMs,
          level: req.level ?? 0,
          durationDays: req.durationDays ?? 0,
          sort: req.sort ?? plans.length * 10 + 10,
          enabled: req.enabled ?? true,
          createdAt: Date.now(),
        };
        plans.push(created);
        pushAudit('plan.create', name, { priceCents: created.priceCents, baseMs: created.baseMs, bonusMs });
        return created;
      }

      case 'PATCH /plans/:id': {
        const id = Number(params?.id);
        const idx = plans.findIndex((p) => p.id === id);
        if (idx < 0) throw new AdminApiError(404, 'NOT_FOUND', '套餐不存在');
        const req = (body ?? {}) as UpdatePlanRequest;
        const cur = plans[idx]!;
        const baseMs = req.baseMs ?? cur.baseMs;
        const bonusMs = req.bonusMs ?? cur.bonusMs;
        if (baseMs + bonusMs <= 0) throw new AdminApiError(400, 'BAD_DURATION', '套餐总时长需要大于 0');
        const updated: PlanRow = {
          ...cur,
          name: req.name !== undefined ? req.name.trim() : cur.name,
          priceCents: req.priceCents ?? cur.priceCents,
          baseMs,
          bonusMs,
          creditsMs: baseMs + bonusMs,
          level: req.level ?? cur.level,
          durationDays: req.durationDays ?? cur.durationDays,
          sort: req.sort ?? cur.sort,
          enabled: req.enabled ?? cur.enabled,
        };
        plans[idx] = updated;
        pushAudit('plan.update', updated.name, { enabled: updated.enabled });
        return updated;
      }

      case 'DELETE /plans/:id': {
        const id = Number(params?.id);
        const idx = plans.findIndex((p) => p.id === id);
        if (idx < 0) throw new AdminApiError(404, 'NOT_FOUND', '套餐不存在');
        const [removed] = plans.splice(idx, 1);
        pushAudit('plan.delete', removed!.name);
        return { ok: true };
      }

      case 'GET /orders': {
        const status = params?.status ? String(params.status) : '';
        const limit = Math.min(500, Math.max(1, Number(params?.limit ?? 200)));
        return orders.filter((o) => !status || o.status === status).slice(0, limit).map((o) => ({ ...o }));
      }

      case 'POST /orders/:orderNo/confirm': {
        const orderNo = String(params?.orderNo ?? '');
        const idx = orders.findIndex((o) => o.orderNo === orderNo);
        if (idx < 0) throw new AdminApiError(404, 'NO_SUCH_ORDER', '找不到这个订单');
        const cur = orders[idx]!;
        if (cur.status === 'paid') throw new AdminApiError(409, 'ORDER_PAID', '订单已确认收款');
        if (cur.status === 'cancelled') throw new AdminApiError(409, 'ORDER_CANCELLED', '订单已取消');
        const req = (body ?? {}) as ConfirmOrderRequest;
        const updated: AdminOrderRow = {
          ...cur,
          status: 'paid',
          paidAt: Date.now(),
          paidBy: options.adminName(),
          note: req.note !== undefined ? req.note.trim() : cur.note,
        };
        orders[idx] = updated;
        options.creditAccount(cur.accountId, cur.creditsMs);
        pushAudit('order.confirm', orderNo, { accountId: cur.accountId, amountCents: cur.amountCents, creditsMs: cur.creditsMs });
        return updated;
      }

      case 'GET /codes': {
        const status = params?.status ? String(params.status) : '';
        const batch = params?.batch ? String(params.batch) : '';
        const limit = Math.min(500, Math.max(1, Number(params?.limit ?? 500)));
        return codes
          .filter((c) => (!status || c.status === status) && (!batch || c.batch === batch))
          .slice(0, limit)
          .map((c) => ({ ...c }));
      }

      case 'POST /codes': {
        const req = (body ?? {}) as CreateCodesRequest;
        const sources = [req.amount_ms, req.minutes, req.hours].filter((v) => v !== undefined).length;
        if (sources !== 1) throw new AdminApiError(400, 'BAD_AMOUNT', '时长参数需要且只能填一个：amount_ms、minutes 或 hours');
        let amountMs: number;
        if (req.amount_ms !== undefined) amountMs = req.amount_ms;
        else if (req.minutes !== undefined) amountMs = Math.round(req.minutes * 60_000);
        else amountMs = Math.round((req.hours ?? 0) * HOUR_MS);
        if (!Number.isFinite(amountMs) || amountMs <= 0) throw new AdminApiError(400, 'BAD_AMOUNT', '时长需要大于 0');
        const count = req.count ?? 1;
        if (!Number.isInteger(count) || count < 1 || count > 500) throw new AdminApiError(400, 'BAD_COUNT', '数量需要是 1 到 500 的整数');
        const batch = (req.batch ?? '').trim() || `BMOCK${Date.now()}`;
        const note = (req.note ?? '').trim();
        const nowMs = Date.now();
        const plaintexts: string[] = [];
        const createdItems: (RedeemCodeRow & { code: string })[] = [];
        for (let i = 0; i < count; i += 1) {
          const code = `avrc_mock_${String(++codeSeq).padStart(4, '0')}_${Math.abs((codeSeq * 2654435761) >>> 0).toString(36)}`;
          const row: RedeemCodeRow = {
            id: nextCodeId++, amountMs, status: 'unused', batch, note, createdAt: nowMs,
            redeemedBy: null, redeemedByName: null, redeemedAt: null, voidedAt: null,
          };
          codes.unshift(row);
          plaintexts.push(code);
          createdItems.push({ ...row, code });
        }
        pushAudit('code.create', batch, { count, amountMs, note });
        return { batch, amountMs, count, codes: plaintexts, items: createdItems };
      }

      case 'POST /codes/void': {
        const id = Number((body as { id?: number } | undefined)?.id);
        const idx = codes.findIndex((c) => c.id === id);
        if (idx < 0) throw new AdminApiError(404, 'NO_SUCH_CODE', '找不到这张卡密');
        const cur = codes[idx]!;
        if (cur.status === 'redeemed') throw new AdminApiError(409, 'CODE_REDEEMED', '卡密已被使用，无法作废');
        if (cur.status === 'void') throw new AdminApiError(409, 'CODE_VOID', '卡密已经作废');
        const updated: RedeemCodeRow = { ...cur, status: 'void', voidedAt: Date.now() };
        codes[idx] = updated;
        pushAudit('code.void', String(id), { batch: cur.batch, amountMs: cur.amountMs });
        return updated;
      }

      default:
        throw new Error(`unknown commerce mock route: ${route}`);
    }
  }

  return { call };
}
