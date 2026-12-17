// Shape of third-party.json, written by build/third-party.ts and read by AboutPanel.vue.
export type ThirdPartyComponent = { name: string; version: string; license: string; layer: 'ui' | 'host' | 'vcam'; text: string };
export type Runtime = { name: string; terms: string };
export type ThirdPartyList = { components: ThirdPartyComponent[]; runtimes: Runtime[] };
