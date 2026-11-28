#!/usr/bin/env bash
# Validate Iris deployment artifacts.
#
#   scripts/validate-deployment.sh charts              # render/lint checks (no cluster needed)
#   scripts/validate-deployment.sh images              # reproducible, non-root image builds (Docker)
#   scripts/validate-deployment.sh rollback <release>  # helm rollback drill against a cluster
#
# HELM and DOCKER may be overridden to point at specific binaries.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HELM="${HELM:-helm}"
DOCKER="${DOCKER:-docker}"
SERVICES=(identity studio commerce notifications)
ENVIRONMENTS=(development staging production)
failures=0

fail() {
  echo "FAIL: $*" >&2
  failures=$((failures + 1))
}

# Keycloak realm render checks (feature 014 FR-018b): the staff second factor is required
# unless the realm environment is development or test.
check_keycloak_realm() {
  local tmp="$1" kc="$ROOT/infra/helm/keycloak" envs="$ROOT/infra/environments/keycloak"
  "$HELM" lint "$kc" >/dev/null || fail "keycloak chart lint"
  local base=(--set realm.webOrigin=https://iris.invalid --set keycloak.hostname=https://auth.iris.invalid)
  "$HELM" template iris "$kc" "${base[@]}" >"$tmp/kc-default.yaml" ||
    fail "keycloak default does not render"
  grep -q 'allow-access-authenticator' "$tmp/kc-default.yaml" &&
    fail "keycloak default renders the optional second factor"
  grep -q 'staff otp amr' "$tmp/kc-default.yaml" || fail "keycloak realm lacks the OTP amr config"
  grep -q 'staff recovery code amr' "$tmp/kc-default.yaml" ||
    fail "keycloak realm lacks the recovery amr config"
  "$HELM" template iris "$kc" -f "$envs/development.yaml" >"$tmp/kc-development.yaml" ||
    fail "keycloak/development does not render"
  grep -q '"authenticator": "allow-access-authenticator"' "$tmp/kc-development.yaml" ||
    fail "keycloak/development lacks the optional second factor"
  for environment in staging production; do
    "$HELM" template iris "$kc" -f "$envs/$environment.yaml" >"$tmp/kc-$environment.yaml" ||
      fail "keycloak/$environment does not render"
    grep -q 'allow-access-authenticator' "$tmp/kc-$environment.yaml" &&
      fail "keycloak/$environment renders the optional second factor"
    if "$HELM" template iris "$kc" -f "$envs/$environment.yaml" \
      --set realm.staffSecondFactor=optional >/dev/null 2>&1; then
      fail "keycloak/$environment renders with staffSecondFactor=optional"
    fi
  done
  "$HELM" template iris "$kc" "${base[@]}" --set realm.staffSecondFactor=optional \
    >/dev/null 2>&1 && fail "keycloak renders optional without a development environment"
  "$HELM" template iris "$kc" "${base[@]}" --set realm.staffSecondFactor=optional \
    --set realm.environment=test >/dev/null 2>&1 || fail "keycloak optional refused for test"
}

check_charts() {
  local tmp
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' RETURN
  "$HELM" lint "$ROOT/infra/helm/policies" >/dev/null || fail "policies chart lint"
  for service in "${SERVICES[@]}"; do
    "$HELM" lint "$ROOT/infra/helm/$service" >/dev/null || fail "$service chart lint"
    for environment in "${ENVIRONMENTS[@]}"; do
      local out="$tmp/$service-$environment.yaml"
      if ! "$HELM" template "iris" "$ROOT/infra/helm/$service" \
        -f "$ROOT/infra/environments/$environment.yaml" >"$out"; then
        fail "$service/$environment does not render"
        continue
      fi
      # Secrets are injected externally; charts must never render Secret objects.
      grep -q '^kind: Secret' "$out" && fail "$service/$environment renders a Secret"
      grep -q 'runAsNonRoot: true' "$out" || fail "$service/$environment is not non-root"
      grep -q 'readOnlyRootFilesystem: true' "$out" ||
        fail "$service/$environment lacks a read-only root filesystem"
      grep -q 'allowPrivilegeEscalation: false' "$out" ||
        fail "$service/$environment allows privilege escalation"
      grep -q 'path: /health/ready' "$out" || fail "$service/$environment has no readiness probe"
      grep -q 'path: /health/live' "$out" || fail "$service/$environment has no liveness probe"
      grep -q 'secretKeyRef:' "$out" || fail "$service/$environment has no external secret reference"
      if [[ "$environment" == production ]] && grep -q 'value: "sandbox"' "$out"; then
        fail "$service/production selects the sandbox payment provider"
      fi
    done
  done
  # The static web chart has no database or secrets; check hardening and probes only.
  local web="$tmp/web.yaml"
  "$HELM" lint "$ROOT/infra/helm/web" >/dev/null || fail "web chart lint"
  "$HELM" template iris "$ROOT/infra/helm/web" >"$web" || fail "web chart does not render"
  for required in 'runAsNonRoot: true' 'readOnlyRootFilesystem: true' \
    'allowPrivilegeEscalation: false' 'path: /healthz'; do
    grep -q "$required" "$web" || fail "web chart lacks: $required"
  done
  check_keycloak_realm "$tmp"
  echo "Chart checks complete for ${#SERVICES[@]} services x ${#ENVIRONMENTS[@]} environments, plus web."
}

check_images() {
  # SOURCE_DATE_EPOCH pins timestamps so two builds of the same commit share a digest.
  local epoch
  epoch="$(git -C "$ROOT" log -1 --format=%ct)"
  for service in "${SERVICES[@]}"; do
    local tag="iris/$service:validate"
    local first second user
    first="$(SOURCE_DATE_EPOCH="$epoch" "$DOCKER" build --quiet --no-cache \
      --build-arg SOURCE_DATE_EPOCH="$epoch" -f "$ROOT/services/$service/Dockerfile" \
      -t "$tag" "$ROOT")" || { fail "$service image build"; continue; }
    second="$(SOURCE_DATE_EPOCH="$epoch" "$DOCKER" build --quiet --no-cache \
      --build-arg SOURCE_DATE_EPOCH="$epoch" -f "$ROOT/services/$service/Dockerfile" \
      -t "$tag" "$ROOT")" || { fail "$service image rebuild"; continue; }
    [[ "$first" == "$second" ]] || fail "$service image is not reproducible ($first != $second)"
    user="$("$DOCKER" image inspect --format '{{.Config.User}}' "$tag")"
    [[ -n "$user" && "$user" != "root" && "$user" != "0" ]] || fail "$service image runs as root"
  done
  echo "Image checks complete."
}

check_rollback() {
  local release="$1"
  local current previous
  current="$("$HELM" history "$release" ${HELM_NAMESPACE:+-n "$HELM_NAMESPACE"} --max 1 -o json | python3 -c \
    'import json,sys; print(json.load(sys.stdin)[-1]["revision"])')"
  if [[ "$current" -lt 2 ]]; then
    fail "$release has no previous revision to roll back to"
    return
  fi
  previous=$((current - 1))
  "$HELM" rollback "$release" "$previous" ${HELM_NAMESPACE:+-n "$HELM_NAMESPACE"} --wait --timeout 5m || fail "$release rollback"
  "$HELM" status "$release" ${HELM_NAMESPACE:+-n "$HELM_NAMESPACE"} | grep -q 'STATUS: deployed' || fail "$release not deployed after rollback"
  echo "Rolled $release back from revision $current to $previous."
}

case "${1:-charts}" in
  charts) check_charts ;;
  images) check_images ;;
  rollback) check_rollback "${2:?release name required}" ;;
  *) echo "usage: $0 [charts|images|rollback <release>]" >&2; exit 2 ;;
esac

if [[ "$failures" -gt 0 ]]; then
  echo "$failures check(s) failed." >&2
  exit 1
fi
