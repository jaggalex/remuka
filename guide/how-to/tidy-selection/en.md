## What you get

The selected objects stand in even columns, and free groups get labelled block frames when the layout creates them. Sizes, texts and connectors stay as they are; one ⌘Z restores the previous positions and removes the blocks it created.

## When you need it

The sticky notes are written but scattered: stories `US-1`…`US-12`, ideas by theme, or rows of a table. You need readable columns without dragging every object by hand.

## Before you start

- You have edit permission in the room.
- No agent is needed: Remuka computes the layout. Only **By meaning** uses one; for it, agents are on in the workspace and in the room, and you have an active agent.
- The set being laid out holds at most 50 objects. The limit is counted after expansion: a selected group brings all its members, and a selected frame brings all its contents. A larger set is refused before a plan is stored.
- Something in the selection can move: the objects are free on the canvas or sit inside a selected frame.

## Steps

1. Select objects in the room. Result: the selection bar shows their count and types.
2. Open the command in one of two ways: right-click → **Tidy up**, or the **Tidy up** button on the selection bar. A viewer has no such command, and with an empty selection it is unavailable.
3. Choose a layout. **Auto** is selected by default; you can change it later in the preview.
4. Click **Tidy up**. The preview opens at once. For **By meaning** the agent first suggests block names, and the button reads "Preparing the layout…".
5. Look at the dashed outlines in the room. They show the proposed blocks and where the objects will move.
6. To try another layout, choose it under **Layout**. The outlines update in place.
7. Click **Tidy up** in the preview panel to move the objects. Press ⌘Z once to restore their original layout.

Under **Room tags**, you can create a tag or select the objects with an existing tag. Selecting them changes the canvas selection. The layout preview keeps the objects you originally chose.

## Layouts

| Layout | What it does |
|---|---|
| **Auto** | If a noticeable part of the texts carries a prefix (`US-1`, `API-2`), lays them out by prefix; otherwise by object type. |
| **By prefix** | One block per prefix. An object without a prefix joins a block of its own type and is not lost. Inside a block the natural order applies: `US-2` comes before `US-10`. |
| **By type** | One block per type: sticky notes, text, shapes. |
| **Grid** | An even grid with no block frames. |
| **By meaning** | The only layout with an agent. The model proposes block labels; the engine computes the coordinates. Without a model, or when the reply is unusable, the fallback layout by prefix and type is used with a warning. |

A selected frame is laid out inside itself: its contents stand in even rows or columns, and the frame keeps its place and size. A frame inside it does not move either, and its own contents are laid out inside it.

## What the preview shows

- The room itself: future blocks have a rounded dashed outline, and the new places of the objects are dashed ghosts beside the objects in their current places. While the panel is open you can pan and select in the room.
- In the task panel: the number of objects that move, of new blocks and of actions, the bounds, and block labels when the layout creates blocks.
- Warnings appear above **Tidy up**. Open **Details** for the list of objects.
- Warnings: locked objects stayed in place; objects from an unselected frame did not move; a block consists only of locked objects; the selection does not fit inside the frame; there is no free space beside it; the model was unavailable and the fallback layout was used.

## What goes to the model

Nothing, with any layout but **By meaning**. For **By meaning**, only the selection text: object ids, types and texts, at most 50 objects and 20 000 characters. Coordinates, room titles, comments and people are not sent. The model may return only block labels and a layout choice; the engine always computes the coordinates.

Without a provider key **By meaning** lays out by prefix and type. A warning about the model appears only when the model is configured but did not answer or returned an unusable reply.

## Check the result

- The objects stand in even columns, and free groups are covered by labelled frames when the layout creates them.
- Sizes, texts and connectors are unchanged: a line still joins the same objects.
- Locked objects and objects from unselected frames did not move.
- One ⌘Z restores the previous coordinates and removes the created blocks.

## Limitations

- The 50-object limit is counted after groups and a selected frame are expanded: what matters is how many objects are laid out, not how many were selected. A larger set is refused before a plan is stored; it is never a partial layout.
- Only selected objects move. Locked objects and objects from unselected frames stay where they are.
- A kanban card does not move: its cell decides where it stands. When a card is in the selection it stays in place, the preview warns about it, and the plan applies to the remaining objects.
- A frame is not stretched around its contents. If the objects do not fit, enlarge the frame or select fewer objects.
- Blocks are frames, never groups.
- An applied plan cannot be laid out again: the layout is part of what you approved.

## Common mistakes

| Symptom | Cause |
|---|---|
| No Tidy up command | a viewer has no such command; with an empty selection it is unavailable |
| "By meaning needs an agent" | you have no active agent; create one or choose another layout |
| "…agents are off in this room" | a workspace administrator or the room owner turned agents off; the other layouts work |
| "Tidying works on at most 50 objects" | the selection is above the limit; select fewer |
| "The selection does not fit inside the frame" | the objects do not fit at their current size; enlarge the frame or select fewer |
| "There is no free space beside the selection" | objects outside the selection are in the way; move them and try again |
| A kanban card stayed in place | a card lives in its cell; that is expected — the plan applied to the remaining objects |
| A **By meaning** task failed | read the reason in Recent tasks and set the task again |

## Where to go next

[Get a plan from an agent](/guide/how-to/agent-plan) — the same path for a structure rather than for order.

[Agents: principal and budget](/guide/concepts/agents) — why a task works exactly this way.
