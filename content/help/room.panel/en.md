## Result

One panel lives on the right: the **Properties** of the selection, **Comments**, or the agent. Opening another one closes the first; `Esc` closes it. The properties panel describes one subject: the selected object, or the room itself when nothing is selected. Open it from **Properties and access → Properties** in the room menu or choose **Properties…** in the selected object’s menu. You can also press `Alt+Enter` or find **Properties…** with `⌘K`.

## What the panel shows

| Selected | In the panel |
|---|---|
| Nothing | the room's name, **In the room** — how many objects of each type — and the **Card filter** |
| A sticky note, a shape or text | the colour grid, **Text** (**Auto**, **A−**, **A+**, alignment), then **More settings** |
| A kanban | **More settings** → **Kanban state**. To change a card limit, open the menu in that column’s header |
| A section, a card or another object | **More settings** with that object's fields |
| Several objects | selection actions and shared properties |

**More settings** is a folding row: text colour, note size, **Pin in place**, **Edit text**, name and link, tags, selection actions. The rare actions are under **⋯ More actions**. Choose **Info** in that menu to find the object’s ID.

## Danger zone

At the panel's foot: **Delete** and the hint “Delete can be undone with ⌘Z”. A delete asks first when it may take connectors with it; one `⌘Z` brings the object back.

## Shadow

Choose **Shadow** in the context menu of a shape, kanban or section. A shape also has a **Shadow** field in Properties. The four levels are **None**, **Raised**, **Cardboard** and **Floating**. There is one shadow per level; its colour and size are shared by the whole room and follow the theme. **Cardboard** is a hard shadow without blur. With several such objects selected, the choice gives them all one level, and one undo puts the previous ones back.

There are no **Shadow** items when the selection holds a sticky note or a card: they have their own paper shadow.

## Check

- Clear the selection: the panel shows the room's name and counts.
- Select a kanban: the panel shows its columns and limits, and no room counts.
- Select a shape and choose **⋯ → Shadow → Floating**: a soft shadow appears under the shape, and the **Shadow** field shows **Floating**.
- Choose **Cardboard**: the shadow becomes hard, offset, with no blur.

## Limits

- To replace the room with a template, click the room name, then choose **More → Replace room…** and pick a template. Everything in the room disappears for everyone and this cannot be undone: if you still need it, save a backup first.
- One panel at a time: opening comments or the agent closes this one; `Esc` closes the open one.
- On an object bar, `⋯` opens the same menu as a right click. Choose **Properties…** to open the panel.
- The card filter shows only with nothing selected: after **Select cards** the found cards are selected, and the panel shows them.

## External agent

In the room header, click **Invite**, then **External agent**. Copy the room’s MCP URL into a Streamable HTTP client and authorize it in the browser. The agent can read the room, render the room or a frame, add objects and edit the objects it creates with this grant. Objects created by people or with other grants are read-only. The agent can connect objects it adds in one request. A room editor can draw a connector to an existing object on the canvas. A room manager with edit rights can issue access when the organisation plan includes integrations. Use the same dialog to download the skill, copy an example or revoke access.
