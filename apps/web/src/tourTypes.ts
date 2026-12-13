export type TourTarget =
  | { kind: "overview" }
  | { kind: "widget"; widgetId: string }
  | { kind: "cell"; frameId: string; rowId: string; columnId: string }
  | { kind: "rect"; x: number; y: number; w: number; h: number };
export interface TourStep {
  stepId: string;
  title: string;
  caption: string;
  seconds: number;
  target: TourTarget;
  point?: string;
}
export interface Tour {
  schema: 1;
  tourId: string;
  revision: string | null;
  title: string;
  goal: string;
  locale: "ru" | "en";
  order: string[];
  byId: Record<string, TourStep>;
}
