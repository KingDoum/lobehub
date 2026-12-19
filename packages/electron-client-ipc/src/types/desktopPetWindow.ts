export const DESKTOP_PET_SIZES = [88, 128, 168, 208] as const;
export const resolveDesktopPetSize = (size?: number) =>
  DESKTOP_PET_SIZES.find((value) => value === size) ?? 128;

export const desktopPetWindowDimensions = (config?: DesktopPetWindowConfig | null) => {
  const size = resolveDesktopPetSize(config?.size);
  return { height: size + (config?.includeTopicTitle ? 64 : 0), width: size };
};

export interface DesktopPetWindowConfig {
  allowCelebration: boolean;
  enabled: boolean;
  includeAgentName: boolean;
  includeTopicTitle: boolean;
  size?: number;
}

export interface DesktopPetWindowPlacement {
  horizontal: 'left' | 'right';
  vertical: 'above' | 'below';
}
