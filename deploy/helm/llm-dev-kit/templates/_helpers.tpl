{{/*
Expand the name of the chart.
*/}}
{{- define "llm-dev-kit.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Create a default fully qualified app name.
*/}}
{{- define "llm-dev-kit.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- $name := default .Chart.Name .Values.nameOverride }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{/*
Create chart name and version as used by the chart label.
*/}}
{{- define "llm-dev-kit.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Common labels.
*/}}
{{- define "llm-dev-kit.labels" -}}
helm.sh/chart: {{ include "llm-dev-kit.chart" . }}
app.kubernetes.io/name: {{ include "llm-dev-kit.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- if .Chart.AppVersion }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- with .Values.podLabels }}
{{ toYaml . }}
{{- end }}
{{- end }}

{{/*
Selector labels for a component.
Usage: {{ include "llm-dev-kit.componentSelectorLabels" (dict "root" . "component" "core-api") }}
*/}}
{{- define "llm-dev-kit.componentSelectorLabels" -}}
app.kubernetes.io/name: {{ include "llm-dev-kit.name" .root }}
app.kubernetes.io/instance: {{ .root.Release.Name }}
app.kubernetes.io/component: {{ .component }}
{{- end }}

{{/*
Full labels for a component.
*/}}
{{- define "llm-dev-kit.componentLabels" -}}
{{ include "llm-dev-kit.labels" .root }}
app.kubernetes.io/component: {{ .component }}
{{- end }}

{{/*
Component resource name.
*/}}
{{- define "llm-dev-kit.componentName" -}}
{{- printf "%s-%s" (include "llm-dev-kit.fullname" .root) .component | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
ServiceAccount name.
*/}}
{{- define "llm-dev-kit.serviceAccountName" -}}
{{- if .Values.serviceAccount.create }}
{{- default (include "llm-dev-kit.fullname" .) .Values.serviceAccount.name }}
{{- else }}
{{- default "default" .Values.serviceAccount.name }}
{{- end }}
{{- end }}

{{/*
Secret name holding all required runtime and bootstrap keys.
*/}}
{{- define "llm-dev-kit.secretName" -}}
{{- default (printf "%s-secrets" (include "llm-dev-kit.fullname" .)) .Values.secrets.existingSecret }}
{{- end }}

{{/*
Image reference for a first-party service.
Usage: {{ include "llm-dev-kit.image" (dict "root" . "image" .Values.web.image) }}
*/}}
{{- define "llm-dev-kit.image" -}}
{{- $registry := .root.Values.global.imageRegistry | trimSuffix "/" -}}
{{- $tag := default (default .root.Chart.AppVersion .root.Values.global.imageTag) .image.tag -}}
{{- printf "%s/%s:%s" $registry .image.repository $tag -}}
{{- end }}

{{/*
Image pull policy for a first-party service.
*/}}
{{- define "llm-dev-kit.pullPolicy" -}}
{{- default .root.Values.global.imagePullPolicy .image.pullPolicy -}}
{{- end }}

{{/*
Image pull secrets block.
*/}}
{{- define "llm-dev-kit.imagePullSecrets" -}}
{{- with .Values.global.imagePullSecrets }}
imagePullSecrets:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- end }}

{{/*
Postgres host and port used by initContainers and NetworkPolicies.
*/}}
{{- define "llm-dev-kit.postgresHost" -}}
{{- if .Values.postgres.enabled -}}
{{ include "llm-dev-kit.componentName" (dict "root" . "component" "postgres") }}
{{- else -}}
{{ .Values.externalPostgres.host }}
{{- end -}}
{{- end }}

{{- define "llm-dev-kit.postgresPort" -}}
{{- if .Values.postgres.enabled -}}
{{ .Values.postgres.port }}
{{- else -}}
{{ .Values.externalPostgres.port }}
{{- end -}}
{{- end }}

{{/*
Ollama base URL used by model-gateway.
*/}}
{{- define "llm-dev-kit.ollamaUrl" -}}
{{- if .Values.ollama.enabled -}}
http://{{ include "llm-dev-kit.componentName" (dict "root" . "component" "ollama") }}:{{ .Values.ollama.port }}
{{- else -}}
{{ .Values.ollama.externalUrl }}
{{- end -}}
{{- end }}

{{/*
True when either bundled Redis or external Redis is configured.
*/}}
{{- define "llm-dev-kit.redisConfigured" -}}
{{- if or .Values.redis.enabled .Values.externalRedis.enabled -}}true{{- end -}}
{{- end }}

{{/*
Common hardened container securityContext.
*/}}
{{- define "llm-dev-kit.containerSecurityContext" -}}
allowPrivilegeEscalation: false
readOnlyRootFilesystem: true
capabilities:
  drop:
    - ALL
{{- end }}

{{/*
Wait-for-Postgres initContainer (runs inside Python service image).
*/}}
{{- define "llm-dev-kit.waitForPostgresInitContainer" -}}
{{- $host := include "llm-dev-kit.postgresHost" .root -}}
{{- $port := include "llm-dev-kit.postgresPort" .root -}}
{{- if and .root.Values.migrate.waitForPostgres $host }}
- name: wait-for-postgres
  image: {{ .image }}
  imagePullPolicy: {{ .pullPolicy }}
  securityContext:
    {{- include "llm-dev-kit.containerSecurityContext" .root | nindent 4 }}
  command:
    - python
    - -c
    - |
      import socket, sys, time
      host, port = sys.argv[1], int(sys.argv[2])
      for _ in range(90):
          try:
              with socket.create_connection((host, port), timeout=2):
                  print(f"postgres reachable at {host}:{port}", flush=True)
                  sys.exit(0)
          except OSError:
              time.sleep(2)
      print(f"timed out waiting for postgres at {host}:{port}", file=sys.stderr, flush=True)
      sys.exit(1)
    - {{ $host | quote }}
    - {{ $port | quote }}
  resources:
    requests:
      cpu: 10m
      memory: 32Mi
    limits:
      cpu: 100m
      memory: 64Mi
{{- end }}
{{- end }}

{{/*
Wait-for-runtime-DB initContainer: retries connecting with the service's own
/run/secrets/DATABASE_URL until core-migrate creates/enables its runtime role.
*/}}
{{- define "llm-dev-kit.waitForDatabaseRoleInitContainer" -}}
- name: wait-for-database-role
  image: {{ .image }}
  imagePullPolicy: {{ .pullPolicy }}
  securityContext:
    {{- include "llm-dev-kit.containerSecurityContext" .root | nindent 4 }}
  command:
    - python
    - -c
    - |
      import pathlib, sys, time, psycopg
      url = pathlib.Path("/run/secrets/DATABASE_URL").read_text(encoding="utf-8").strip()
      for _ in range(90):
          try:
              with psycopg.connect(url, connect_timeout=2) as conn:
                  conn.execute("SELECT 1")
              print("database role ready", flush=True)
              sys.exit(0)
          except Exception:
              time.sleep(2)
      print("timed out waiting for database role to become ready", file=sys.stderr, flush=True)
      sys.exit(1)
  volumeMounts:
    - name: secrets
      mountPath: /run/secrets
      readOnly: true
  resources:
    requests:
      cpu: 10m
      memory: 32Mi
    limits:
      cpu: 100m
      memory: 64Mi
{{- end }}
