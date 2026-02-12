{{- define "store.fullname" -}}
store-{{ .Values.storeId }}
{{- end }}

{{- define "store.domain" -}}
store-{{ .Values.storeId }}.{{ .Values.global.baseDomain }}
{{- end }}

{{- define "store.labels" -}}
app.kubernetes.io/name: {{ include "store.fullname" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
urumi.ai/store-id: {{ .Values.storeId }}
urumi.ai/store-type: {{ .Values.storeType }}
{{- end }}

{{- define "store.selectorLabels" -}}
app.kubernetes.io/name: {{ include "store.fullname" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{/* Generate random password if not set - IDEMPOTENT: lookup existing secret first */}}
{{- define "store.mariadbPassword" -}}
{{- if .Values.secrets.mariadbPassword }}
{{- .Values.secrets.mariadbPassword }}
{{- else }}
{{- $existingSecret := (lookup "v1" "Secret" .Release.Namespace (printf "%s-secrets" (include "store.fullname" .))) }}
{{- if and $existingSecret $existingSecret.data (index $existingSecret.data "mariadb-password") }}
{{- index $existingSecret.data "mariadb-password" | b64dec }}
{{- else }}
{{- randAlphaNum 16 }}
{{- end }}
{{- end }}
{{- end }}

{{- define "store.mariadbRootPassword" -}}
{{- if .Values.secrets.mariadbRootPassword }}
{{- .Values.secrets.mariadbRootPassword }}
{{- else }}
{{- $existingSecret := (lookup "v1" "Secret" .Release.Namespace (printf "%s-secrets" (include "store.fullname" .))) }}
{{- if and $existingSecret $existingSecret.data (index $existingSecret.data "mariadb-root-password") }}
{{- index $existingSecret.data "mariadb-root-password" | b64dec }}
{{- else }}
{{- randAlphaNum 24 }}
{{- end }}
{{- end }}
{{- end }}

{{- define "store.wpAdminPassword" -}}
{{- if .Values.secrets.wpAdminPassword }}
{{- .Values.secrets.wpAdminPassword }}
{{- else }}
{{- $existingSecret := (lookup "v1" "Secret" .Release.Namespace (printf "%s-secrets" (include "store.fullname" .))) }}
{{- if and $existingSecret $existingSecret.data (index $existingSecret.data "wordpress-admin-password") }}
{{- index $existingSecret.data "wordpress-admin-password" | b64dec }}
{{- else }}
{{- randAlphaNum 16 }}
{{- end }}
{{- end }}
{{- end }}
