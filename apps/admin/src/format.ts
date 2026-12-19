import type {
  AuditAction, GarmentKind, OrderStatus, RedeemCodeStatus, SessionRow,
} from '../../../services/api/src/admin/contract';

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** Local timezone down to the minute: YYYY-MM-DD HH:mm. */
export function formatTime(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—';
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** Duration formatted as "x 小时 y 分". Negative or invalid values clamp to 0. */
export function formatDuration(ms: number): string {
  const safe = Number.isFinite(ms) && ms > 0 ? ms : 0;
  const totalMinutes = Math.floor(safe / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours} 小时 ${minutes} 分`;
}

/** Hours estimate formatted as "x 小时 y 分", or "—" when unavailable. */
export function formatHours(hours: number | null | undefined): string {
  if (hours === null || hours === undefined || !Number.isFinite(hours)) return '—';
  return formatDuration(Math.round(Math.max(0, hours) * 3_600_000));
}

export function formatNumber(n: number | null | undefined, digits = 0): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return n.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export const GARMENT_KIND_LABELS: Record<GarmentKind, string> = {
  top: '上衣',
  bottom: '下装',
  dress: '连衣裙',
};

export function garmentKindLabel(kind: GarmentKind): string {
  return GARMENT_KIND_LABELS[kind];
}

export const AUDIT_ACTION_LABELS: Record<AuditAction, string> = {
  'admin.setup': '初始化管理员',
  'admin.login': '管理员登录',
  'admin.login_failed': '登录失败',
  'admin.logout': '退出登录',
  'admin.password': '修改密码',
  'admin.password_failed': '修改密码失败',
  'account.create': '新建账号',
  'account.adjust': '调整时长',
  'account.update': '更新账号',
  'account.reset_invite': '重置邀请码',
  'session.revoke': '强制停止会话',
  'garment.create': '上传公共衣服',
  'garment.update': '编辑公共衣服',
  'garment.delete': '删除公共衣服',
  'character.create': '新增官方角色',
  'character.update': '编辑官方角色',
  'character.delete': '删除官方角色',
  'plan.create': '新增套餐',
  'plan.update': '编辑套餐',
  'plan.delete': '删除套餐',
  'order.confirm': '确认订单收款',
  'code.create': '生成卡密',
  'code.void': '作废卡密',
  'upload.remove': '删除用户上传',
};

export function auditActionLabel(action: AuditAction): string {
  return AUDIT_ACTION_LABELS[action] ?? action;
}

export function sessionStateLabel(s: Pick<SessionRow, 'state' | 'revoked'>): string {
  if (s.revoked) return s.state === 'closed' ? '已强制停止' : '停止中';
  if (s.state === 'open') return '进行中';
  if (s.state === 'claimed') return '已领票';
  return '已结束';
}

export function formatAuditDetail(detail: Readonly<Record<string, string | number | boolean | null>>): string {
  const parts = Object.entries(detail)
    .filter(([, v]) => v !== null && v !== '')
    .map(([k, v]) => `${k}: ${String(v)}`);
  return parts.length > 0 ? parts.join('，') : '—';
}

/** CNY cents to "¥12.34". */
export function formatPrice(cents: number): string {
  if (!Number.isFinite(cents)) return '—';
  return `¥${(cents / 100).toFixed(2)}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  pending: '待管理员确认',
  paid: '已确认收款',
  cancelled: '已取消',
};

export const CODE_STATUS_LABELS: Record<RedeemCodeStatus, string> = {
  unused: '未使用',
  redeemed: '已兑换',
  void: '已作废',
};
