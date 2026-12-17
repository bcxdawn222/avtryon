import { ref, shallowRef } from 'vue';
import { api as appApi, messageOf, type Api, type Character, type Garment, type GarmentKind, type Me } from './api';
import { characterLook, garmentLook, type Look } from './look';
import { tryon as appTryon, type Tryon } from './tryon';

// What the left column lists and the right column starts: the account, the garments, the person's own confirmed
// pictures, and the chosen look. Choosing while a session runs switches it (tryon.change).

export const mineLook = (c: Character): Look => characterLook(c, `我上传的 #${c.id}`);

type LibraryDeps = {
  readonly api: Pick<Api, 'signedIn' | 'login' | 'signOut' | 'me' | 'garments' | 'characters' | 'updateGarment' | 'removeGarment' | 'removeCharacter'>;
  readonly tryon: Pick<Tryon, 'status' | 'change' | 'stop'>;
};

export function createLibrary({ api, tryon }: LibraryDeps) {
  const me = ref<Me | null>(null);
  const garments = shallowRef<Garment[]>([]);
  const characters = shallowRef<Character[]>([]);
  const chosen = shallowRef<Look | null>(null);
  const problem = ref('');

  function keepChoice(): void {
    const all = [...garments.value.map(garmentLook), ...characters.value.map(mineLook)];
    const match = chosen.value ? all.find((l) => l.key === chosen.value?.key) : undefined;
    chosen.value = match ?? all[0] ?? null;
  }

  async function refresh(): Promise<void> {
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

  async function signIn(code: string): Promise<void> {
    problem.value = '';
    try {
      await api.login(code);
      await refresh();
    } catch (error) {
      problem.value = messageOf(error);
    }
  }

  function signOut(): void {
    tryon.stop();
    api.signOut();
    me.value = null;
    garments.value = [];
    characters.value = [];
    chosen.value = null;
  }

  async function choose(look: Look): Promise<void> {
    chosen.value = look;
    await tryon.change(look);
  }

  function added(c: Character): void {
    characters.value = [c, ...characters.value];
    chosen.value = mineLook(c);
  }

  async function remove(c: Character): Promise<void> {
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

  async function addedGarment(g: Garment): Promise<void> {
    chosen.value = garmentLook(g);
    await refresh();
  }

  async function updateGarment(g: Garment, patch: { readonly name?: string; readonly kind?: GarmentKind }): Promise<boolean> {
    problem.value = '';
    try {
      await api.updateGarment(g.id, patch);
      await refresh();
      return true;
    } catch (error) {
      problem.value = messageOf(error);
      return false;
    }
  }

  async function removeGarment(g: Garment): Promise<void> {
    problem.value = '';
    const s = tryon.status.value;
    if ((s.kind === 'on' || s.kind === 'starting') && s.look.key === garmentLook(g).key) tryon.stop();
    try {
      await api.removeGarment(g.id);
      await refresh();
    } catch (error) {
      problem.value = messageOf(error);
    }
  }

  return { me, garments, characters, chosen, problem, refresh, signIn, signOut, choose, added, remove, addedGarment, updateGarment, removeGarment };
}

const library = createLibrary({ api: appApi, tryon: appTryon });

export const {
  me, garments, characters, chosen, problem, refresh, signIn, signOut, choose, added, remove, addedGarment, updateGarment, removeGarment,
} = library;
