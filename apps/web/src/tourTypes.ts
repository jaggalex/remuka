export type TourTarget =
  | { kind: "overview" }
  | { kind: "widget"; widgetId: string }
  | { kind: "cell"; frameId: string; rowId: string; columnId: string }
  | { kind: "rect"; x: number; y: number; w: number; h: number };
interface Cue {
  id: string;
  startMs: number;
  endMs: number;
}
export interface TourAccent extends Cue {
  anchor: { kind: "widget"; widgetId: string } | { kind: "region"; x: number; y: number; w: number; h: number } | null;
  effect: "outline" | "dim" | "blur" | "reveal";
}
export interface TourCaption extends Cue {
  text: string;
  linkedAccentId?: string;
}
export interface ReviewIssue {
  stepId: string;
  accentId?: string;
  key: string;
  digest: string;
  status: "changed" | "repair" | "manual";
}
export interface TourStep {
  durationMs?: number;
  accents?: TourAccent[];
  captions?: TourCaption[];
  stepId: string;
  title: string;
  caption: string;
  seconds: number;
  target: TourTarget;
  point?: string;
}
export interface Tour {
  schema: 1 | 2;
  tourId: string;
  revision: string | null;
  title: string;
  goal: string;
  locale: "ru" | "en";
  order: string[];
  byId: Record<string, TourStep>;
}
