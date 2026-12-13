## What it gives

Presentation shows room objects in order as slides. A slide can be a frame, a sticky note, a
card, a shape or another object; a connector is shown together with both ends. The presenter
advances, followers see the current slide; a late joiner starts on the current slide, not the
first. The order lives in the document and does not depend on where the objects sit on the
canvas.
A tour lets each person follow a route at their own pace without a presenter.

## When to use it

- You need to run a meeting over a room that is already built.
- You hold the facilitation right (`board.facilitate`): editor and above.
- You need to show sections one at a time without moving objects.
- You need a colleague to watch the same slide at their own zoom.

## How it works

1. Click the ▶ icon in the header (**Start presentation**); add objects in the panel, reorder them and start the show. A slide label comes from the object name, then its title or text; the name is set in the inspector.
2. The presenter uses **‹** and **›**; the counter shows the current slide and the total.
3. Participants click **Watch** and stay on the current slide. The camera fits the object
   locally, so the slide stays readable on a small screen.
4. **Return to presenter** goes back to the current slide after panning.
5. **Stop** closes the mode: the presenter returns to the view they had before the start,
   followers stay on the last slide.

Discussion pins show the comments of the current slide: a thread anchored to an object inside the frame or to a point in it.

## Self-guided tours

Open **Tours** in the **Deck**. An editor can create up to 20 tours in a room, each with up to 100 steps lasting 1 to 120 seconds. Teammates with room access watch at their own pace. Other participants keep their camera positions.

The same object can appear in several tours with different captions. If it moves, the camera follows its new position. If it is deleted, open the step in the editor and click **Replace target**. Choose a new target and save the tour. Reopen the editor, select the step and click **Copy step link**. Viewers need room membership. A public link alone is insufficient.

If someone saved changes before you, click **Save a copy** to keep both versions or **Discard changes and reload** to get their version.

A backup of a room with tours includes every tour. Fix any missing targets before creating a backup. Restoring such a file replaces the tours in the room. Copy new step links after restoring. Restoring a file without tours or a saved canvas version keeps the current tours. Check that their targets are still available.

## A tour for a guest

Under **Deck → Tours**, choose **Share** next to a saved tour. You need room management and export permissions. The organization owner must enable publishing first. It is off by default.

A release captures the tour text, selected sticky note fronts and simple frame titles. Choose at least one sticky note or simple frame as a step or pointer target. An overview, camera area or pointer does not add a frame’s contents.

To show a slide, select its frame as a step target. Before **Review contents**, turn on **Include contents of step frames**. This applies to all step frames. Guests can see plain text, shapes, sticky note fronts and connections between these objects. The objects must belong directly to the frame. Overlapping objects, nested frames and files stay out. Check the preview for missing details and formatting changes. To update a link, review the new release and replace the link.

Choose a link lifetime (1, 7 or 30 days). Click **Review contents** and view the release as a guest. Confirm the review and click **Create link**. Select the cover or a step and copy the link right away. After closing the panel you will need a new link. Viewing requires a connection.

Anyone with the link can watch the entire release without signing in, even if you linked to a single step. Changes in the room stay with your team. To update the tour for guests, replace the link and send the new one. The old link stops working. Deleting the original tour leaves the release available. Open **Guest links** and choose **Revoke link** to stop sharing it.

If the author enabled copying, choose **Make a copy**, sign in or register, select an organization and click **Create room**. You need permission to create rooms and space for another room on your plan. Your room opens at the same step. Revoking the link leaves existing copies intact.

## A private question about a step

Select **Allow questions** when creating the link. During playback the guest can click **Ask a question**. Optionally enter a name and click **Send question**. Use up to 4,000 characters of plain text without links or formatting. If a file name looks like a web address, separate the name and extension with a space.

Room managers and the guest in the same browser profile can read the question. People sharing a browser profile may see the same conversation. If playback starts immediately, click **Close tour**. Save the link and check **My questions** within 24 hours of first opening it while the link is active. Switching accounts or clearing site data ends access.

To receive a reply alert, choose **Notify me by email** after sending your question if available. Enter the six-digit code within ten minutes. After five wrong attempts, request a new code. Allow a minute between requests. This verifies the email address for this question only. Guests choose their own names. The team receives your question even if the email never arrives.

As a room manager, go to **Deck → Tours → Guest questions**. Select a conversation and click **Open original step** to see the release as the guest saw it, even if you changed the order in the draft. Click **Close tour**, enter your message in **Reply** and click **Send reply**. Replies stop when the guest session ends or the link closes. Internal room comments stay with the team.

Guests can click **Report** to flag a conversation. Managers can see the flag and hide the thread from the guest or delete it. Closing the link stops new messages. A closed release with questions stays available to managers for up to 30 days. To erase it sooner, open a thread and choose **Delete closed release**. This removes the snapshot and all its questions. The room tour and independent copies remain available.

## Draft a tour with your personal agent

To explain the same work to different audiences, save your first tour and open **Tours → Draft with an agent**. You need room management and editing rights and a plan with integrations. For a teammate, ask the agent to show what to check. For a customer, specify the decision they need to make.

Choose the original tour and set the audience, viewer action and duration. By default the agent reads the entire current room. You can add up to five rooms in the same organisation that you manage and can edit. The agent can read them but cannot change objects. If only one fact is needed, place an approved excerpt in a separate room. Revoking access cannot erase material the external model has already received.

Confirm permission to share the materials and select **Start task**. Keep the panel open. Select **Copy MCP settings**. Paste them into your client’s private connection settings. They include temporary keys. For a local connection, install Node.js and set the full path to `scripts/mcp-server.mjs` in your local checkout. Send only the text from **Copy prompt** in chat. If the agent returned JSON, paste the tour object into **Import JSON**. Validating the file does not verify the origin of its contents.

The task lasts up to an hour. The proposal appears automatically. If it has not appeared yet, select **Check for proposal**. Compare the steps and check for confidential information in the text. Tick **I checked the text and sources** and select **Save as new tour**. The original tour and guest links remain unchanged. If the original changed or access was revoked, start a new task. To reject the proposal, select **Cancel task**.

## Example

Input: a room with three frames. Action: the presenter starts the presentation and moves to
the second slide. Result: the follower has the second frame open, the counter says `2 / 3`, and
the camera is fitted to their screen.

## Limits

- Any object can be a slide; there is no separate "slide" type.
- Object names are not unique: two objects may share a name, and the id remains the identity.
- A presentation without slides explains what to add and does not start.
- A follower cannot advance; they can leave the view.
- Edits during a presentation are not blocked and are visible to everyone.

## Practical instructions

[Run a presentation](/guide/how-to/present) — step by step.

## Related capabilities

[Frames and kanban](/guide/capabilities/frames-kanban), [collaboration](/guide/capabilities/collaboration), [facilitation](/guide/capabilities/facilitation).
