import { ref, shallowRef } from 'vue';
import { api, messageOf, type Character, type Garment, type Me } from './api';
import { characterLook, garmentLook, type Look } from './look';
import { tryon } from './tryon';

// What the left column lists and the right column starts: the account, the garments, the person's own confirmed
// pictures, and the chosen look. Choosing while a session runs switches it (tryon.change).

export const me = ref<Me | null>(null);
export const garments = shallowRef<Garment[]>([]);
export const characters = shallowRef<Character[]>([]);
export const chosen = shallowRef<Look | null>(null);
export const problem = ref('');

export const mineLook = (c: Character): Look => characterLook(c, `我上传的 #${c.id}`);

function keepChoice(): void {
  const all = [...garments.value.map(garmentLook), ...characters.value.map(mineLook)];
  if (!all.some((l) => l.key === chosen.value?.key)) chosen.value = all[0] ?? null;
}

export async function refresh(): Promise<void> {
  if (!api.signedIn.value) return;
  problem.value = '';
  try {
    const [account, list, mine] = await Promise.all([api.me(), api.garments(), api.characters()]);
    me.value = account;
    garments.value = list;
    characters.value = mine;
    keepChoice();
  } catch (error) {
    problem.value = messageOf(error);
  }
}

export async function signIn(code: string): Promise<void> {
  problem.value = '';
  try {
    await api.login(code);
    await refresh();
  } catch (error) {
    problem.value = messageOf(error);
  }
}

export function signOut(): void {
  tryon.stop();
  api.signOut();
  me.value = null;
  garments.value = [];
  characters.value = [];
  chosen.value = null;
}

export async function choose(look: Look): Promise<void> {
  chosen.value = look;
  await tryon.change(look);
}

export function added(c: Character): void {
  characters.value = [c, ...characters.value];
  chosen.value = mineLook(c);
}

export async function remove(c: Character): Promise<void> {
  problem.value = '';
  try {
    await api.removeCharacter(c.id);
    const s = tryon.status.value;
    if ((s.kind === 'on' || s.kind === 'starting') && s.look.key === mineLook(c).key) tryon.stop();
    characters.value = characters.value.filter((x) => x.id !== c.id);
    keepChoice();
  } catch (error) {
    problem.value = messageOf(error);
  }
}
