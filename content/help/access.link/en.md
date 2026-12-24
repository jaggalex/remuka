## Result

A room has one address, and it does not change by itself: a link copied a month ago opens the same room until the owner changes the address. For a room with an owner, while the link is on, anyone with the link can read it without an account; for a room without an owner the link leads to the claim screen first. After it is turned off, the link no longer opens the room for anyone.

## Steps

1. Open Invite in the room.
2. In the Public link block, click Turn on.
3. Copy the link and send it to people who need read access.
4. To close access, click Turn off. The link stops working for everyone immediately.
5. Set a password or an expiry date if needed.

## Password and expiry

- The password is requested when the link opens. A wrong-password message never claims the password "was recently changed".
- Changing the password closes browsers that were already unlocked: they must enter the new password.
- Expiry is checked on the server. A date in the past is rejected with an explicit error.
- An expired link does not open the room; the owner can set a new expiry or remove it.

On their first visit in this browser, guests enter the password if you set one, then choose a name. They can keep the suggested name and select **Enter room**. The browser remembers their choice for future visits.

## Check the result

- An enabled link lets guests view the board and vote while a vote is open.
- Guests do not see who else is in the room. When a participant brings everyone to them, guests get the invitation and can follow that view.
- A disabled link shows neither the title nor the owner — only a message that access is unavailable.
- Turning it on again activates **the same URL**. The interface warns before it is turned on: everyone who saved the link earlier regains read access.

## Room address

- The room address is in the link: `/r/<address>`. Renaming the room does not change it.
- An owner or co-owner can change it in the room settings. Links with the old address stop opening, and the released address is never given to another room.
- Changing the address neither grants nor revokes access: only the link switch, the password and the expiry do that.

## Limits

- The link never grants editing.
- A room without an owner is not opened by the link: the claim screen appears instead of the content.
- A link cannot be revoked for one person: to close it, turn it off for everyone.
- Only an owner or co-owner can manage the link.
