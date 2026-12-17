import { createApp, nextTick, type Component } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { me, setCallHandler, setMe } from './api';
import { createMockServer } from './mock';
import AccountsPage from './pages/AccountsPage.vue';
import GarmentsPage from './pages/GarmentsPage.vue';
import SessionsPage from './pages/SessionsPage.vue';
import SetupPage from './pages/SetupPage.vue';
import UploadsPage from './pages/UploadsPage.vue';
import { navigate, route } from './router';

vi.mock('qrcode', () => ({
  default: {
    toDataURL: vi.fn(async () => 'data:image/png;base64,stub'),
  },
}));

async function flush(): Promise<void> {
  await new Promise((r) => setTimeout(r, 0));
  await nextTick();
  await new Promise((r) => setTimeout(r, 0));
  await nextTick();
}

function mountComponent(component: Component, props?: Record<string, unknown>) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const app = createApp(component, props);
  app.mount(container);
  return {
    container,
    unmount() {
      app.unmount();
      container.remove();
    },
  };
}

function setInput(el: HTMLInputElement, value: string): void {
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function buttonByText(root: HTMLElement, text: string): HTMLButtonElement {
  const btn = Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.trim() === text);
  if (!btn) throw new Error(`Button not found: ${text}`);
  return btn;
}

describe('admin pages', () => {
  let cleanups: (() => void)[] = [];

  beforeEach(() => {
    cleanups = [];
    const mock = createMockServer();
    setCallHandler(mock.call);
    setMe({ name: 'owner', lastLoginAt: null });
    navigate('/overview');
  });

  afterEach(() => {
    for (const fn of cleanups) fn();
    setCallHandler(null);
  });

  it('SetupPage validates password length, password match, and 6-digit TOTP before submitting', async () => {
    const view = mountComponent(SetupPage, { token: 'setup-tok-1' });
    cleanups.push(view.unmount);
    await flush();

    expect(view.container.textContent).toContain('JBSWY3DPEHPK3PXP');

    const pw = view.container.querySelector('#setup-password') as HTMLInputElement;
    const confirm = view.container.querySelector('#setup-confirm') as HTMLInputElement;
    const totp = view.container.querySelector('#setup-totp') as HTMLInputElement;
    const form = view.container.querySelector('form') as HTMLFormElement;

    // Too short
    setInput(pw, 'short123');
    setInput(confirm, 'short123');
    setInput(totp, '123456');
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain('密码至少需要 12 位');

    // Mismatch
    setInput(pw, 'valid-password-123');
    setInput(confirm, 'different-password-123');
    setInput(totp, '123456');
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain('两次输入的密码不一致');

    // Non-6-digit TOTP
    setInput(confirm, 'valid-password-123');
    setInput(totp, '1234a');
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain('6 位数字验证码');

    // Valid submit succeeds and navigates to overview
    setInput(totp, '654321');
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();
    expect(me.value?.name).toBe('owner');
    expect(route.value.name).toBe('overview');
  });

  it('AccountsPage shows the new invite code once and wipes it on close', async () => {
    const view = mountComponent(AccountsPage);
    cleanups.push(view.unmount);
    await flush();

    buttonByText(view.container, '新建账号').click();
    await flush();

    setInput(view.container.querySelector('#new-acc-name') as HTMLInputElement, '新主播号');
    setInput(view.container.querySelector('#new-acc-hours') as HTMLInputElement, '8');
    setInput(view.container.querySelector('#new-acc-note') as HTMLInputElement, '测试新号');
    view.container.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();

    const codeEl = view.container.querySelector('[data-testid="invite-code"]');
    expect(codeEl).not.toBeNull();
    const generatedCode = codeEl!.textContent!.trim();
    expect(generatedCode).toMatch(/^av_inv_/);
    expect(view.container.textContent).toContain('只显示这一次');
    expect(buttonByText(view.container, '复制')).toBeTruthy();

    // Closing the modal permanently removes the invite code from view
    buttonByText(view.container, '我已保存，关闭').click();
    await flush();
    expect(view.container.querySelector('[data-testid="invite-code"]')).toBeNull();
    expect(view.container.textContent).not.toContain(generatedCode);
    expect(view.container.textContent).toContain('新主播号');
  });

  it('SessionsPage requires confirmation before revoking a live session', async () => {
    const view = mountComponent(SessionsPage);
    cleanups.push(view.unmount);
    await flush();

    const initialLiveCount = view.container.querySelectorAll('button.btn-danger').length;
    expect(initialLiveCount).toBe(2);

    // Click revoke -> confirmation dialog appears; cancel does not revoke
    (view.container.querySelector('button.btn-danger') as HTMLButtonElement).click();
    await flush();
    expect(view.container.querySelector('[role="dialog"]')?.textContent).toContain('确认强制停止会话');
    buttonByText(view.container, '取消').click();
    await flush();
    expect(view.container.querySelectorAll('button.btn-danger').length).toBe(2);

    // Click revoke again -> confirm revokes the session
    (view.container.querySelector('button.btn-danger') as HTMLButtonElement).click();
    await flush();
    buttonByText(view.container, '确认强制停止').click();
    await flush();
    expect(view.container.querySelectorAll('button.btn-danger').length).toBe(1);
  });

  it('GarmentsPage and UploadsPage require confirmation before deleting items', async () => {
    const garmentsView = mountComponent(GarmentsPage);
    cleanups.push(garmentsView.unmount);
    await flush();

    const beforeGarments = garmentsView.container.querySelectorAll('.garment-card').length;
    expect(beforeGarments).toBe(4);
    buttonByText(garmentsView.container, '删除').click();
    await flush();
    expect(garmentsView.container.querySelector('[role="dialog"]')?.textContent).toContain('确认删除衣服');
    buttonByText(garmentsView.container, '取消').click();
    await flush();
    expect(garmentsView.container.querySelectorAll('.garment-card').length).toBe(4);

    buttonByText(garmentsView.container, '删除').click();
    await flush();
    buttonByText(garmentsView.container, '确认删除').click();
    await flush();
    expect(garmentsView.container.querySelectorAll('.garment-card').length).toBe(3);

    const uploadsView = mountComponent(UploadsPage);
    cleanups.push(uploadsView.unmount);
    await flush();

    const beforeUploads = uploadsView.container.querySelectorAll('.upload-card').length;
    expect(beforeUploads).toBe(4);
    buttonByText(uploadsView.container, '删除').click();
    await flush();
    expect(uploadsView.container.querySelector('[role="dialog"]')?.textContent).toContain('确认删除用户上传');
    buttonByText(uploadsView.container, '确认删除').click();
    await flush();
    expect(uploadsView.container.querySelectorAll('.upload-card').length).toBe(3);
  });
});
