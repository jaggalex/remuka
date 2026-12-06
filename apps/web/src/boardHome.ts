/**
 * The two links that leave a room: the organisation home and its team directory.
 *
 * They live at the root, never at the room address the tab is currently on (ADR-336),
 * so the logo and the breadcrumb cannot send a person back to `/r/<slug>`.
 */
export function boardHomeLinks({
  orgSlug,
  teamId,
}: {
  orgSlug: string | undefined;
  teamId: string | null | undefined;
}): { homeHref: string; teamHref: string } {
  const home = new URLSearchParams();
  if (orgSlug) home.set("org", orgSlug);
  const team = new URLSearchParams(home);
  if (orgSlug && teamId) team.set("team", teamId);
  return {
    homeHref: `/${home.size ? `?${home}` : ""}`,
    teamHref: `/${team.size ? `?${team}` : ""}`,
  };
}
