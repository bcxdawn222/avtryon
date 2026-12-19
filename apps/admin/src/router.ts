import { ref } from 'vue';

export type AdminPageName =
  | 'setup'
  | 'login'
  | 'overview'
  | 'accounts'
  | 'sessions'
  | 'garments'
  | 'characters'
  | 'commerce'
  | 'uploads'
  | 'audit'
  | 'settings';

export type Route =
  | { readonly name: 'setup'; readonly token: string }
  | { readonly name: Exclude<AdminPageName, 'setup'> };

const SIMPLE_ROUTES: ReadonlySet<Exclude<AdminPageName, 'setup'>> = new Set([
  'login',
  'overview',
  'accounts',
  'sessions',
  'garments',
  'characters',
  'commerce',
  'uploads',
  'audit',
  'settings',
]);

export function parseHash(hash: string): Route {
  const raw = hash.replace(/^#/, '').replace(/^\/+/, '');
  const [head, rest] = raw.split('/', 2);
  if (head === 'setup' && rest) {
    return { name: 'setup', token: decodeURIComponent(rest) };
  }
  if (head && SIMPLE_ROUTES.has(head as Exclude<AdminPageName, 'setup'>)) {
    return { name: head as Exclude<AdminPageName, 'setup'> };
  }
  return { name: 'overview' };
}

export const route = ref<Route>(parseHash(typeof window !== 'undefined' ? window.location.hash : ''));

export function syncHash(): void {
  if (typeof window === 'undefined') return;
  route.value = parseHash(window.location.hash);
}

export function navigate(path: string): void {
  const hash = path.startsWith('#') ? path : `#${path.startsWith('/') ? path : `/${path}`}`;
  if (typeof window !== 'undefined') {
    if (window.location.hash !== hash) {
      window.location.hash = hash;
    }
    route.value = parseHash(hash);
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('hashchange', syncHash);
}
