import { ref, shallowRef, watch } from 'vue';
import { api as appApi, messageOf, type Api, type CatalogCharacter, type Character, type Garment, type GarmentKind, type LoginRequest, type Me } from './api';
import { characterLook, garmentLook, type Look } from './look';
import { catalogPrompt } from './prompt';
import { tryon as appTryon, type Tryon } from './tryon';

// What the left column lists and the right column starts: the account, the garments, the person's own confirmed
// pictures, and the chosen look. Choosing while a session runs switches it (tryon.change).

export const mineLook = (c: Character): Look => characterLook(c, `我上传的 #${c.id}`);
export const officialLook = (c: CatalogCharacter): Look => characterLook(c, c.name, catalogPrompt(c));

type LibraryDeps = {
  readonly api: Pick<Api, 'signedIn' | 'login' | 'signOut' | 'me' | 'garments' | 'characters' | 'catalogCharacters' | 'updateGarment' | 'removeGarment' | 'removeCharacter'> & {
    readonly closeStaleSessions?: () => Promise<{ closed: number }>;
  };
  readonly tryon: Pick<Tryon, 'status' | 'change' | 'stop'>;
};

export function createLibrary({ api, tryon }: LibraryDeps) {
  const me = ref<Me | null>(null);
  const garments = shallowRef<Garment[]>([]);
  const characters = shallowRef<Character[]>([]);
  const catalogCharacters = shallowRef<CatalogCharacter[]>([]);
  const chosen = shallowRef<Look | null>(null);
  const problem = ref('');
  let startupCleanup = false;

  function keepChoice(): void {
    const all = [...garments.value.map(garmentLook), ...characters.value.map(mineLook), ...catalogCharacters.value.map(officialLook)];
    const match = chosen.value ? all.find((l) => l.key === chosen.value?.key) : undefined;
    const firstOfficial = __API_BASE__ === '/avtryon/api' ? catalogCharacters.value[0] : undefined;
    chosen.value = match ?? (firstOfficial ? officialLook(firstOfficial) : all[0] ?? null);
  }

  async function refresh(): Promise<void> {
    if (!api.signedIn.value) return;
    problem.value = '';
    try {
      if (!startupCleanup) {
        startupCleanup = true;
        try { await api.closeStaleSessions?.(); } catch { /* older service or offline: normal refresh reports it */ }
      }
      const [account, list, mine, catalog] = await Promise.all([api.me(), api.garments(), api.characters(), api.catalogCharacters()]);
      me.value = account;
      garments.value = list;
      characters.value = mine;
      catalogCharacters.value = catalog;
      keepChoice();
    } catch (error) {
      problem.value = messageOf(error);
    }
  }

  async function signIn(request: LoginRequest, remember: boolean): Promise<void> {
    problem.value = '';
    await api.login(request, remember);
    await refresh();
  }

  async function signOut(): Promise<void> {
    tryon.stop('automatic');
    try {
      await api.signOut();
    } catch (error) {
      problem.value = `未能确认退出，请重试。${messageOf(error)}`;
    }
  }

  watch(api.signedIn, (active) => {
    if (active) return;
    startupCleanup = false;
    tryon.stop('automatic');
    me.value = null;
    garments.value = [];
    characters.value = [];
    catalogCharacters.value = [];
    chosen.value = null;
  }, { flush: 'sync' });

  async function choose(look: Look): Promise<void> {
    chosen.value = look;
    await tryon.change(look);
  }

  // Uploading alone must not switch a paid session. Leave the check mark on the look still being shown.
  function selectUpload(look: Look): void {
    const active = tryon.status.value.kind;
    if (active !== 'starting' && active !== 'on') chosen.value = look;
  }

  function added(c: Character): void {
    characters.value = [c, ...characters.value];
    selectUpload(mineLook(c));
  }

  async function remove(c: Character): Promise<void> {
    problem.value = '';
    try {
      await api.removeCharacter(c.id);
      const s = tryon.status.value;
      if ((s.kind === 'on' || s.kind === 'starting') && s.look.key === mineLook(c).key) tryon.stop('automatic');
      characters.value = characters.value.filter((x) => x.id !== c.id);
      keepChoice();
    } catch (error) {
      problem.value = messageOf(error);
    }
  }

  async function addedGarment(g: Garment): Promise<void> {
    selectUpload(garmentLook(g));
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
    if ((s.kind === 'on' || s.kind === 'starting') && s.look.key === garmentLook(g).key) tryon.stop('automatic');
    try {
      await api.removeGarment(g.id);
      await refresh();
    } catch (error) {
      problem.value = messageOf(error);
    }
  }

  return { me, garments, characters, catalogCharacters, chosen, problem, refresh, signIn, signOut, choose, added, remove, addedGarment, updateGarment, removeGarment };
}

const library = createLibrary({ api: appApi, tryon: appTryon });

export const {
  me, garments, characters, catalogCharacters, chosen, problem, refresh, signIn, signOut, choose, added, remove, addedGarment, updateGarment, removeGarment,
} = library;
