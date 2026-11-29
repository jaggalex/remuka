import { validSelectionMetric } from "@remo/metrics";
import { fail, json, readBody, sessionFromRequest } from "../iam-http.mjs";
import { emitMetric, productMetricsEnabled } from "../metrics-events.mjs";

export async function handleSelectionUseRoute({ request, response, url, store }) {
  if (url.pathname !== "/selection/used") return false;
  if (request.method !== "POST") {
    fail(response, 405, "METHOD_NOT_ALLOWED", "selection metrics use POST");
    return true;
  }
  if (!productMetricsEnabled()) {
    json(response, 202, { ok: true });
    return true;
  }
  const session = store && await sessionFromRequest(request, store);
  if (!session) {
    fail(response, 401, "AUTH_REQUIRED", "sign in first");
    return true;
  }

  const org = await store.getOrgBySlug(url.searchParams.get("org") ?? "");
  const membership = org && (store.withTenant
    ? await store.withTenant(org.id, () => store.getOrgMembership(org.id, session.user.id))
    : await store.getOrgMembership(org.id, session.user.id));
  if (!membership || membership.state !== "active") {
    fail(response, 403, "FORBIDDEN", "an active membership is required");
    return true;
  }

  const body = await readBody(request);
  if (!body || Object.keys(body).length !== 2 || !validSelectionMetric(body.name, body.props)) {
    fail(response, 422, "INVALID_METRIC", "invalid selection event");
    return true;
  }
  emitMetric({ name: body.name, orgId: org.id, props: body.props });
  json(response, 202, { ok: true });
  return true;
}
