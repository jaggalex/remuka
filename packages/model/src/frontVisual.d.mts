export type FrontVisual = { kind: "art"; key: string } | { kind: "emoji"; value: string };
export declare const stickerArtKeys: readonly string[];
export declare function validFrontVisual(value: unknown): value is FrontVisual;
