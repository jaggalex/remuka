## Result

A locked object cannot be resized, edited or deleted, but it can still be selected and moved. The lock records its author: only the author or a room manager can release it.

## Steps

1. Select the object and click **Lock** in the menu or press `⌘⇧L` / `Ctrl+Shift+L`.
2. To release it, select the object and click **Unlock**.
3. If somebody else locked it, the interface names them and points you to the author or a room manager.
4. While the object is locked, the menu and the properties say why, and the actions that are off do not run. In a mixed selection the action applies to the unlocked objects.
5. **Unlock everything you can** in the menu releases your locks; a room manager releases every lock.

## Check

- A second editor can move the object but cannot resize, edit or delete it.
- The author releases their lock; a room manager releases somebody else's.
- A copy or duplicate of a locked object appears unlocked.
- The object's info shows who locked it.

## Limits

- A lock is coordination, not access control: it stops accidental edits in the interface, not a direct document write.
- An old lock with no recorded author can be released by any editor, until it is toggled once.
- A lock on a frame does not lock its contents; to protect a group, select it and lock the members.
