import { createApp, nextTick, type Component } from 'vue';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setCallHandler, setMe } from './api';
import { createMockServer } from './mock';
import CharactersPage from './pages/CharactersPage.vue';
import CommercePage from './pages/CommercePage.vue';
import { navigate } from './router';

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

function setInput(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function buttonByText(root: HTMLElement | Element, text: string): HTMLButtonElement {
  const btn = Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.trim() === text);
  if (!btn) throw new Error(`Button not found: ${text}`);
  return btn;
}

describe('commerce admin pages', () => {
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

  it('CharactersPage uploads, edits, disables and deletes official characters', async () => {
    const view = mountComponent(CharactersPage);
    cleanups.push(view.unmount);
    await flush();

    expect(view.container.querySelectorAll('.character-card').length).toBe(3);
    expect(view.container.textContent).toContain('都市女主');

    // Upload with a fake file input.
    buttonByText(view.container, '上传角色').click();
    await flush();
    const dialog = view.container.querySelector('[role="dialog"]') as HTMLElement;
    const fileInput = dialog.querySelector('#ch-file') as HTMLInputElement;
    const file = new File(['fake png bytes'], '新角色.png', { type: 'image/png' });
    Object.defineProperty(fileInput, 'files', { value: [file], configurable: true });
    fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    setInput(dialog.querySelector('#ch-prompt') as HTMLTextAreaElement, '棚拍光线');
    dialog.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();
    expect(view.container.querySelectorAll('.character-card').length).toBe(4);
    expect(view.container.textContent).toContain('新角色');

    // Edit the first card.
    buttonByText(view.container, '编辑').click();
    await flush();
    const editDialog = view.container.querySelector('[role="dialog"]') as HTMLElement;
    setInput(editDialog.querySelector('#ech-name') as HTMLInputElement, '新名字');
    setInput(editDialog.querySelector('#ech-prompt') as HTMLTextAreaElement, '新提示词');
    editDialog.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();
    expect(view.container.textContent).toContain('新名字');

    // Disable with confirmation.
    buttonByText(view.container, '停用').click();
    await flush();
    let confirm = view.container.querySelector('[role="dialog"]') as HTMLElement;
    expect(confirm.textContent).toContain('确认停用官方角色');
    buttonByText(confirm, '确认停用').click();
    await flush();
    expect(view.container.textContent).toContain('已停用');

    // Delete with confirmation.
    const before = view.container.querySelectorAll('.character-card').length;
    buttonByText(view.container, '删除').click();
    await flush();
    confirm = view.container.querySelector('[role="dialog"]') as HTMLElement;
    expect(confirm.textContent).toContain('确认删除官方角色');
    buttonByText(confirm, '确认删除').click();
    await flush();
    expect(view.container.querySelectorAll('.character-card').length).toBe(before - 1);
  });

  it('CommercePage manages plans, confirms a pending order, and generates, shows once and voids redeem codes', async () => {
    const view = mountComponent(CommercePage);
    cleanups.push(view.unmount);
    await flush();

    // Plans tab is the default.
    expect(view.container.textContent).toContain('10 小时畅享版');
    expect(view.container.querySelectorAll('tbody tr').length).toBe(3);
    buttonByText(view.container, '新增套餐').click();
    await flush();
    let dialog = view.container.querySelector('[role="dialog"]') as HTMLElement;
    setInput(dialog.querySelector('#plan-name') as HTMLInputElement, '测试套餐');
    setInput(dialog.querySelector('#plan-price') as HTMLInputElement, '1990');
    setInput(dialog.querySelector('#plan-base') as HTMLInputElement, '2');
    dialog.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();
    expect(view.container.textContent).toContain('测试套餐');
    expect(view.container.querySelectorAll('tbody tr').length).toBe(4);

    // Orders tab: pending is shown as "待管理员确认"; confirming credits the account.
    buttonByText(view.container, '订单').click();
    await flush();
    const pendingRow = () => Array.from(view.container.querySelectorAll('tbody tr')).find((r) => r.textContent?.includes('AV20261217113000E5F6A7B8')) as HTMLElement;
    expect(pendingRow().textContent).toContain('待管理员确认');
    buttonByText(pendingRow(), '确认收款').click();
    await flush();
    dialog = view.container.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog.textContent).toContain('确认订单收款');
    setInput(dialog.querySelector('#order-note') as HTMLInputElement, '收款已核对');
    dialog.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();
    expect(pendingRow().textContent).toContain('已确认收款');
    expect(pendingRow().textContent).toContain('收款已核对');

    // Codes tab: generate shows plaintext once; void unused with confirmation.
    buttonByText(view.container, '卡密').click();
    await flush();
    expect(view.container.querySelectorAll('tbody tr').length).toBe(3);
    buttonByText(view.container, '生成卡密').click();
    await flush();
    dialog = view.container.querySelector('[role="dialog"]') as HTMLElement;
    setInput(dialog.querySelector('#gen-count') as HTMLInputElement, '2');
    dialog.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();
    const resultDialog = Array.from(view.container.querySelectorAll('[role="dialog"]')).find((d) => d.textContent?.includes('已生成 2 张卡密')) as HTMLElement;
    expect(resultDialog).toBeTruthy();
    const area = resultDialog.querySelector('[data-testid="generated-codes"]') as HTMLTextAreaElement;
    expect(area.value.split('\n').length).toBe(2);
    expect(resultDialog.textContent).toContain('只显示这一次');
    buttonByText(resultDialog, '我已保存，关闭').click();
    await flush();
    expect(view.container.querySelector('[data-testid="generated-codes"]')).toBeNull();
    expect(view.container.querySelectorAll('tbody tr').length).toBe(5);

    buttonByText(view.container, '作废').click();
    await flush();
    const voidDialog = view.container.querySelector('[role="dialog"]') as HTMLElement;
    expect(voidDialog.textContent).toContain('确认作废卡密');
    buttonByText(voidDialog, '确认作废').click();
    await flush();
    expect(view.container.querySelectorAll('tbody tr').length).toBe(5);
  });
});
