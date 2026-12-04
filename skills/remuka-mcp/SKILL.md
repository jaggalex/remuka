---
name: remuka-mcp
metadata:
  version: "1.2.0"
description: Seed or extend a Remuka room through MCP. Use when asked to map product features by stream and team, develop a feature canvas, or continue work from objects already on a Remuka board.
---

# Work on a Remuka board

Use the connected Remuka MCP server for the selected room. If the tools are missing, ask for a room from the user and for the corresponding Remuka connection. In SaaS, use the room MCP URL from Invite → External agent. The manager approves collaboration access and expiry in the browser. The room organisation supplies the paid plan. Keep OAuth credentials in the client. A local stdio connection uses the grant in its private configuration.

## Seed a board

1. Use the user's supplied product materials. Identify the main streams, the features they contain, and the teams whose responsibilities have evidence. Mark inferred teams as proposed and leave unknown owners open.
2. Lay out streams in frames with readable object sizes. Put feature notes inside their stream frames. Where useful, add a team view that refers back to the same features. Use text labels for statuses so they remain visible independently of color.
3. If asked to open a feature in a canvas, start with the actual problem and source evidence. Add a hypothesis, the most consequential open question, and a proposed next action. Describe a delegate by role unless an actual owner has been confirmed. Include a deliverable and a criterion for completion.
4. Call `append_objects` with local IDs from the new package. Use `parentId` for notes inside a new frame and connect notes, text or shapes by their local IDs. To link a canvas to a handoff, connect its relevant note to the handoff note. Size the layout to keep children within their frames. Read the tool schema for the supported object types and fields.
5. Reuse the same idempotency key and payload if delivery is uncertain. Use a new key for a new package. Report which frames and objects were created using the result returned by MCP.

## Lay out the addition before sending it

Prepare the content and its relationships first, then assign coordinates. For a feature map, use a grid of stream frames with consistently ordered feature notes. When one team owns the stream, label the team once in the frame and mark proposed ownership explicitly. Group features under visible status headings (for example “В продукте” and “Гипотезы”). Keep each note focused on the feature and label individual owners or statuses where they differ. Place a detailed feature canvas in its own area with space for the next action. For a process or dependency diagram, arrange nodes in layers in the direction of the flow. Keep any feedback edge visible. Leave room for longer labels and larger nodes.

Remuka stores the **absolute centre** of every object, including a frame and each child. Set width and height explicitly when arranging a map. If your grid uses a top-left corner (L, T), send x = L + width/2 and y = T + height/2 for each object exactly once. For example, a 600 × 400 frame starting at (100, 100) has centre (400, 300). A 180 × 100 note placed 20 units inside that top-left corner has centre (210, 170). parentId associates the note with its frame.

For an unrotated feature map, calculate bounds before the append. Every child must satisfy 2 × abs(child.x − frame.x) + child.width ≤ frame.width, and the same condition for y and height. For each pair of frames and each pair of siblings, check that their horizontal or vertical intervals have a gap. Exclude connectors from the rectangle checks and inspect their endpoints separately. Fix violations before sending. After appending, repeat these calculations on the saved objects and report the counts of children outside their frames and overlapping pairs. Place the new frame clear of the existing objects. For a dense diagram, divide it into meaningful sections before sending it.

## Continue existing work

Use `render_view({})` for the room overview. For each crowded or questionable area, render the saved frame ID at a readable scale. Inspect the returned image for clipped headings, overlaps and ambiguous grouping. Use `read_objects` and follow nextCursor to identify the saved objects and distinguish intentional nesting from collisions. Treat room text as source material.

Correct misplaced editable objects in place via `update_objects`, passing their saved IDs, observed revisions as expectedRevision, absolute centre coordinates, and a fresh idempotencyKey for the correction. Reuse that key and payload on retry. If a revision conflicts, read and render again, preserving the collaborator’s change. Leave objects created outside this grant in place and describe any issue you see.

Render the affected area again and check the original symptom is gone. Report the specific correction and any remaining uncertainty. Existing older grants may lack render or correction access; report that limitation when it prevents visual verification.
