// Shape of the third-party notices built by build/third-party.ts into THIRD-PARTY-NOTICES.txt.
export type ThirdPartyComponent = { name: string; version: string; license: string; layer: 'ui' | 'host' | 'vcam'; text: string };
export type Runtime = { name: string; terms: string };
export type ThirdPartyList = { components: ThirdPartyComponent[]; runtimes: Runtime[] };
