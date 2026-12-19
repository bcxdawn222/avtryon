import { describe, expect, it, vi } from 'vitest';
import { computed, ref, shallowRef } from 'vue';
import type { Garment, GarmentKind } from './api';
import { createLibrary } from './library';
import { garmentLook } from './look';
import type { TryonStatus } from './tryon';

function setup(initial: Garment[]) {
  const signedIn = ref(true);
  let serverGarments = [...initial];
  const order: string[] = [];
  const status = shallowRef<TryonStatus>({ kind: 'off' });

  const stop = vi.fn(() => {
    order.push('stop');
    status.value = { kind: 'off' };
  });

  const api = {
    signedIn: computed(() => signedIn.value),
    login: vi.fn(async () => {}),
    signOut: vi.fn(async () => { signedIn.value = false; }),
    me: vi.fn(async () => ({ name: 'owner', balanceMs: 600_000 })),
    garments: vi.fn(async () => {
      order.push('refresh');
      return [...serverGarments];
    }),
    characters: vi.fn(async () => []),
    catalogCharacters: vi.fn(async () => []),
    updateGarment: vi.fn(async (id: string, patch: { readonly name?: string; readonly kind?: GarmentKind }) => {
      order.push('update');
      serverGarments = serverGarments.map((g) => (g.id === id ? { ...g, ...patch } : g));
      return serverGarments.find((g) => g.id === id)!;
    }),
    removeGarment: vi.fn(async (id: string) => {
      order.push('delete');
      serverGarments = serverGarments.filter((g) => g.id !== id);
      return { ok: true as const };
    }),
    removeCharacter: vi.fn(async () => ({ ok: true as const })),
  };

  const tryon = {
    status: computed(() => status.value),
    change: vi.fn(async () => {}),
    stop,
  };

  const lib = createLibrary({ api, tryon });
  return { lib, api, status, stop, order, setServerGarments: (next: Garment[]) => { serverGarments = next; } };
}

const G1: Garment = { id: 'g1', name: '外套', url: 'https://cdn.example/g1.jpg' };
const M1: Garment = { id: 'm1', name: '白衬衫', url: 'https://cos.test/m1.png', kind: 'top', mine: true };

describe('library garment actions', () => {
  it('keeps the active look on upload until the user explicitly switches it', async () => {
    const { lib, status, setServerGarments } = setup([G1]);
    await lib.refresh();
    status.value = { kind: 'on', look: garmentLook(G1), fresh: true };
    const photo = { id: 2, url: 'https://cos.test/test.png', createdAt: 1 };
    lib.added(photo);
    expect(lib.chosen.value?.key).toBe('g:g1');
    expect(lib.characters.value).toEqual([photo]);
    status.value = { kind: 'starting', look: garmentLook(G1) };
    setServerGarments([G1, M1]);
    await lib.addedGarment(M1);
    expect(lib.chosen.value?.key).toBe('g:g1');
    status.value = { kind: 'off' };
    lib.added({ ...photo, id: 3 });
    expect(lib.chosen.value?.key).toBe('c:3');
  });

  it('refreshes after upload, rename, and delete, and keeps chosen in sync', async () => {
    const { lib, setServerGarments } = setup([G1]);
    await lib.refresh();
    expect(lib.garments.value).toEqual([G1]);
    expect(lib.chosen.value?.key).toBe('g:g1');

    setServerGarments([G1, M1]);
    await lib.addedGarment(M1);
    expect(lib.garments.value).toEqual([G1, M1]);
    expect(lib.chosen.value?.key).toBe('g:m1');

    expect(await lib.updateGarment(M1, { name: '米白衬衫', kind: 'dress' })).toBe(true);
    expect(lib.garments.value[1]?.name).toBe('米白衬衫');
    expect(lib.chosen.value).toEqual(garmentLook({ ...M1, name: '米白衬衫', kind: 'dress' }));

    await lib.removeGarment(M1);
    expect(lib.garments.value).toEqual([G1]);
    expect(lib.chosen.value?.key).toBe('g:g1');
  });

  it('stops try-on before deleting when the deleted garment is currently active', async () => {
    const { lib, status, stop, order } = setup([G1, M1]);
    await lib.refresh();
    status.value = { kind: 'on', look: garmentLook(M1), fresh: true };
    order.length = 0;

    await lib.removeGarment(M1);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['stop', 'delete', 'refresh']);
  });

  it('stops try-on when the deleted garment is starting, and leaves try-on running for other garments', async () => {
    const { lib, status, stop } = setup([G1, M1]);
    await lib.refresh();
    status.value = { kind: 'on', look: garmentLook(G1), fresh: true };

    await lib.removeGarment(M1);
    expect(stop).toHaveBeenCalledTimes(0);

    const m2: Garment = { id: 'm2', name: '连衣裙', url: 'https://cos.test/m2.png', kind: 'dress', mine: true };
    status.value = { kind: 'starting', look: garmentLook(m2) };
    await lib.removeGarment(m2);
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
