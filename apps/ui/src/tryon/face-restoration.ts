/** Opt-in per browser session: append ?faceRestoration=1 to the app URL; default remains off. */
export function faceRestorationRequested(search: string): boolean {
  return new URLSearchParams(search).get('faceRestoration') === '1';
}
