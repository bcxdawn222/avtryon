// Category keys and labels carried by the bundled official presets (imported from New Live's catalog).
export const PRESET_CATEGORIES: readonly { readonly id: string; readonly label: string }[] = [
  { id: 'role', label: '换角色(女)' },
  { id: 'role_male', label: '换角色(男)' },
  { id: 'outfit', label: '换装' },
  { id: 'style', label: '换风格' },
  { id: 'general', label: '通用' },
];

export const presetCategoryLabel = (id: string | undefined): string =>
  PRESET_CATEGORIES.find((category) => category.id === (id || 'role'))?.label ?? '官方素材';
