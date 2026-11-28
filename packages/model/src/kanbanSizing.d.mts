export const KANBAN_PADDING: number;
export const KANBAN_CARD_GAP: number;
export const KANBAN_ADD_CARD_HEIGHT: number;
export const MIN_LANE_HEIGHT: number;
export const CARD_FACE_MIN: number;
export const CARD_FACE_MAX: number;
export const CARD_FACE_DEFAULT: number;
export const LANE_STRIP_WIDTH: number;

interface KanbanContents {
  swimlanes: readonly { id: string }[];
  cards: Readonly<Record<string, { columnId: string; swimlaneId: string }>>;
}
type CardHeight = (id: string) => number | undefined;

export function cardFaceHeight(stored: number | undefined): number;
export function laneStripWidth(state: { swimlanes: readonly { title: string }[] }): number;
export function kanbanContentLaneHeights(state: KanbanContents, cardHeight: CardHeight): number[];
export function kanbanContentHeight(state: KanbanContents & { headerHeight: number }, cardHeight: CardHeight): number;
export function kanbanLaneHeights(state: KanbanContents, available: number, cardHeight: CardHeight): number[];
