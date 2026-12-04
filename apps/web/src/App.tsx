import { OrganisationPage } from "./OrganisationPage";
import { organisationTab } from "./organisationRoute";
import { BoardApp } from "./BoardApp";
import { CookiePolicyPage } from "./CookiePolicyPage";
import { AccountSettingsPage } from "./AccountSettingsPage";
import { LegalDocumentsPage } from "./legal/LegalDocumentsPage";
import { LegalProvider } from "./legal/LegalProvider";
import { FakePaymentPage } from "./FakePaymentPage";
import { SignUpScreen } from "./SignUpScreen";
import { WorkspaceHome } from "./WorkspaceHome";
import { roomFromUrl } from "./identity";
import { readMailLinks } from "./mailLinks";
import { Contained } from "./ErrorBoundary";
import { ExternalAgentConsent } from "./ExternalAgentConsent";
import { VersionViewer } from "./VersionViewer";
import { versionFromUrl } from "./identity";

/**
 * The room id selects the canvas. Invitation links start on the home route (ADR-179).
 *
 * `?room=` is a board; no room is the organisation home. Keeping the choice at the root
 * means the board never mounts on the home, and the home never opens a hidden room.
 * Mail links (`?forgot`, `?reset`, `?verify`) also belong to the home; a room still wins.
 */
export function App() {
  // The last line of defence (ADR-171): a render failure anywhere below shows a way out
  // instead of a blank page. Panels inside the room have their own, narrower boundary.
  const params = new URLSearchParams(window.location.search);
  const fakePay = params.get("fake_pay");
  const inviteToken = params.get("invite");
  const mail = readMailLinks();
  const roomMcpConsent = params.get("roomMcpConsent");

  if (roomMcpConsent) {
    return <Contained scope="panel"><LegalProvider><ExternalAgentConsent requestId={roomMcpConsent} /></LegalProvider></Contained>;
  }

  // Registration is a page of its own (ADR-265 stage 3, ADR-286): the paper aside and the
  // consents are part of the screen, not a dialog over a home. A stale `?room=` must not
  // put a canvas behind it.
  if (params.get("signup") === "1") {
    return (
      <Contained scope="panel">
        <SignUpScreen />
      </Contained>
    );
  }

  // `?legal=cookies` is the policy page (ADR-255 §6.4). It is a document, not a room:
  // it wins over a stale `?room=`, an invitation and a fake payment redirect.
  if (params.get("legal") === "cookies") {
    return (
      <Contained scope="panel">
        <CookiePolicyPage />
      </Contained>
    );
  }

  // `?legal=documents` is the account «Документы» page (ADR-256 §6–§7). It is a document
  // route like the cookie policy: a stale `?room=` must not put a canvas behind it. The
  // provider reads the acceptance state, so the same page serves a guest without buttons.
  if (params.get("legal") === "documents") {
    return (
      <Contained scope="panel">
        <LegalProvider>
          <LegalDocumentsPage />
        </LegalProvider>
      </Contained>
    );
  }

  const orgSection = organisationTab(location.pathname);
  if (orgSection) return <Contained scope="panel"><LegalProvider><OrganisationPage tab={orgSection} /></LegalProvider></Contained>;

  if (params.get("account") === "1") {
    return <Contained scope="panel"><LegalProvider><AccountSettingsPage /></LegalProvider></Contained>;
  }

  // The fake provider's redirect lands before any workspace: completing a test payment
  // must not mount a room, and a stale `?room=` in the address must not win.
  if (fakePay) {
    return (
      <Contained scope="room">
        <FakePaymentPage paymentId={fakePay} />
      </Contained>
    );
  }

  return (
    <Contained scope="room">
      <LegalProvider>
        {!inviteToken && roomFromUrl() && versionFromUrl() ? (
          <VersionViewer roomId={roomFromUrl()!} versionId={versionFromUrl()!} />
        ) : !inviteToken && roomFromUrl() ? (
          <BoardApp />
        ) : (
          <WorkspaceHome inviteToken={inviteToken} mail={mail} />
        )}
      </LegalProvider>
    </Contained>
  );
}
