type Picture = 'whole' | 'square' | 'maskable' | 'small';
export function pictures(source?: string): Record<Picture, string>;
export const FILES: { file: string; of: Picture; size?: number }[];
