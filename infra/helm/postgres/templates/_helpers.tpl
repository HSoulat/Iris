{{- define "postgres.name" -}}
{{- printf "%s-postgres" .Release.Name | trunc 50 | trimSuffix "-" -}}
{{- end -}}
