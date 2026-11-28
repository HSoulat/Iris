{{/*
Feature 014: refuse to render when optional MFA (IRIS_MFA_OPTIONAL) is switched on for staging
or production (FR-015). Included first in every workload template.
*/}}
{{- define "iris.mfaOptionalGuard" -}}
{{- $config := .Values.config | default dict -}}
{{- $env := toString (get $config "IRIS_ENV") -}}
{{- $switch := lower (trim (toString (get $config "IRIS_MFA_OPTIONAL"))) -}}
{{- if and (eq $switch "true") (has $env (list "staging" "production")) -}}
{{- fail (printf "IRIS_MFA_OPTIONAL=true is forbidden when IRIS_ENV=%q" $env) -}}
{{- end -}}
{{- end -}}
